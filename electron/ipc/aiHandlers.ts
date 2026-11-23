import { ipcMain } from 'electron'
import axios from 'axios'
import type { AiChatPayload, AiEmbeddingSettings, AiHistoryMessage, AiLlmSettings, AiQuestionCategory, AiSettings, BookData, ChapterOutlineGenerateRequest } from '../../src/global'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import { getDataDir, getIngestScheduler } from './fileHandlers'
import { mergeAiSettings, resolveEngine } from '../services/ai/ai-config'
import { JsonAiHistoryRepository } from '../services/ai/ai-history'
import { AiService } from '../services/ai/ai-service'
import { NmemBridge } from '../services/ai/nmem-bridge'
import type { NmemMemory } from '../services/ai/nmem-bridge'
import { OutlineGenerator } from '../services/ai/outline-generator'
import { ChapterOutlineRepository } from '../services/ai/outline-repository'
import { normalizeBookData } from '../../src/utils/bookData'
import { hashSentences } from '../../src/utils/contentHash'
import { extractErrorDetails, listModels, probeThinkingSupport } from '../services/ai/llm-caller'
import { generateChapterTitles, normalizeChapterTitleItems } from '../services/ai/chapter-title'
import { resolveCanonicalOutlineInput } from '../services/ai/outline-input'
import {
  generateChapterOutlineRecord,
  getEphemeralOutline,
  runOutlineBatch,
  cancelOutlineBatch,
  isOutlineBatchRunning
} from '../services/ai/outline-batch'
import { LibraryStorage } from '../services/library-storage'
import { isBookId } from '../utils/ipcValidate'
import { describeEmbeddingReadiness } from '../../src/aiSettings'
import { ingestBookLocal } from '../services/ai/local-ingest'
import { hasVectors, deleteVectors, searchBookVectors, readVectorMeta, VectorCompatError } from '../services/ai/vector-store'
import { callEmbedding } from '../services/ai/embedding-caller'
import { retrieveGlobal } from '../services/ai/global-retrieval'
import { McpHost } from '../services/ai/mcp-host'
import type { WebSearchResult } from '../services/ai/web-search-service'
import { semanticScholarSearch } from '../services/ai/semantic-scholar-service'
import { sciverseMetaSearch } from '../services/ai/sciverse-service'
import {
  isSearchProviderId,
  resolveProviderOrder,
  type ChannelId,
  type ProviderHealthSnapshot,
  type ProviderStatus,
  type SearchProviderId
} from '../../src/searchProviders'
import { probeAllProviders, probeProvider } from '../services/search/probe'
import { getHealthSnapshot, resetSearchHealth } from '../services/search/health'
import { webSearchConfigs, webSearchCustomChannels } from '../services/search/config'
import type { WebSearchProbeBackend } from '../../src/webSearch'
import type { AiMcpServerConfig } from '../../src/global'

/** 搜索渠道测试结果：ok 表示「这次 HTTP 调用成功」，0 条另作提示由 UI 区分 */
export interface WebSearchProbeResult {
  ok: boolean
  provider: string
  durationMs: number
  resultCount: number
  /** 前 3 条标题：给「确实搜到了」的实感 */
  samples: string[]
  /** 智谱实际服务引擎（cascade 轮换后真正吃额度的那个） */
  engine?: string
  /** 注册表源的探测诊断（按源 id 探测时返回） */
  providerId?: string
  status?: ProviderStatus
  httpStatus?: number
  code?: string
  /** 可执行的处置建议（额度耗尽 / Key 无效 / 限流…） */
  hint?: string
  creditsUsed?: number
  /** 批量探测（backend='all'）：每个源一行状态 */
  all?: Array<{
    ok: boolean
    providerId: string
    status: ProviderStatus
    httpStatus?: number
    code?: string
    hint?: string
    creditsUsed?: number
    durationMs: number
    resultCount: number
    samples: string[]
  }>
  error?: string
}

/** 渠道健康看板快照（不打网络，只读进程内状态机） */
export interface WebSearchHealthSnapshot {
  ok: boolean
  /** 源 id → 健康记录（含 status/until/at/durationMs/creditsUsed/hint） */
  health: Partial<Record<ChannelId, ProviderHealthSnapshot>>
  /** 当前顺序（含用户自定义 priority 与自定义渠道），UI 与编排共用同一份 */
  order: ChannelId[]
}

/** 清除熔断的结果：列出真正被清掉的源 */
export interface WebSearchHealthResetResult {
  ok: boolean
  cleared: ChannelId[]
}

/** 本地向量索引运行状态：bookId → AbortController。跨面板共享（AI 面板 + 知识库 tab） */
export const localIngestRunning = new Map<string, AbortController>()

export function registerAiHandlers(settingsService: SettingsService, logService: LogService): void {
  const history = new JsonAiHistoryRepository(getDataDir)
  const nmem = new NmemBridge(() => mergeAiSettings(settingsService.get().ai).nmem)
  const mcpHost = new McpHost(
    () => mergeAiSettings(settingsService.get().ai).mcp?.servers || []
  )

  /**
   * 正文改了但本地索引没重建时留可见证据。
   * 只读一次书架索引 + 向量元信息（都有缓存/小文件），失败不打断检索。
   */
  const warnIfVectorStale = async (
    bookId: string,
    onRetrievalError?: (message: string) => void
  ): Promise<void> => {
    try {
      const entry = new LibraryStorage(getDataDir).loadBookIndex().find((e) => e.id === bookId)
      const meta = await readVectorMeta(getDataDir, bookId)
      if (!entry || !meta.sourceFingerprint) return
      if (entry.fingerprint === meta.sourceFingerprint) return
      const message = '本书正文已修改，本地知识库未重建，检索证据可能来自旧正文（可在 AI 助手点知识库按钮重建）'
      logService.warn('AI', `${message} [bookId=${bookId}]`)
      onRetrievalError?.(message)
    } catch {
      // 索引/元信息读不到不影响检索
    }
  }

  /** 书内检索（search_book / 章节提问）：只走本地向量（天然按 bookId 过滤），不再混入全局 nmem */
  const combinedRetrieve = async (
    query: string,
    limit: number,
    signal: AbortSignal,
    options: {
      bookId?: string
      chapterIndex?: number
      category?: AiQuestionCategory
      /** 融合前两源原始命中数（trace 透明化：nmem / 本地） */
      onFusionStats?: (nmemHits: number, localHits: number) => void
    } = {},
    onRetrievalError?: (message: string) => void
  ) => {
    const { bookId, chapterIndex, category } = options
    // 书内检索（search_book）只走本地向量（天然按 bookId 过滤）。nmem /memories/search 是
    // 跨书全库接口、后端无按书过滤；混入 nmem 会把别书片段洗成当前书证据（如返回《…总体主义.txt》）。
    // 跨书检索请走全局对话 / search_nmem（retrieveGlobal / retrieveNmem）。
    if (!bookId) {
      options.onFusionStats?.(0, 0)
      return []
    }
    if (!hasVectors(getDataDir, bookId)) {
      options.onFusionStats?.(0, 0)
      return []
    }
    const embedding = mergeAiSettings(settingsService.get().ai).embedding
    // 就绪判定与按钮/建库共用一份（本地模式只要求模型文件路径）
    if (!describeEmbeddingReadiness(embedding).ready) {
      options.onFusionStats?.(0, 0)
      return []
    }
    // 正文改过但索引没重建：检索到的是旧正文，必须留可见证据
    void warnIfVectorStale(bookId, onRetrievalError)
    let vecResults: Array<{ id: string; content: string; source: string; score: number }> = []
    try {
      const { vectors } = await callEmbedding([query], embedding, signal)
      if (vectors.length) {
        // chapter 类问题：只在该章 chunk 上算 cosine，避免 topK 槽位被别章占满
        const chapterFilter =
          category === 'chapter' && chapterIndex !== undefined ? chapterIndex : undefined
        const results = await searchBookVectors(getDataDir, bookId, vectors[0], limit, 12000, {
          chapterFilter,
          expectedModel: embedding.model
        })
        vecResults = results.map((r, i) => ({
          id: `vec-${i}`,
          content: r.text,
          // 标准 [bookId=..][ch=..] 章名，buildSourceRefs / parseSourceMetadata 可解析
          source: `[bookId=${bookId}][ch=${r.chapter}] ${r.chapterTitle}`,
          score: r.score
        }))
      }
    } catch (error) {
      if (error instanceof VectorCompatError) {
        logService.warn('AI', `本地向量检索跳过：${error.message}`)
      }
      onRetrievalError?.(error instanceof Error ? error.message : String(error))
      vecResults = []
    }
    // searchBookVectors 已按 score 降序；单源无需 RRF，直接截断返回
    options.onFusionStats?.(0, vecResults.length)
    return vecResults.slice(0, limit)
  }

  /** 全库检索（侧栏「对话」页，无书上下文）：nmem 全局 + 全部本地向量库，RRF 融合 */
  const globalRetrieve = async (
    query: string,
    limit: number,
    signal: AbortSignal,
    options: {
      onError?: (message: string) => void
      bookIds?: string[]
      onExcluded?: (info: { count: number; sampleSource?: string }) => void
    } = {}
  ): Promise<NmemMemory[]> => {
    const aiSettings = mergeAiSettings(settingsService.get().ai)
    const embedding = aiSettings.embedding
    const embedReady = embedding.local
      ? Boolean(embedding.modelPath?.trim())
      : Boolean(embedding.baseUrl?.trim() && embedding.model?.trim())
    // 「仅书」白名单：书源索引（TTL 缓存在 bridge 内）；加载失败降级为标签过滤并提示，绝不空结果
    const bookSourceIndex = await nmem.loadBookSourceIndex(signal).catch((error) => {
      logService.warn(
        'AI',
        `书源索引加载失败，全库检索未做仅书过滤: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    })
    // 第二道防线：vectors/ 里可能残留已删书（旧版本删书不清向量）或备份副本，
    // 全库检索只认书架上仍存在的书。书架读取失败时不做限制——宁可多召回，也不能把结果清零。
    let shelfIds: string[] | null = null
    try {
      shelfIds = new LibraryStorage(getDataDir).loadShelf().map((entry) => entry.id)
    } catch (error) {
      logService.warn('AI', '全库检索：书架读取失败，未过滤残留向量库', String(error))
    }
    // 书架为空是合法状态（刚「清除书架」）：此时必须给空集合，让残留向量/nmem 全部被过滤，
    // 否则「清空书架后全库问答还能答出已删书内容」。只有读取失败（shelfIds === null）才放弃过滤。
    const bookIds =
      options.bookIds && options.bookIds.length > 0 ? options.bookIds : shelfIds
    return retrieveGlobal(query, limit, signal, {
      nmemEnabled: aiSettings.nmem.enabled,
      nmemSearch: (q, n, s) => nmem.search(q, n, s),
      embedReady,
      embedText: async (q, s) => {
        const { vectors } = await callEmbedding([q], embedding, s)
        if (!vectors.length) throw new Error('嵌入服务未返回向量')
        return vectors[0]
      },
      getDataDir,
      expectedModel: embedding.model,
      onRetrievalError: options.onError,
      bookSourceIndex,
      onExcluded: (info) => {
        options.onExcluded?.(info)
        if (info.count > 0) {
          logService.info(
            'AI',
            `全库检索：跳过非书源 ${info.count} 条${
              info.sampleSource ? `（例：${info.sampleSource}）` : ''
            }`
          )
        }
      },
      ...(bookIds ? { bookFilter: new Set(bookIds) } : {})
    })
  }

  const service = new AiService({
    getSettings: () => mergeAiSettings(settingsService.get().ai),
    history,
    retrieve: (query, limit, signal, options, onRetrievalError) =>
      combinedRetrieve(query, limit, signal, options, onRetrievalError),
    /** 纯 nmem 知识库检索（跨书全局）：search_nmem 工具专用；nmem.search 自带 src→书名标签解析 */
    retrieveNmem: (query, limit, signal) => nmem.search(query, limit, signal),
    retrieveGlobal: (query, limit, signal, options) =>
      globalRetrieve(query, limit, signal, options),
    mcpHost,
    onRetrievalError: (error) => {
      logService.warn('AI', `知识库检索降级为普通对话: ${error instanceof Error ? error.message : String(error)}`)
    },
    onWebSearch: (info) => {
      const detail = {
        query: info.query.slice(0, 200),
        at: info.at,
        provider: info.provider,
        resultCount: info.resultCount,
        synthesis: info.synthesis
      }
      const line = `联网搜索: provider=${info.provider} 结果=${info.resultCount} 耗时=${info.durationMs}ms${
        info.synthesis ? ` 综合=${info.synthesis}` : ''
      }`
      // 有渠道失败时升级为 warn 并把原因带上（部分渠道兜底成功也算，用户要能看出哪条链坏了）；
      // 综合降级同理（applied=false）——不能让「模型没看到要点」变成静默行为
      const degraded = Boolean(info.error) || info.synthesis?.includes('降级')
      if (degraded) {
        const notes = [
          info.error ? `失败渠道: ${info.error}` : '',
          info.synthesis?.includes('降级') ? `综合层: ${info.synthesis}` : ''
        ].filter(Boolean)
        logService.warn('AI', line, notes.join(' | '), detail)
      } else {
        logService.info('AI', line, detail)
      }
    },
    onToolCall: (info) => {
      logService.info(
        'AI',
        `工具调用: ${info.name} ${info.ok ? 'ok' : 'fail'} ${info.durationMs}ms`
      )
    },
    onModelError: (info) => {
      // 记录模型请求失败（含 400 服务端原文），供排查首轮间歇 400
      const detail = info.message.slice(0, 500)
      logService.error(
        'AI',
        `模型请求失败[${info.code}]${info.model ? ` model=${info.model}` : ''}: ${detail}`,
        detail,
        { code: info.code, model: info.model, at: info.at }
      )
    },
    onSuggestions: (info) => {
      const engine = info.engineName ? ` model=${info.engineName}` : ''
      if (info.error) {
        logService.warn('AI', `推荐追问生成失败${engine}: ${info.error}`)
      } else if (info.rawPreview) {
        logService.info(
          'AI',
          `推荐追问生成: 模型输出未解析出有效问题，已用兜底问题${engine}；原始输出：${info.rawPreview}`
        )
      } else {
        logService.info('AI', `推荐追问生成: ${info.count} 条${engine}`)
      }
    },
  })

  // localIngestRunning 已移到模块级导出，供 kbHandlers 共享

  ipcMain.handle('ai:chat', (event, requestId: string, payload: AiChatPayload) => {
    if (!requestId || !payload?.bookId || !Array.isArray(payload.messages)) {
      return { success: false, error: 'AI 请求参数不完整' }
    }
    void service.chat(requestId, payload, event.sender)
    return { success: true }
  })

  ipcMain.handle('ai:cancel', (_event, requestId: string) => ({
    success: service.cancel(requestId)
  }))

  /** 换一批：重新生成某条消息的推荐追问（结果经 ai:chat:suggestions 事件回传） */
  ipcMain.handle(
    'ai:chat:suggestions:regenerate',
    (
      event,
      requestId: string,
      bookId: string,
      bookTitle: string,
      conversationId: string,
      messages: AiHistoryMessage[]
    ) => {
      if (typeof requestId !== 'string' || !requestId) return { ok: false }
      const sender = {
        send: (channel: string, payload: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) event.sender.send(channel, payload)
        }
      }
      return {
        ok: service.regenerateSuggestions(requestId, bookId, bookTitle, conversationId, messages, sender)
      }
    }
  )

  // === 多会话管理 ===
  ipcMain.handle('ai:conv:list', (_event, bookId: string) => history.listConversations(bookId))
  ipcMain.handle('ai:conv:load', (_event, bookId: string, convId: string) => history.loadConversation(bookId, convId))
  ipcMain.handle(
    'ai:conv:create',
    (
      _event,
      bookId: string,
      title?: string,
      options?: { scope?: 'chapter' | 'book'; chapterKey?: string }
    ) => history.createConversation(bookId, title, options)
  )
  /** 打开书/面板：恢复上次会话；可按章/全书指定 */
  ipcMain.handle(
    'ai:conv:ensure',
    (
      _event,
      bookId: string,
      options?: { scope?: 'chapter' | 'book'; chapterKey?: string; chapterTitle?: string }
    ) => history.ensureActiveConversation(bookId, options)
  )

  // === MCP 宿主 ===
  ipcMain.handle('ai:mcp:list-tools', async () => {
    const settings = mergeAiSettings(settingsService.get().ai)
    if (!settings.mcp?.enabled) {
      return { success: true, tools: [], message: 'MCP 总开关已关闭' }
    }
    const enabledServers = (settings.mcp?.servers || []).filter((s) => s.enabled)
    if (enabledServers.length === 0) {
      return {
        success: true,
        tools: [],
        message: '未启用任何 MCP 服务：请在下方打开至少一个服务的「启用」开关'
      }
    }
    try {
      const tools = await mcpHost.refreshTools()
      const errors = mcpHost.getLastRefreshErrors()
      if (errors.length) {
        logService.warn('AI', `MCP 工具刷新部分失败: ${errors.join('；')}`)
      }
      let message: string | undefined
      if (tools.length === 0 && errors.length > 0) {
        message = errors.join('；')
      } else if (tools.length === 0) {
        message = '已启用服务但未列出工具（检查 command/URL 后点「测试连通」）'
      } else if (errors.length > 0) {
        message = `已加载 ${tools.length} 个工具；部分失败：${errors.join('；')}`
      }
      return {
        success: true,
        tools: tools.map((t) => ({
          exposedName: t.exposedName,
          name: t.name,
          serverId: t.serverId,
          serverName: t.serverName,
          description: t.description || ''
        })),
        message,
        errors
      }
    } catch (error) {
      return {
        success: false,
        tools: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle('ai:mcp:probe', async (_event, server: AiMcpServerConfig) => {
    try {
      const result = await mcpHost.probe(server)
      return { success: result.ok, ...result }
    } catch (error) {
      return {
        success: false,
        ok: false,
        toolCount: 0,
        tools: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
  ipcMain.handle('ai:conv:save', (_event, bookId: string, convId: string, messages: unknown[]) => {
    history.saveConversation(bookId, convId, messages as never[])
    return { success: true }
  })
  ipcMain.handle('ai:conv:delete', (_event, bookId: string, convId: string) => {
    history.deleteConversation(bookId, convId)
    return { success: true }
  })
  ipcMain.handle('ai:conv:rename', (_event, bookId: string, convId: string, title: string) => {
    const ok = history.renameConversation(bookId, convId, title)
    return ok ? { success: true } : { success: false, error: '重命名失败' }
  })
  ipcMain.handle('ai:conv:set-active', (_event, bookId: string, convId: string) => {
    const ok = history.setActiveConversation(bookId, convId)
    return { success: ok }
  })
  ipcMain.handle(
    'ai:conv:focus-books',
    (_event, bookId: string, convId: string, bookIds: string[] | null) => {
      if (!bookId || !convId || (bookIds !== null && !Array.isArray(bookIds))) {
        return { success: false, error: '参数不完整' }
      }
      return history.focusBooks(bookId, convId, bookIds)
    }
  )

  ipcMain.handle('ai:nmem:status', async (_event, force = false) => {
    try {
      return await nmem.checkHealth({ force })
    } catch (error) {
      return {
        status: 'offline' as const,
        checkedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  /** 单本书是否已同步到知识库（本地 ingest-status，不打网络） */
  ipcMain.handle('ai:nmem:book-status', async (_event, bookId: string) => {
    const scheduler = getIngestScheduler()
    if (!scheduler || !bookId) {
      return { status: 'none' as const }
    }
    try {
      return await scheduler.getBookIngestStatus(bookId)
    } catch (error) {
      return {
        status: 'none' as const,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  const fetchModels = async (config: AiLlmSettings) => {
    try {
      const models = await listModels(config)
      return { success: true, models }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  ipcMain.handle('ai:models:list', (_event, config: AiLlmSettings) => fetchModels(config))
  ipcMain.handle('ai:model:test', (_event, config: AiLlmSettings) => fetchModels(config))
  /**
   * 检测思考模式（设置页「检测思考」）。
   * 与「测试连接」不同：测试连接只拉 /models（证明 Key 与地址可用），
   * 这里要真实发 1~2 次极小对话，才能判断「思考型」「禁用参数是否生效」。
   */
  ipcMain.handle('ai:thinking:probe', (_event, config: AiLlmSettings) =>
    probeThinkingSupport(config)
  )

  ipcMain.handle('ai:nmem:ingest', async (event, value: BookData, options?: { force?: boolean }) => {
    const book = normalizeBookData(value)
    if (!book) return { success: false, error: '书籍数据无效' }

    // 本地向量化已解耦：只由 AI 助手的专用 KnowledgeBaseButton（ai:vec:ingest）发起。
    // 此处不再自动连带 ingestBookLocal——否则未点向量化按钮也会出现向量化进度
    // （KnowledgeBaseButton 会因 progress 事件假显 building），无法辨识是否真正向量化过。

    // nmem 同步（主路径）
    const scheduler = getIngestScheduler()
    if (!scheduler) {
      return { success: false, error: '知识库调度器未就绪，请稍后重试' }
    }
    try {
      const ok = await scheduler.tryIngest(book, { force: Boolean(options?.force) })
      logService.info(
        'AI',
        `知识库整本导入: 《${book.title}》${ok ? '完成' : '失败（将在连接后自动重试）'}`
      )
      return { success: ok, ingested: ok ? 1 : 0, skipped: 0 }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `知识库导入失败: ${message}`)
      return { success: false, error: message }
    }
  })

  ipcMain.handle('ai:history:clear', (_event, bookId?: string) => {
    try {
      history.clear(bookId)
      logService.info('AI', bookId ? `清空书籍对话历史: ${bookId}` : '清空全部 AI 对话历史')
      return { success: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `清空对话历史失败: ${message}`)
      return { success: false, error: message }
    }
  })

  // === AI 大纲生成 ===
  const outlineGen = new OutlineGenerator({
    // 大纲生成统一走辅助任务引擎（与 AI 章节名/推荐追问/网页综合同一台，见设置→AI→模型）
    getSettings: () => resolveEngine(mergeAiSettings(settingsService.get().ai), 'aux'),
    getOutlineSystemPrompt: () => mergeAiSettings(settingsService.get().ai).chat.outlineSystemPrompt,
    getOutlineLengthTiers: () => mergeAiSettings(settingsService.get().ai).chat.outlineLengthTiers,
    getDataDir,
    onProgress: (chapterIndex, total) => {
      logService.info('AI', `大纲生成进度: ${chapterIndex + 1}/${total}`)
    },
    log: (level, message) => {
      if (level === 'error') logService.error('AI', message)
      else logService.info('AI', message)
    }
  })

  const getOutlineRepository = () => new ChapterOutlineRepository(getDataDir())
  const normalizeOutlineRequest = (value: unknown): Pick<ChapterOutlineGenerateRequest, 'bookId' | 'chapterIndex' | 'chapterKey' | 'ephemeralText'> | null => {
    if (!value || typeof value !== 'object') return null
    const request = value as Partial<ChapterOutlineGenerateRequest>
    if (
      typeof request.bookId !== 'string' ||
      typeof request.chapterKey !== 'string' ||
      typeof request.chapterIndex !== 'number' ||
      !Number.isInteger(request.chapterIndex) ||
      request.chapterIndex < 0
    ) return null
    // ephemeralText 只做形状放行；逐元素严格校验统一在 resolveCanonicalOutlineInput
    const ephemeralSource = (request as { ephemeralText?: unknown }).ephemeralText
    const ephemeralText =
      ephemeralSource && typeof ephemeralSource === 'object' &&
      Array.isArray((ephemeralSource as { sentences?: unknown }).sentences)
        ? (ephemeralSource as ChapterOutlineGenerateRequest['ephemeralText'])
        : undefined
    return {
      bookId: request.bookId,
      chapterIndex: request.chapterIndex,
      chapterKey: request.chapterKey,
      ...(ephemeralText ? { ephemeralText } : {})
    }
  }

  ipcMain.handle('ai:outline:get', (_event, rawRequest: unknown) => {
    const request = normalizeOutlineRequest(rawRequest)
    if (!request) return { success: false, error: '大纲请求参数无效' }
    const resolved = resolveCanonicalOutlineInput(getDataDir(), request)
    if (!resolved.input) return { success: false, error: resolved.error }
    const contentHash = hashSentences(resolved.input.sentences)
    // 临时文本走进程内内存缓存；书架书走 outlines/<bookId>.json
    const record = resolved.input.ephemeral
      ? getEphemeralOutline(request.bookId, request.chapterKey, contentHash)
      : getOutlineRepository().load(request.bookId, request.chapterKey, contentHash)
    return { success: true, record: record || undefined }
  })

  // AI 章节名生成（阅读页手动触发；aux 引擎；渲染层已按 isAiRenamableTitle 过滤目标章节）
  ipcMain.handle('ai:chapter-title:generate', async (_event, rawRequest: unknown) => {
    try {
      const request =
        rawRequest && typeof rawRequest === 'object' ? (rawRequest as Record<string, unknown>) : null
      if (!request) return { success: false, error: '章节命名请求参数无效' }
      const bookId = typeof request.bookId === 'string' ? request.bookId : ''
      if (!bookId) return { success: false, error: '章节命名缺少 bookId' }
      const bookTitle =
        typeof request.bookTitle === 'string' && request.bookTitle.trim()
          ? request.bookTitle.trim()
          : '未命名书'
      const items = normalizeChapterTitleItems(request.items)
      if (!items) {
        return {
          success: false,
          error: '章节命名条目无效（需 1~500 条含合法 index/sentenceCount 的章节）'
        }
      }
      const engine = resolveEngine(mergeAiSettings(settingsService.get().ai), 'aux')
      if (!engine.baseUrl || !engine.model) {
        return { success: false, error: '辅助任务引擎未配置，请先在设置 → AI → 模型中配置引擎' }
      }
      const started = Date.now()
      const results = await generateChapterTitles(engine, bookTitle, items, new AbortController().signal)
      const ok = results.filter((r) => r.title).length
      logService.info(
        'AI',
        `AI 章节名: 《${bookTitle}》 成功 ${ok}/${items.length}，耗时 ${Date.now() - started}ms`
      )
      const firstFail = results.find((r) => r.error)
      if (firstFail) {
        const failCount = results.length - ok
        logService.warn(
          'AI',
          `AI 章节名: ${failCount} 章失败（首条: 第${firstFail.index + 1}章 ${firstFail.error}）`
        )
      }
      return { success: true, results }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `AI 章节名生成失败: ${message}`)
      return { success: false, error: message }
    }
  })

  ipcMain.handle('ai:outline:generate', async (_event, rawRequest: unknown) => {
    const request = normalizeOutlineRequest(rawRequest)
    if (!request) return { success: false, error: '大纲请求参数无效' }
    const force =
      Boolean(rawRequest && typeof rawRequest === 'object' && (rawRequest as { force?: unknown }).force)
    const summaryLengthRaw =
      rawRequest && typeof rawRequest === 'object' && (rawRequest as { summaryLength?: unknown }).summaryLength
    const summaryLength =
      typeof summaryLengthRaw === 'number' && Number.isFinite(summaryLengthRaw) && summaryLengthRaw > 0
        ? Math.floor(summaryLengthRaw)
        : undefined
    const resolved = resolveCanonicalOutlineInput(getDataDir(), request)
    if (!resolved.input) return { success: false, error: resolved.error }
    const input = resolved.input
    try {
      const result = await generateChapterOutlineRecord(getDataDir, outlineGen, input, force, summaryLength, { ephemeral: input.ephemeral })
      if (result.status === 'failed') {
        logService.error('AI', `大纲生成失败: ${result.error ?? 'unknown'}`)
        return { success: false, error: result.error }
      }
      if (result.record) {
        if (result.cache === 'hit' || result.status === 'skipped') {
          logService.info(
            'AI',
            `大纲缓存命中: ${input.bookId} 第${input.chapterIndex + 1}章，schema=${result.record.schemaVersion ?? 1} summary=${result.record.summary ? result.record.summary.length + '字' : 'short'}`
          )
        } else {
          logService.info(
            'AI',
            `大纲生成完成: ${input.bookId} 第${input.chapterIndex + 1}章，summary=${result.record.summary ? result.record.summary.length + '字' : 'short'} cache=${result.cache ?? 'write'}`
          )
        }
      }
      return { success: true, record: result.record }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `大纲生成失败: ${message}`)
      return { success: false, error: message }
    }
  })

  ipcMain.handle('ai:outline:regenerate-all', (event, rawPayload?: unknown) => {
    if (isOutlineBatchRunning()) {
      return { accepted: false, reason: 'already-running' }
    }
    const force = Boolean(rawPayload && typeof rawPayload === 'object' && (rawPayload as { force?: unknown }).force)
    // 只读轻量索引统计总数，不加载全书（loadAll 会同步读全部书文件阻塞主进程）
    const storage = new LibraryStorage(getDataDir)
    const bookTotal = storage.loadShelf().filter((e) => (e.chapterCount ?? 0) > 0).length

    void runOutlineBatch({
      getDataDir,
      generator: outlineGen,
      force,
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('ai:outline:batch-progress', progress)
        }
      }
    })

    return { accepted: true, bookTotal }
  })

  ipcMain.handle('ai:outline:cancel-batch', () => {
    if (isOutlineBatchRunning()) {
      cancelOutlineBatch()
      return { cancelled: true }
    }
    return { cancelled: false }
  })

  // === 联网搜索渠道测试 ===

  /**
   * 搜索源连接测试：**按源 id 探测**（或 `'all'` 一次测全部），**不走回退链**——
   * 否则 Key 填错会被 DDG 兜底成「测试通过」，用户拿到假绿灯。
   * 复用 `probeProvider`（与 auto 链同一份执行/分类逻辑），失败原因与真实调用一致。
   * 入参带 settings（沿用 ai:embed:test 形态）→ 测的是表单当前值，无需先保存。
   */
  ipcMain.handle(
    'ai:websearch:test',
    async (
      _event,
      payload: { settings: AiSettings; backend: WebSearchProbeBackend }
    ): Promise<WebSearchProbeResult> => {
      const started = Date.now()
      const backend = payload?.backend
      const settings = payload?.settings
      const fail = (error: string): WebSearchProbeResult => ({
        ok: false,
        provider: backend || 'unknown',
        durationMs: Date.now() - started,
        resultCount: 0,
        samples: [],
        error
      })
      if (!settings || !backend) return fail('测试参数缺失')

      // 注册表里的源（含 Tavily / Firecrawl / 智谱…）走统一探测
      if (isSearchProviderId(backend)) {
        const result = await probeProvider(backend, settings)
        return {
          ok: result.ok,
          provider: result.providerId,
          providerId: result.providerId,
          status: result.status,
          httpStatus: result.httpStatus,
          code: result.code,
          hint: result.hint,
          creditsUsed: result.creditsUsed,
          durationMs: result.durationMs,
          resultCount: result.resultCount,
          samples: result.samples,
          engine: result.detail
        }
      }
      // 批量：一次给出所有源的状态表
      if (backend === 'all') {
        const all = await probeAllProviders(settings)
        return {
          ok: all.some((r) => r.ok),
          provider: 'all',
          durationMs: Date.now() - started,
          resultCount: all.filter((r) => r.ok).length,
          samples: [],
          all: all.map((r) => ({
            ok: r.ok,
            providerId: r.providerId,
            status: r.status,
            httpStatus: r.httpStatus,
            code: r.code,
            hint: r.hint,
            creditsUsed: r.creditsUsed,
            durationMs: r.durationMs,
            resultCount: r.resultCount,
            samples: r.samples
          }))
        }
      }

      // 到这里只可能是论文源（搜索源与 'all' 已在上面处理）
      const query = 'machine learning'
      try {
        let results: WebSearchResult[] = []
        if (backend === 'semantic-scholar') {
          results = await semanticScholarSearch(query, {
            maxResults: 5,
            apiKey: settings.webSearch?.semanticScholarApiKey
          })
        } else if (backend === 'sciverse') {
          const token = settings.webSearch?.sciverseApiKey?.trim()
          if (!token) return fail('未配置 SciVerse Token')
          results = await sciverseMetaSearch(query, {
            maxResults: 5,
            apiKey: token,
            baseUrl: settings.webSearch?.sciverseBaseUrl
          })
        } else {
          return fail(`未知渠道：${String(backend)}`)
        }
        return {
          ok: true,
          provider: results[0]?.provider || backend,
          durationMs: Date.now() - started,
          resultCount: results.length,
          samples: results.slice(0, 3).map((r) => r.title)
        }
      } catch (error) {
        // axios 的「Request failed with status code 401」对用户毫无信息量。
        // 服务端 body 里通常是「令牌已过期或验证不正确」这类可行动原因，取出来给用户看：
        // 用户要能一眼分辨是 Key 无效、额度耗尽还是服务未开通。
        if (axios.isAxiosError(error) && error.response) {
          const details = await extractErrorDetails(error.response.data)
          const status = error.response.status
          return fail(details ? `HTTP ${status}：${details}` : `HTTP ${status}：请求失败（无响应正文）`)
        }
        return fail(error instanceof Error ? error.message : String(error))
      }
    }
  )

  // === 渠道健康看板（进程内熔断状态） ===

  /**
   * 全渠道健康快照 + 当前顺序，供设置页健康看板渲染。
   *
   * 与「测试连接」的区别：这里**不打网络**，只回读进程内状态机（上次结果/耗时/额度/熔断到期）。
   * 可用性文案由渲染层用 `providerAvailability` 自行派生——跳过原因那里能拿到源级定制文案，
   * IPC 不再搬运第二份文案（避免两处措辞漂移）。
   */
  ipcMain.handle('ai:search:health', (): WebSearchHealthSnapshot => {
    const settings = mergeAiSettings(settingsService.get().ai)
    return {
      ok: true,
      health: getHealthSnapshot(),
      order: resolveProviderOrder(
        webSearchConfigs(settings),
        webSearchCustomChannels(settings)
      ).map((m) => m.id)
    }
  })

  /**
   * 清除熔断（不传 id = 全部清除）。
   *
   * 为什么需要这个能力：熔断是**进程内**状态（重启即清，见 health.ts），
   * 用户充值/修好配置后本不该为了清一块内存去重启应用。
   * 只影响健康记录，不改任何配置，所以是安全的即时操作。
   */
  ipcMain.handle(
    'ai:search:health:reset',
    (_event, id?: SearchProviderId): WebSearchHealthResetResult => {
      const cleared = resetSearchHealth(id)
      return { ok: true, cleared }
    }
  )

  // === 本地向量知识库 ===

  /** 嵌入连接测试：远程打 /embeddings，本地则加载 GGUF 算一个向量 */
  ipcMain.handle('ai:embed:test', async (_event, settings: AiEmbeddingSettings) => {
    try {
      const { dimension } = await callEmbedding(['测试'], settings)
      return { success: true, dimension }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle('ai:vec:status', async (_event, bookId: string) => {
    // 返回完整向量元信息（model/dimension/chunkCount/createdAt），
    // 前端据此判断当前 embedding 配置是否与已建向量库兼容（模型变更需重建）
    if (!isBookId(bookId)) return { exists: false, running: false }
    const meta = await readVectorMeta(getDataDir, bookId)
    return { ...meta, running: localIngestRunning.has(bookId) }
  })

  ipcMain.handle('ai:vec:ingest', async (event, value: BookData) => {
    const book = normalizeBookData(value)
    if (!book) return { success: false, error: '书籍数据无效' }
    if (localIngestRunning.has(book.id)) return { success: false, error: '该书正在建立知识库' }

    const embedding = mergeAiSettings(settingsService.get().ai).embedding
    const readiness = describeEmbeddingReadiness(embedding)
    if (!readiness.ready) {
      return { success: false, error: readiness.reason }
    }

    localIngestRunning.set(book.id, new AbortController())
    const ac = localIngestRunning.get(book.id)!
    try {
      await ingestBookLocal(book, embedding, getDataDir, (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('ai:vec:progress', progress)
        }
      }, ac.signal)
      logService.info('AI', `本地知识库建立完成: 《${book.title}》`)
      return { success: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `本地知识库建立失败: ${message}`)
      return { success: false, error: message }
    } finally {
      localIngestRunning.delete(book.id)
    }
  })

  ipcMain.handle('ai:vec:delete', async (_event, bookId: string) => {
    if (!isBookId(bookId)) return { success: false, error: '书籍 ID 无效' }
    await deleteVectors(getDataDir, bookId)
    return { success: true }
  })

  ipcMain.handle('ai:vec:cancel', (event, bookId: string) => {
    const ac = localIngestRunning.get(bookId)
    if (!ac) return { success: false, error: '该书没有正在进行的本地索引' }
    ac.abort()
    // 不在这里删除锁：in-flight 的 ingest 收到 abort 后会在 finally 里删除。
    // 立即删除会让用户可重复点击「建立」→ 同一本书向量文件被两次并发写。
    if (!event.sender.isDestroyed()) {
      event.sender.send('ai:vec:progress', {
        bookId, phase: 'error', current: 0, total: 0, totalChunks: 0, error: '已取消'
      })
    }
    logService.info('AI', `本地知识库索引已取消: ${bookId}`)
    return { success: true }
  })
}
