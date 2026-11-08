import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { BookData, BookPatch } from '../../src/global'
import type { CleanRule } from '../../src/cleanRules'
import { clampSentenceIndex, findChapterIndex } from '../../src/utils/bookData'
import { applyProgress, assertSafeBookId } from './library-storage'
import type { LibraryStorage } from './library-storage'
import type { BookCleanReceipt, BookImportReceipt, BookReadReceipt, BookReprocessReceipt, BookWorkerJob, BookWriteReceipt } from './book-operations'
import type { ProofreadImportReceipt, ProofreadPreviewReceipt, ProofreadExportPreviewReceipt, ProofreadExportReceipt } from './book-operations'

export class BookTaskService {
  private worker: Worker | null = null
  private nextJobId = 0
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void; progress?: (phase: string, detail?: string) => void }>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private stopping = false
  private closePromise: Promise<void> | null = null

  constructor(
    private readonly storage: LibraryStorage,
    private readonly dataDir: string,
    private readonly options: { workerPath?: string } = {}
  ) {}

  private getWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(this.options.workerPath ?? join(__dirname, 'bookWorker.js'))
    this.worker = worker
    const fail = (error: Error) => {
      if (this.worker !== worker) return
      this.worker = null
      for (const pending of this.pending.values()) pending.reject(error)
      this.pending.clear()
      void worker.terminate()
    }
    worker.on('message', (reply: { jobId: number; result?: unknown; error?: string; progress?: { phase: string; detail?: string } }) => {
      const pending = this.pending.get(reply.jobId)
      if (!pending) return
      if (reply.progress) {
        pending.progress?.(reply.progress.phase, reply.progress.detail)
        return
      }
      this.pending.delete(reply.jobId)
      if (reply.error) pending.reject(new Error(reply.error))
      else pending.resolve(reply.result)
    })
    worker.on('error', error => fail(new Error(`书籍后台线程异常：${error.message}`, { cause: error })))
    worker.on('exit', code => fail(new Error(`书籍后台线程退出（${code}）`)))
    return worker
  }

  private request<T>(job: BookWorkerJob, progress?: (phase: string, detail?: string) => void): Promise<T> {
    const worker = this.getWorker()
    const jobId = ++this.nextJobId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(jobId, { resolve: result => resolve(result as T), reject, progress })
      try { worker.postMessage({ jobId, job }) } catch (error) {
        this.pending.delete(jobId)
        reject(error)
      }
    })
  }

  private enqueue<T>(bookId: string, run: () => Promise<T>): Promise<T> {
    if (this.stopping) return Promise.reject(new Error('应用正在退出，无法接受书籍任务'))
    try { assertSafeBookId(bookId) } catch (error) { return Promise.reject(error) }
    const previous = this.queues.get(bookId)
    // 前次失败已通过其返回 promise 暴露；仅解除队列阻塞，让后续操作有机会重试。
    const next = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(run)
    this.queues.set(bookId, next)
    void next.then(() => this.clearQueue(bookId, next), () => this.clearQueue(bookId, next))
    return next
  }

  private clearQueue(bookId: string, promise: Promise<unknown>): void {
    if (this.queues.get(bookId) === promise) this.queues.delete(bookId)
  }

  load(bookId: string): Promise<BookData | null> {
    return this.enqueue(bookId, async () => {
      const receipt = await this.request<BookReadReceipt>({ kind: 'load', dataDir: this.dataDir, bookId, context: this.storage.getBookContext(bookId) })
      const book = receipt.book
      if (!book) return null
      if (receipt.healedEntry) this.storage.acceptWorkerBook(receipt.healedEntry)
      // 只合并最新轻量进度，不在主线程重复扫描正文。
      const merged = applyProgress(book, this.storage.getBookContext(bookId).progress)
      merged.currentSentenceIndex = clampSentenceIndex(merged.currentSentenceIndex, merged.sentences.length)
      merged.currentChapterIndex = findChapterIndex(merged.chapters, merged.currentSentenceIndex)
      return merged
    })
  }

  save(book: BookData): Promise<void> {
    return this.enqueue(book?.id, async () => {
      const receipt = await this.request<BookWriteReceipt>({ kind: 'save', dataDir: this.dataDir, book })
      this.storage.acceptWorkerBook(receipt.entry, receipt.progress)
    })
  }

  patch(bookId: string, patch: BookPatch): Promise<void> {
    return this.enqueue(bookId, async () => {
      const receipt = await this.request<BookWriteReceipt>({ kind: 'patch', dataDir: this.dataDir, bookId, patch, context: this.storage.getBookContext(bookId) })
      this.storage.acceptWorkerBook(receipt.entry)
    })
  }

  importFile(filePath: string, ext: string, rules: CleanRule[], parsePath?: string, progress?: (phase: string, detail?: string) => void): Promise<BookImportReceipt> {
    const entry = this.storage.findByFilePath(filePath)
    const queueKey = entry?.id ?? `import-${createHash('sha256').update(filePath).digest('hex')}`
    return this.enqueue(queueKey, async () => {
      const latest = this.storage.findByFilePath(filePath)
      const receipt = await this.request<BookImportReceipt>({
        kind: 'import', dataDir: this.dataDir, filePath, ext, parsePath, rules,
        newId: latest?.id ?? randomUUID(), existingId: latest?.id,
        context: latest ? this.storage.getBookContext(latest.id) : {}
      }, progress)
      this.storage.acceptWorkerBook(receipt.entry, receipt.progress)
      return receipt
    })
  }

  /** 取消正在进行的导入：worker 按 filePath 识别，检查点在解析/结构化间隙抛出「导入已取消」 */
  cancelImport(filePath: string): void {
    this.getWorker().postMessage({ cancelImportPath: filePath })
  }

  /** 清除 worker 侧取消标志（导入 handler finally 调用，防标志泄漏污染同文件后续导入） */
  clearCancelImport(filePath: string): void {
    this.getWorker().postMessage({ clearCancelImportPath: filePath })
  }

  reprocess(bookId: string, rules: CleanRule[]): Promise<BookReprocessReceipt> {
    return this.enqueue(bookId, async () => {
      const receipt = await this.request<BookReprocessReceipt>({ kind: 'reprocess', dataDir: this.dataDir, bookId, rules, context: this.storage.getBookContext(bookId) })
      this.storage.acceptWorkerBook(receipt.entry, receipt.progress)
      return receipt
    })
  }

  clean(text: string, rules: CleanRule[]): Promise<BookCleanReceipt> {
    return this.enqueue('text-clean', () => this.request<BookCleanReceipt>({ kind: 'clean', dataDir: this.dataDir, text, rules }))
  }

  importProofread(bookId: string, filePath: string): Promise<ProofreadImportReceipt> {
    return this.enqueue(bookId, async () => {
      const receipt = await this.request<ProofreadImportReceipt>({ kind: 'proofread-import', dataDir: this.dataDir, bookId, filePath, context: this.storage.getBookContext(bookId) })
      this.storage.acceptWorkerBook(receipt.entry, receipt.progress)
      const book = applyProgress(receipt.book, this.storage.getBookContext(bookId).progress)
      book.currentSentenceIndex = clampSentenceIndex(book.currentSentenceIndex, book.sentences.length)
      book.currentChapterIndex = findChapterIndex(book.chapters, book.currentSentenceIndex)
      return { ...receipt, book }
    })
  }

  previewProofread(bookId: string, filePath: string): Promise<ProofreadPreviewReceipt> {
    return this.enqueue(bookId, () => this.request<ProofreadPreviewReceipt>({ kind: 'proofread-preview', dataDir: this.dataDir, bookId, filePath, context: this.storage.getBookContext(bookId) }))
  }

  previewProofreadExport(bookId: string): Promise<ProofreadExportPreviewReceipt> {
    return this.enqueue(bookId, () => this.request<ProofreadExportPreviewReceipt>({ kind: 'proofread-export-preview', dataDir: this.dataDir, bookId, context: this.storage.getBookContext(bookId) }))
  }

  exportProofread(bookId: string, filePath: string): Promise<ProofreadExportReceipt> {
    return this.enqueue(bookId, () => this.request<ProofreadExportReceipt>({ kind: 'proofread-export', dataDir: this.dataDir, bookId, filePath, context: this.storage.getBookContext(bookId) }))
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise
    this.stopping = true
    this.closePromise = (async () => {
      await Promise.allSettled([...this.queues.values()])
      const worker = this.worker
      this.worker = null
      if (worker) await worker.terminate()
      await this.storage.flushProgress()
      this.storage.flushProgressSync()
    })()
    return this.closePromise
  }
}
