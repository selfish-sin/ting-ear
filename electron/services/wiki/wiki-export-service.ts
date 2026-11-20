import { resolve, sep } from 'node:path'
import type {
  BookData,
  WikiExportPreview,
  WikiExportProgress,
  WikiExportResult,
  WikiOpError,
  WikiSettings
} from '../../../src/global'
import { atomicWriteFile } from '../../utils/atomicWrite'
import { probeWikiHealth } from './wiki-bridge'
import {
  buildChapterMarkdown,
  buildWikiExportPreview,
  chapterChars,
  displayChapterTitle,
  exportRelPath,
  getChapterSentences,
  splitSentencesByChars
} from './wiki-export'
import type { WikiSyncStore } from './wiki-sync-store'

type WikiLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

export interface WikiExportRequest {
  bookId: string
  chapterKeys?: string[]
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

export class WikiExportService {
  private running = new Set<string>()
  private cancelled = new Set<string>()

  constructor(private deps: WikiExportDeps) {}

  async preview(bookId: string): Promise<WikiExportPreview | WikiOpError> {
    const settings = this.deps.getSettings()
    if (!settings.projectRoot) return notConfigured()
    const book = await this.deps.loadBook(bookId)
    if (!book) return { ok: false, code: 'noBook', error: '未找到这本书或正文尚未加载' }
    const loaded = this.deps.syncStore.load(settings.projectRoot)
    const record = loaded.file.books[bookId]
    return buildWikiExportPreview(book, record, settings.chapterChunkChars ?? 12000, settings.projectRoot)
  }

  async exportBook(request: WikiExportRequest): Promise<WikiExportResult | WikiOpError> {
    const settings = this.deps.getSettings()
    if (!settings.enabled) {
      return { ok: false, code: 'disabled', error: 'Wiki 联动尚未开启', hint: '到 设置 → Wiki 开启联动' }
    }
    if (!settings.projectRoot) return notConfigured()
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
    const limit = settings.chapterChunkChars ?? 12000
    const keys = request.chapterKeys?.length ? new Set(request.chapterKeys) : null
    const previewData = buildWikiExportPreview(
      book,
      loaded.file.books[book.id],
      limit,
      settings.projectRoot
    )
    const selection = previewData.chapters
      .filter((item) => (keys ? keys.has(item.chapterKey) : item.defaultSelected))
      .map((item) => ({
        chapter: book.chapters[item.chapterIndex],
        index: item.chapterIndex,
        key: item.chapterKey,
        preview: item
      }))
      .filter((item) => Boolean(item.chapter))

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
    const root = resolve(settings.projectRoot)
    const exportRoot = resolve(root, 'raw', 'sources', 'ting-ear')
    const total = selection.length
    let done = 0

    for (const { chapter, index, key, preview } of selection) {
      const title = displayChapterTitle(chapter, index)
      if (this.cancelled.has(book.id)) {
        result.status = 'cancelled'
        break
      }
      if (!request.force && preview.status === 'exported') {
        result.skipped += 1
        done += 1
        result.chapters.push({ chapterKey: key, chapterTitle: title, status: 'skipped' })
        this.deps.emit({
          bookId: book.id,
          done,
          total,
          chapterKey: key,
          chapterTitle: title,
          phase: 'skipped'
        })
        continue
      }
      try {
        const sentences = getChapterSentences(book, chapter)
        if (chapterChars(sentences) === 0) {
          result.skipped += 1
          done += 1
          result.chapters.push({ chapterKey: key, chapterTitle: title, status: 'skipped' })
          this.deps.emit({
            bookId: book.id,
            done,
            total,
            chapterKey: key,
            chapterTitle: title,
            phase: 'skipped'
          })
          continue
        }
        const groups = splitSentencesByChars(sentences, limit)
        if (limit > 0) {
          for (const sentence of sentences) {
            if (sentence.length > limit) {
              result.oversized += 1
              break
            }
          }
        }
        const exportedAt = new Date().toISOString()
        const paths: string[] = []
        for (let partIndex = 0; partIndex < groups.length; partIndex += 1) {
          const relPath = exportRelPath(book.id, chapter, index, partIndex + 1, groups.length)
          const absPath = resolve(root, relPath)
          if (absPath !== exportRoot && !absPath.startsWith(`${exportRoot}${sep}`)) {
            throw new Error('导出路径越界，已阻止写入')
          }
          const markdown = buildChapterMarkdown({
            book,
            chapter,
            chapterIndex: index,
            sentences: groups[partIndex],
            part: partIndex + 1,
            partCount: groups.length,
            exportedAt,
            appVersion: this.deps.appVersion,
            contentHash: preview.contentHash
          })
          atomicWriteFile(absPath, markdown, 'utf-8', { uniqueTmp: true })
          paths.push(relPath)
          this.deps.emit({
            bookId: book.id,
            done,
            total,
            chapterKey: key,
            chapterTitle: title,
            phase: 'writing'
          })
        }
        const write = await this.deps.syncStore.update(settings.projectRoot, (file) => {
          const now = new Date().toISOString()
          const bookRecord = file.books[book.id] || {
            bookId: book.id,
            bookTitle: book.title,
            projectRoot: settings.projectRoot,
            exportedAt: now,
            chapters: {}
          }
          bookRecord.bookTitle = book.title
          bookRecord.projectRoot = settings.projectRoot
          bookRecord.exportedAt = now
          bookRecord.chapters[key] = {
            chapterKey: key,
            chapterIndex: index,
            chapterTitle: title,
            contentHash: preview.contentHash,
            paths,
            status: 'exported',
            exportedAt: now
          }
          file.books[book.id] = bookRecord
        })
        if (write.readOnly) {
          throw new Error(write.warning || '同步记录只读')
        }
        result.exported += 1
        done += 1
        result.chapters.push({ chapterKey: key, chapterTitle: title, status: 'exported' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        done += 1
        result.failed += 1
        result.chapters.push({ chapterKey: key, chapterTitle: title, status: 'failed', error: message })
        this.deps.log('error', `导出章节失败：${book.title} / ${title}`, message)
        this.deps.emit({
          bookId: book.id,
          done,
          total,
          chapterKey: key,
          chapterTitle: title,
          phase: 'failed'
        })
        await this.recordFailure(book, index, key, title, preview.contentHash, message)
      }
    }

    this.running.delete(request.bookId)
    this.cancelled.delete(request.bookId)
    // 有失败时优先报 partial，避免取消状态把已发生的失败盖掉
    if (result.failed > 0) result.status = 'partial'
    result.wikiRunning = await probeWikiHealth(settings)
    return result
  }

  cancel(bookId: string): void {
    if (!this.running.has(bookId)) return
    this.cancelled.add(bookId)
  }

  private async recordFailure(
    book: BookData,
    index: number,
    key: string,
    title: string,
    contentHash: string,
    message: string
  ): Promise<void> {
    try {
      const settings = this.deps.getSettings()
      await this.deps.syncStore.update(settings.projectRoot, (file) => {
        const now = new Date().toISOString()
        const bookRecord = file.books[book.id] || {
          bookId: book.id,
          bookTitle: book.title,
          projectRoot: settings.projectRoot,
          exportedAt: now,
          chapters: {}
        }
        bookRecord.chapters[key] = {
          chapterKey: key,
          chapterIndex: index,
          chapterTitle: title,
          contentHash,
          paths: [],
          status: 'error',
          error: message,
          exportedAt: now
        }
        file.books[book.id] = bookRecord
      })
    } catch {
      // 记录失败不覆盖原始导出错误
    }
  }
}
