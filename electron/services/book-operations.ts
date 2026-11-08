import { applyBookPatch } from '../../src/utils/bookPatches'
export { applyBookPatch } from '../../src/utils/bookPatches'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { BookData, BookPatch } from '../../src/global'
import type { CleanRule } from '../../src/cleanRules'
import { enhancedClean, setActiveCleanRules } from './parsers/textPreprocessor'
import { parseBookFile, prepareImportedBook, reprocessBookDocument } from './book-import'
import { normalizeAndHealBook } from '../../src/utils/bookData'
import { importProofreadDocument, previewProofread, previewProofreadExport, readProofreadSentences } from './book-proofread'
import {
  applyProgress, assertSafeBookId, atomicWrite, extractProgress, stripProgress,
  toIndexEntry, validateBooksForSave
} from './library-storage'
import type { BookProgressRecord, LibraryIndexEntry } from './library-storage'

export type BookFileContext = { entry?: LibraryIndexEntry; progress?: BookProgressRecord }
export type BookWriteReceipt = { entry: LibraryIndexEntry; progress?: BookProgressRecord }
export type BookReadReceipt = { book: BookData | null; healedEntry?: LibraryIndexEntry }
export type BookImportReceipt = BookWriteReceipt & { book: BookData }
export type BookReprocessReceipt = BookWriteReceipt & ReturnType<typeof reprocessBookDocument>
export type BookCleanReceipt = { text: string; originalLength: number; cleanedLength: number }
export type ProofreadImportReceipt = BookWriteReceipt & ReturnType<typeof importProofreadDocument>
export type ProofreadPreviewReceipt = ReturnType<typeof previewProofread>
export type ProofreadExportPreviewReceipt = ReturnType<typeof previewProofreadExport>
export type ProofreadExportReceipt = { title: string; sentenceCount: number }
export type BookWorkerJob =
  | { kind: 'load'; dataDir: string; bookId: string; context: BookFileContext }
  | { kind: 'save'; dataDir: string; book: BookData }
  | { kind: 'patch'; dataDir: string; bookId: string; patch: BookPatch; context: BookFileContext }
  | { kind: 'import'; dataDir: string; filePath: string; ext: string; newId: string; rules: CleanRule[]; parsePath?: string; existingId?: string; context: BookFileContext }
  | { kind: 'reprocess'; dataDir: string; bookId: string; rules: CleanRule[]; context: BookFileContext }
  | { kind: 'clean'; dataDir: string; text: string; rules: CleanRule[] }
  | { kind: 'proofread-import' | 'proofread-preview' | 'proofread-export'; dataDir: string; bookId: string; filePath: string; context: BookFileContext }
  | { kind: 'proofread-export-preview'; dataDir: string; bookId: string; context: BookFileContext }

function pathForBook(dataDir: string, bookId: string): string {
  assertSafeBookId(bookId)
  return join(dataDir, 'library', 'books', bookId + '.json')
}

export function readBookDocument(dataDir: string, bookId: string, context: BookFileContext, onHeal?: (receipt: BookWriteReceipt) => void): BookData | null {
  const path = pathForBook(dataDir, bookId)
  if (!existsSync(path)) return null
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  if (raw?.id !== bookId) throw new Error('书籍文件 id 与请求不一致')
  const merged = { ...raw, ...(context.entry ? {
    title: context.entry.title, author: context.entry.author, coverPath: context.entry.coverPath,
    coverSource: context.entry.coverSource, filePath: context.entry.filePath,
    format: context.entry.format, addedAt: context.entry.addedAt
  } : {}) }
  const { book, changed } = normalizeAndHealBook(applyProgress(merged, context.progress), {
    trusted: true, contentHash: raw.structureMeta?.contentHash
  })
  if (!book) throw new Error('书籍文件不含有效数据')
  if (changed) onHeal?.(writeBookDocument(dataDir, book))
  return book
}

export function writeBookDocument(dataDir: string, book: BookData): BookWriteReceipt {
  validateBooksForSave([book])
  atomicWrite(pathForBook(dataDir, book.id), JSON.stringify(stripProgress(book)))
  return { entry: toIndexEntry(book), progress: extractProgress(book) }
}

/** Windows 的短暂共享锁可能拒绝原子替换；只在线程中等待，持久失败仍上抛。 */
async function commitBookDocument(dataDir: string, book: BookData): Promise<BookWriteReceipt> {
  const delays = [25, 75, 150]
  for (let attempt = 0; ; attempt++) {
    try { return writeBookDocument(dataDir, book) }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code || '') || attempt >= delays.length) throw error
      await wait(delays[attempt])
    }
  }
}


export async function executeBookJob(job: BookWorkerJob, progress: (phase: string, detail?: string) => void = () => {}, isCancelled?: () => boolean): Promise<BookReadReceipt | BookWriteReceipt | BookImportReceipt | BookReprocessReceipt | BookCleanReceipt | ProofreadImportReceipt | ProofreadPreviewReceipt | ProofreadExportPreviewReceipt | ProofreadExportReceipt> {
  if (job.kind === 'proofread-import' || job.kind === 'proofread-preview' || job.kind === 'proofread-export' || job.kind === 'proofread-export-preview') {
    const book = readBookDocument(job.dataDir, job.bookId, job.context)
    if (!book) throw new Error('书籍不存在')
    if (job.kind === 'proofread-export-preview') return previewProofreadExport(book)
    if (job.kind === 'proofread-export') {
      atomicWrite(job.filePath, book.sentences.join('\n'))
      return { title: book.title, sentenceCount: book.sentences.length }
    }
    const sentences = readProofreadSentences(job.filePath)
    if (job.kind === 'proofread-preview') return previewProofread(book, sentences)
    const result = importProofreadDocument(book, sentences)
    return { ...result, ...await commitBookDocument(job.dataDir, result.book) }
  }
  if (job.kind === 'clean' || job.kind === 'import' || job.kind === 'reprocess') {
    if (!Array.isArray(job.rules) || job.rules.some(r => !r || typeof r.pattern !== 'string' || typeof r.replacement !== 'string')) throw new Error('清洗规则无效')
    setActiveCleanRules(job.rules)
    try {
      if (job.kind === 'clean') {
        if (typeof job.text !== 'string') throw new Error('清洗文本无效')
        const text = enhancedClean(job.text, job.rules)
        return { text, originalLength: job.text.length, cleanedLength: text.length }
      }
      if (job.kind === 'import') {
        if (isCancelled?.()) throw new Error('导入已取消')
        progress('parsing', `正在解析 ${job.ext.toUpperCase()}…`)
        const parsed = await parseBookFile(job.parsePath || job.filePath, job.parsePath ? 'epub' : job.ext, join(job.dataDir, 'cache'))
        if (isCancelled?.()) throw new Error('导入已取消')
        const existing = job.existingId ? readBookDocument(job.dataDir, job.existingId, job.context) : null
        const book = prepareImportedBook(parsed, existing, job.filePath, job.ext, job.newId, job.dataDir, progress)
        if (isCancelled?.()) throw new Error('导入已取消')
        return { book, ...await commitBookDocument(job.dataDir, book) }
      }
      const existing = readBookDocument(job.dataDir, job.bookId, job.context)
      if (!existing) throw new Error('书籍不存在')
      const result = reprocessBookDocument(existing, job.rules)
      return { ...result, ...await commitBookDocument(job.dataDir, result.book) }
    } finally {
      setActiveCleanRules(null)
    }
  }
  if (job.kind === 'load') {
    let healedEntry: LibraryIndexEntry | undefined
    const book = readBookDocument(job.dataDir, job.bookId, job.context, receipt => { healedEntry = receipt.entry })
    return { book, healedEntry }
  }
  if (job.kind === 'save') {
    validateBooksForSave([job.book])
    const { book } = normalizeAndHealBook(job.book)
    if (!book || !book.sentences.length) throw new Error('书籍不包含有效正文')
    return commitBookDocument(job.dataDir, book)
  }
  if (job.kind === 'patch') {
    const book = readBookDocument(job.dataDir, job.bookId, job.context)
    if (!book) throw new Error('书籍不存在')
    return commitBookDocument(job.dataDir, applyBookPatch(book, job.patch))
  }
  throw new Error('未知书籍任务')
}
