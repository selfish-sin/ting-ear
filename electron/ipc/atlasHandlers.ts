import { ipcMain } from 'electron'
import { mergeAiSettings, resolveEngine } from '../../src/aiSettings'
import { chapterKey } from '../../src/utils/bookData'
import type { BookData } from '../../src/global'
import { collectStreamText } from '../services/ai/llm-caller'
import { AtlasGenerator } from '../services/ai/atlas-generator'
import { AtlasRepository } from '../services/ai/atlas-repository'
import { atlasQueue } from '../services/ai/atlas-queue'
import { buildChapterMentionCounts, buildCooccurrence } from '../services/ai/atlas-index'
import {
  createEmptyAtlas,
  isAtlasStale,
  mergeEntities,
  recountMentions
} from '../services/ai/atlas-types'
import type { AtlasFile } from '../services/ai/atlas-types'
import { LibraryStorage } from '../services/library-storage'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'

export interface AtlasHandlerDeps {
  getDataDir: () => string
  settingsService: SettingsService
  logService: LogService
}

export interface AtlasRequest {
  bookId: string
  chapterIndex?: number
  force?: boolean
}

function parseRequest(raw: unknown): AtlasRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<AtlasRequest>
  if (typeof value.bookId !== 'string' || !value.bookId) return null
  if (
    value.chapterIndex !== undefined &&
    (!Number.isInteger(value.chapterIndex) || value.chapterIndex < 0)
  ) {
    return null
  }
  return {
    bookId: value.bookId,
    ...(value.chapterIndex !== undefined ? { chapterIndex: value.chapterIndex } : {}),
    force: Boolean(value.force)
  }
}

/**
 * 书籍索引（atlas）IPC。
 * 生成走「深度任务」档（默认跟随小任务；与大纲同一档）；结果落 `atlas/<bookId>.json`。
 */
export function registerAtlasHandlers(deps: AtlasHandlerDeps): void {
  const { getDataDir, settingsService, logService } = deps
  const libraryStorage = new LibraryStorage(getDataDir)
  const repository = new AtlasRepository(getDataDir)
  let activeBatch: AbortController | null = null

  const generator = new AtlasGenerator({
    callText: async (messages, signal) => {
      // 索引抽取是长输出 + 结构理解 → 深度任务档（默认跟随小任务，可在设置里单独指一台更强的）
      const config = resolveEngine(mergeAiSettings(settingsService.get().ai), 'deep')
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      if (signal?.aborted) controller.abort()
      else signal?.addEventListener('abort', onAbort, { once: true })
      try {
        // 1600→3000：max_tokens 是上限不是计费；思考型模型的 reasoning 也占这份预算，留余量防截断
        return await collectStreamText(config, messages, controller.signal, { maxTokens: 3000 })
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
    },
    log: (level, message) => {
      if (level === 'error') logService.error('Atlas', message)
      else logService.info('Atlas', message)
    }
  })

  const chapterSentences = (book: BookData, chapterIndex: number): string[] => {
    const chapter = book.chapters[chapterIndex]
    if (!chapter) return []
    return book.sentences.slice(chapter.startIndex, chapter.startIndex + chapter.sentenceCount)
  }

  /** 单章生成 + 合并 + 落盘；contentHash 变了只清章节覆盖表，实体池保留 */
  const generateOne = async (
    book: BookData,
    chapterIndex: number,
    force: boolean,
    signal?: AbortSignal
  ): Promise<{ atlas: AtlasFile; cached: boolean }> => {
    const chapter = book.chapters[chapterIndex]
    if (!chapter) throw new Error('章节不存在')
    const key = chapterKey(chapter, chapterIndex)
    const contentHash = book.structureMeta?.contentHash || ''
    const existing = repository.load(book.id)
    const stale = existing ? isAtlasStale(existing, contentHash) : false
    const base: AtlasFile = existing
      ? stale
        ? { ...existing, chapterStatus: {} }
        : existing
      : createEmptyAtlas(book.id, contentHash)

    if (!force && !stale && base.chapterStatus[key]?.status === 'extracted') {
      return { atlas: base, cached: true }
    }

    const sentences = chapterSentences(book, chapterIndex)
    const extracted = await atlasQueue.run(`${book.id}:${key}`, () =>
      generator.extractChapter(
        {
          bookTitle: book.title,
          chapterTitle: chapter.title || '正文',
          chapterIndex,
          sentences
        },
        signal
      )
    )
    const merged = mergeEntities(extracted.entities, base.entities, {
      chapterIndex,
      chapterKey: key
    })
    const counts = buildChapterMentionCounts([{ chapterIndex, chapterKey: key, sentences }], merged)
    const next: AtlasFile = {
      ...base,
      contentHash,
      generatedAt: new Date().toISOString(),
      entities: recountMentions(merged, counts),
      chapterStatus: {
        ...base.chapterStatus,
        [key]: {
          status: 'extracted',
          contentHash,
          entityCount: extracted.entities.length,
          extractedAt: new Date().toISOString()
        }
      }
    }
    repository.save(next)
    return { atlas: next, cached: false }
  }

  ipcMain.handle('atlas:get', (_event, raw: unknown) => {
    const request = parseRequest(raw)
    if (!request) return { success: false, error: '索引请求参数无效' }
    const book = libraryStorage.loadSingleBook(request.bookId)
    if (!book) return { success: false, error: '书籍不存在' }
    const contentHash = book.structureMeta?.contentHash || ''
    const atlas = repository.load(request.bookId)
    return {
      success: true,
      atlas: atlas ?? undefined,
      stale: atlas ? isAtlasStale(atlas, contentHash) : false,
      chapterCount: book.chapters.length
    }
  })

  ipcMain.handle('atlas:generate', async (_event, raw: unknown) => {
    const request = parseRequest(raw)
    if (!request || request.chapterIndex === undefined) {
      return { success: false, error: '索引请求参数无效' }
    }
    const book = libraryStorage.loadSingleBook(request.bookId)
    if (!book) return { success: false, error: '书籍不存在' }
    try {
      const result = await generateOne(book, request.chapterIndex, Boolean(request.force))
      return { success: true, atlas: result.atlas, cached: result.cached }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('Atlas', `索引生成失败: ${message}`)
      return { success: false, error: message }
    }
  })

  /** 全书索引：逐章生成，进度事件 `atlas:progress`，可取消 */
  ipcMain.handle('atlas:browse', async (event, raw: unknown) => {
    const request = parseRequest(raw)
    if (!request) return { success: false, error: '索引请求参数无效' }
    const book = libraryStorage.loadSingleBook(request.bookId)
    if (!book) return { success: false, error: '书籍不存在' }
    if (activeBatch) return { success: false, error: '已有索引任务在运行' }

    const controller = new AbortController()
    activeBatch = controller
    let done = 0
    let failed = 0
    try {
      for (let index = 0; index < book.chapters.length; index += 1) {
        if (controller.signal.aborted) break
        try {
          const result = await generateOne(book, index, Boolean(request.force), controller.signal)
          if (!result.cached) done += 1
        } catch {
          failed += 1
        }
        if (!event.sender.isDestroyed()) {
          event.sender.send('atlas:progress', {
            bookId: book.id,
            chapterIndex: index,
            chapterTotal: book.chapters.length,
            done,
            failed
          })
        }
      }

      // 关系边全书只算一次（每章算会 O(n²) 重复）
      const latest = repository.load(book.id)
      if (latest && !controller.signal.aborted) {
        const chapters = book.chapters.map((chapter, index) => ({
          chapterIndex: index,
          chapterKey: chapterKey(chapter, index),
          sentences: book.sentences.slice(
            chapter.startIndex,
            chapter.startIndex + chapter.sentenceCount
          )
        }))
        repository.save({
          ...latest,
          relations: buildCooccurrence(chapters, latest.entities),
          generatedAt: new Date().toISOString()
        })
      }
      return { success: true, done, failed, cancelled: controller.signal.aborted }
    } finally {
      activeBatch = null
    }
  })

  ipcMain.handle('atlas:cancel', () => {
    if (!activeBatch) return { cancelled: false }
    activeBatch.abort()
    return { cancelled: true }
  })

  ipcMain.handle('atlas:delete', (_event, raw: unknown) => {
    const request = parseRequest(raw)
    if (!request) return { success: false, error: '索引请求参数无效' }
    repository.deleteBook(request.bookId)
    return { success: true }
  })
}
