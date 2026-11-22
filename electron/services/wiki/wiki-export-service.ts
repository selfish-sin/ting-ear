import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type {
  BookData,
  WikiExportPreview,
  WikiExportProgress,
  WikiExportResult,
  WikiOpError,
  WikiSettings,
  WikiSyncChapterRecord
} from '../../../src/global'
import { DEFAULT_BOOK_FILE_MAX_CHARS } from '../../../src/wikiSettings'
import { atomicWriteFile } from '../../utils/atomicWrite'
import { probeWikiHealth, validateProjectRoot } from './wiki-bridge'
import {
  buildBookMarkdown,
  buildChapterEntry,
  buildWikiExportPreview,
  exportRelPath,
  packChapters,
  type WikiBookChapterEntry
} from './wiki-export'
import type { WikiSyncLoadResult, WikiSyncStore } from './wiki-sync-store'

type WikiLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

export interface WikiExportRequest {
  bookId: string
  force?: boolean
}

interface WikiExportDeps {
  getSettings: () => WikiSettings
  loadBook: (bookId: string) => Promise<BookData | null>
  syncStore: WikiSyncStore
  emit: (progress: WikiExportProgress) => void
  log: WikiLog
  appVersion: string
}

function notConfigured(): WikiOpError {
  return {
    ok: false,
    code: 'notConfigured',
    error: '尚未配置 LLM Wiki 项目目录',
    hint: '到 设置 → Wiki 选择项目根目录并开启联动'
  }
}

/** 项目目录必须先校验，避免错误路径被 atomicWriteFile 自动建目录后误报成功 */
function projectRootError(projectRoot: string): WikiOpError | null {
  const result = validateProjectRoot(projectRoot)
  return 'ok' in result ? result : null
}

/** 让出一个宏任务，使取消等 IPC 能在分包之间被主进程处理 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolveYield) => setImmediate(resolveYield))
}

export class WikiExportService {
  private running = new Set<string>()
  private cancelled = new Set<string>()

  constructor(private deps: WikiExportDeps) {}

  async preview(bookId: string): Promise<WikiExportPreview | WikiOpError> {
    const settings = this.deps.getSettings()
    if (!settings.projectRoot) return notConfigured()
    const rootError = projectRootError(settings.projectRoot)
    if (rootError) return rootError
    const book = await this.deps.loadBook(bookId)
    if (!book) return { ok: false, code: 'noBook', error: '未找到这本书或正文尚未加载' }
    const loaded = this.deps.syncStore.load(settings.projectRoot)
    const record = loaded.file.books[bookId]
    const preview = buildWikiExportPreview(
      book,
      record,
      settings.bookFileMaxChars ?? DEFAULT_BOOK_FILE_MAX_CHARS,
      settings.projectRoot
    )
    // 用户已在 Wiki 侧删掉的旧文件不再提醒
    if (preview.leftoverPaths?.length) {
      const root = resolve(settings.projectRoot)
      const remaining = preview.leftoverPaths.filter((path) => existsSync(resolve(root, path)))
      preview.leftoverPaths = remaining.length > 0 ? remaining : undefined
    }
    return preview
  }

  async exportBook(request: WikiExportRequest): Promise<WikiExportResult | WikiOpError> {
    const settings = this.deps.getSettings()
    if (!settings.enabled) {
      return { ok: false, code: 'disabled', error: 'Wiki 联动尚未开启', hint: '到 设置 → Wiki 开启联动' }
    }
    if (!settings.projectRoot) return notConfigured()
    const rootError = projectRootError(settings.projectRoot)
    if (rootError) return rootError
    if (this.running.has(request.bookId)) {
      return { ok: false, code: 'busy', error: '这本书正在导出中，请稍候' }
    }
    const loaded = this.deps.syncStore.load(settings.projectRoot)
    if (loaded.readOnly) {
      return { ok: false, code: 'syncReadOnly', error: loaded.warning || '同步记录只读，已停止导出' }
    }
    const book = await this.deps.loadBook(request.bookId)
    if (!book) return { ok: false, code: 'noBook', error: '未找到这本书或正文尚未加载' }

    this.running.add(request.bookId)
    this.cancelled.delete(request.bookId)
    try {
      return await this.doExport(request, settings, loaded, book)
    } finally {
      // 成功/失败/取消都要释放：账本写失败曾让这本书永久显示「正在导出」
      this.running.delete(request.bookId)
      this.cancelled.delete(request.bookId)
    }
  }

  private async doExport(
    request: WikiExportRequest,
    settings: WikiSettings,
    loaded: WikiSyncLoadResult,
    book: BookData
  ): Promise<WikiExportResult> {
    const limit = settings.bookFileMaxChars ?? DEFAULT_BOOK_FILE_MAX_CHARS
    const previewData = buildWikiExportPreview(
      book,
      loaded.file.books[book.id],
      limit,
      settings.projectRoot
    )
    // 固定导出整本：所有非空章节都进同一个书源，不按勾选裁剪内容
    const entries: WikiBookChapterEntry[] = []
    for (const item of previewData.chapters) {
      if (item.sentenceCount <= 0) continue
      const chapter = book.chapters[item.chapterIndex]
      if (!chapter) continue
      entries.push(buildChapterEntry(book, chapter, item.chapterIndex))
    }

    const result: WikiExportResult = {
      ok: true,
      bookId: book.id,
      status: 'done',
      exported: 0,
      skipped: 0,
      failed: 0,
      oversized: 0,
      chapters: [],
      wikiRunning: false
    }
    if (entries.length === 0) {
      this.running.delete(request.bookId)
      result.wikiRunning = await this.probeWikiSafely(settings)
      return result
    }

    const skipAll = !request.force && entries.every((entry) => {
      const item = previewData.chapters[entry.index]
      return item?.status === 'exported'
    })
    if (skipAll) {
      result.skipped = entries.length
      entries.forEach((entry, i) => {
        result.chapters.push({ chapterKey: entry.key, chapterTitle: entry.title, status: 'skipped' })
        this.deps.emit({
          bookId: book.id,
          done: i + 1,
          total: entries.length,
          chapterKey: entry.key,
          chapterTitle: entry.title,
          phase: 'skipped'
        })
      })
      this.running.delete(request.bookId)
      result.wikiRunning = await this.probeWikiSafely(settings)
      return result
    }

    const packs = packChapters(entries, limit)
    const expectedPaths = packs.map((_, index) => exportRelPath(book, index + 1, packs.length))
    result.oversized = limit > 0 ? entries.filter((entry) => entry.chars > limit).length : 0
    const root = resolve(settings.projectRoot)
    const exportRoot = resolve(root, 'raw', 'sources', 'ting-ear')
    const writtenPaths: string[] = []
    let failure: string | undefined
    let cancelled = false
    const exportedAt = new Date().toISOString()

    for (let index = 0; index < packs.length; index += 1) {
      await yieldToEventLoop()
      if (this.cancelled.has(book.id)) {
        cancelled = true
        break
      }
      const relPath = expectedPaths[index]
      const absPath = resolve(root, relPath)
      if (absPath !== exportRoot && !absPath.startsWith(`${exportRoot}${sep}`)) {
        failure = '导出路径越界，已阻止写入'
        break
      }
      try {
        const markdown = buildBookMarkdown({
          book,
          entries: packs[index].entries,
          part: index + 1,
          partCount: packs.length,
          exportedAt,
          appVersion: this.deps.appVersion
        })
        atomicWriteFile(absPath, markdown, 'utf-8', { uniqueTmp: true })
        writtenPaths.push(relPath)
        this.deps.emit({
          bookId: book.id,
          done: index + 1,
          total: packs.length,
          chapterKey: packs[index].entries[0]?.key || '',
          chapterTitle: `第 ${index + 1} 部分`,
          phase: 'writing'
        })
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
        break
      }
    }

    let complete = !failure && !cancelled
    let errorMessage = complete
      ? undefined
      : failure || (cancelled ? '导出已取消，文件未完整写出' : '导出未完成')

    if (complete || writtenPaths.length > 0) {
      try {
        const write = await this.deps.syncStore.update(settings.projectRoot, (file) => {
          const now = new Date().toISOString()
          const existing = file.books[book.id]
          const bookRecord = existing || {
            bookId: book.id,
            bookTitle: book.title,
            projectRoot: settings.projectRoot,
            exportedAt: now,
            chapters: {}
          }
          bookRecord.bookTitle = book.title
          bookRecord.projectRoot = settings.projectRoot
          bookRecord.exportedAt = now
          bookRecord.filePaths = expectedPaths
          const leftover = new Set<string>(
            (existing?.leftoverPaths || []).filter((path) => existsSync(resolve(root, path)))
          )
          for (const record of Object.values(existing?.chapters || {})) {
            for (const path of record.paths || []) {
              if (!expectedPaths.includes(path) && existsSync(resolve(root, path))) leftover.add(path)
            }
          }
          for (const path of writtenPaths) leftover.delete(path)
          bookRecord.leftoverPaths = leftover.size > 0 ? Array.from(leftover).sort() : undefined
          const nextChapters: Record<string, WikiSyncChapterRecord> = {}
          for (const entry of entries) {
            nextChapters[entry.key] = {
              chapterKey: entry.key,
              chapterIndex: entry.index,
              chapterTitle: entry.title,
              contentHash: entry.contentHash,
              paths: writtenPaths.slice(),
              status: complete ? 'exported' : 'error',
              error: errorMessage,
              exportedAt: now
            }
          }
          bookRecord.chapters = nextChapters
          file.books[book.id] = bookRecord
        })
        if (write.readOnly) {
          failure = write.warning || '同步记录只读'
          complete = false
        }
      } catch (error) {
        // 文件可能已经写出，但账本没存上：如实报「部分完成」并让用户重试，不能报成功
        const detail = error instanceof Error ? error.message : String(error)
        complete = false
        failure = `文件已写出但同步账本保存失败：${detail}（可重试补记账本）`
        errorMessage = failure
        this.deps.log('error', `同步账本保存失败：${book.title}`, detail)
      }
    }
    if (!complete && !errorMessage) {
      errorMessage = failure || (cancelled ? '导出已取消，文件未完整写出' : '导出未完成')
    }

    if (complete) {
      result.exported = entries.length
      result.chapters = entries.map((entry) => ({
        chapterKey: entry.key,
        chapterTitle: entry.title,
        status: 'exported' as const
      }))
    } else if (writtenPaths.length > 0 || failure) {
      result.failed = entries.length
      result.chapters = entries.map((entry) => ({
        chapterKey: entry.key,
        chapterTitle: entry.title,
        status: 'failed' as const,
        error: errorMessage
      }))
      this.deps.log('error', `导出书源失败：${book.title}`, errorMessage)
    }
    if (cancelled) result.status = 'cancelled'
    else if (result.failed > 0) result.status = 'partial'

    this.running.delete(request.bookId)
    this.cancelled.delete(request.bookId)
    result.wikiRunning = await this.probeWikiSafely(settings)
    return result
  }

  /** 探活只是附带信息，失败不能连带导出结果或锁状态 */
  private async probeWikiSafely(settings: WikiSettings): Promise<boolean> {
    try {
      return await probeWikiHealth(settings)
    } catch {
      return false
    }
  }

  cancel(bookId: string): void {
    if (!this.running.has(bookId)) return
    this.cancelled.add(bookId)
  }
}
