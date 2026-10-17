import type {
  AiChatPayload,
  AiConvScope,
  AiHistoryMessage,
  AiHistoryRepository,
  AiLlmSettings,
  AiPromptMessage,
  AiQuestionCategory,
  AiSourceRef,
  AiSettings,
  AiToolCall,
  AiToolTrace,
  AiTurnStep,
  AiWebSourceRef
} from '../../../src/global'
import {
  AiServiceError,
  streamChat,
  collectStreamText,
  type StreamChatOptions,
  type StreamPart,
  type StreamToolCall
} from './llm-caller'
import { resolveEngine } from './ai-config'
import { NmemBridgeError, type NmemMemory } from './nmem-bridge'
import { parseSuggestionList, fallbackSuggestions, withSuggestionFallbacks } from './suggestions-parser'
import { polishTitleText } from './ai-history'
import { type WebSearchResult } from './web-search-service'
import { runSearchChain } from '../search/chain'
import { webSearchConfigs,
  webSearchCustomChannels, webSearchProviderOptions } from '../search/config'
import { semanticScholarSearch } from './semantic-scholar-service'
import { sciverseMetaSearch } from './sciverse-service'
import { resolveWebSearchHttpBackend } from '../../../src/webSearch'
import {
  BUILTIN_TOOL_NAMES,
  executeBuiltinTool,
  excludePrefetchedBookTool,
  isBuiltinTool,
  listBuiltinToolDefs,
  toolsSystemPrompt,
  type OpenAiToolDef
} from './tool-registry'
// 搜索配置统一走 `../search/config`（注册表驱动的 providers map）

import type { McpHost } from './mcp-host'

interface AiEventSender {
  send: (channel: string, payload: Record<string, unknown>) => void
}

interface AiServiceDependencies {
  getSettings: () => AiSettings
  history: AiHistoryRepository
  stream?: (
    config: AiLlmSettings,
    messages: AiPromptMessage[],
    signal: AbortSignal,
    toolsOrOptions?: unknown[] | StreamChatOptions
  ) => AsyncGenerator<string | StreamPart>
  retrieve?: (
    query: string,
    limit: number,
    signal: AbortSignal,
    options: {
      bookId?: string
      chapterIndex?: number
      category?: AiQuestionCategory
      /** 融合检索两源原始命中数（nmem / 本地向量），供 trace 透明化展示 */
      onFusionStats?: (nmemHits: number, localHits: number) => void
    },
    /** nmem 检索失败但对话继续（本地向量兜底）时通知上层记录降级原因 */
    onRetrievalError?: (message: string) => void
  ) => Promise<NmemMemory[]>
  /** 纯 nmem 知识库检索（跨书全局），供 search_nmem 工具 */
  retrieveNmem?: (query: string, limit: number, signal: AbortSignal) => Promise<NmemMemory[]>
  /** 全库检索（scope='global'，无书上下文）：nmem 全局 + 全部本地向量库 RRF；bookIds 限定检索的书 */
  retrieveGlobal?: (
    query: string,
    limit: number,
    signal: AbortSignal,
    options?: {
      /** nmem/本地检索失败但不阻断对话时记录降级原因 */
      onError?: (message: string) => void
      bookIds?: string[]
      /** 非书源被排除后回调（「仅书」白名单透明化，trace summary 展示计数） */
      onExcluded?: (info: { count: number; sampleSource?: string }) => void
    }
  ) => Promise<NmemMemory[]>
  onRetrievalError?: (error: unknown) => void
  /** 联网/学术搜索调用日志（error 非空 = 有渠道失败，原因必须可见，不静默） */
  onWebSearch?: (info: {
    query: string
    provider: string
    resultCount: number
    durationMs: number
    at: string
    error?: string
    /** 辅助模型综合层的去向：成功「aux 综合 N/M 条」，降级「综合超时 3000ms，降级原文」 */
    synthesis?: string
  }) => void
  /** 可选 MCP 宿主；不传则仅用内置工具 */
  mcpHost?: McpHost
  onToolCall?: (info: {
    name: string
    ok: boolean
    durationMs: number
    at: string
  }) => void
  /** 模型请求失败（如 400/500）日志：记录 status、服务端原文、模型名、消息 role 序列，
   *  供排查首轮 400 等间歇失败 */
  onModelError?: (info: {
    code: string
    message: string
    model?: string
    messageRoles?: string[]
    at: string
  }) => void
  /** 推荐追问生成结果（成功条数 / 失败原因），写入日志面板便于用户自查 */
  onSuggestions?: (info: {
    requestId: string
    count: number
    error?: string
    rawPreview?: string
    engineName?: string
  }) => void
  /** 全书模式：读取该书大纲缓存摘要（schema=3，按章序）；缺省则全书会话无大纲层 */
  loadBookOutline?: (bookId: string) => BookOutlineContext | null
}

import {
  buildSourceRefs,
  isAcademicWebSource,
  parseSourceMetadata,
  toWebSourceRefs,
  type SourceMetadata
} from './source-utils'
import { TurnTimeline } from './turn-timeline'
import { shouldSynthesize, summarizeWebResults } from './web-synthesis'
import {
  buildPromptMessages,
  buildRetrievalQuery,
  classifyQuestion,
  isBookOutlineDegraded,
  normalizeForcedCaps,
  optimizeSearchQuery,
  retrieveWithBudget,
  shouldPrefetchBookRetrieve,
  shouldPrefetchExternalEvidence,
  withForcedToolsEnabled,
  FORCE_CAP_TO_TOOL,
  PREFETCH_RETRIEVE_BUDGET_MS,
  type BookOutlineContext
} from './chat-prompt'
import {
  makeToolTrace,
  mergeSources,
  mergeWebSources,
  summarizeToolResult
} from './tool-trace-utils'

export {
  buildSourceRefs,
  parseSourceMetadata,
  toWebSourceRefs,
  type SourceMetadata
}
export {
  buildPromptMessages,
  buildRetrievalQuery,
  classifyQuestion,
  isBookOutlineDegraded,
  optimizeSearchQuery,
  shouldPrefetchBookRetrieve,
  shouldPrefetchExternalEvidence,
  type BookOutlineContext
} from './chat-prompt'
export { clipToolResult, formatToolArguments } from './tool-trace-utils'


/** 换一批生成建议所需的最小 payload 字段（渲染层消息快照即可重建） */
interface SuggestionContextPayload {
  bookId: string
  bookTitle: string
  conversationId?: string
  currentChapterIndex?: number
  /** 全库对话时剔除书名/书籍措辞（bookTitle 是桶标签，不是真实书名） */
  scope?: AiConvScope
}

export class AiService {
  private readonly controllers = new Map<string, AbortController>()
  private readonly stream: NonNullable<AiServiceDependencies['stream']>

  constructor(private readonly dependencies: AiServiceDependencies) {
    this.stream = dependencies.stream || streamChat
  }

  cancel(requestId: string): boolean {
    const controller = this.controllers.get(requestId)
    if (!controller) return false
    controller.abort()
    return true
  }

  async chat(requestId: string, payload: AiChatPayload, sender: AiEventSender): Promise<void> {
    this.cancel(requestId)
    const controller = new AbortController()
    this.controllers.set(requestId, controller)
    const settings = this.dependencies.getSettings()
    const recentMessages = payload.messages.slice(-settings.chat.maxHistoryMessages)
    const category = classifyQuestion(settings, payload)
    let chatEngine: ReturnType<typeof resolveEngine> | undefined

    // 全书模式：读大纲缓存摘要（缺口判定 + prompt 层由 buildPromptMessages 用；degraded 状态走 done 事件）
    const bookOutline = payload.scope === 'book'
      ? this.dependencies.loadBookOutline?.(payload.bookId) ?? null
      : null
    const bookOutlineDegraded = bookOutline ? isBookOutlineDegraded(bookOutline) : undefined

    try {
      chatEngine = resolveEngine(settings, 'chat')
      if (!chatEngine.baseUrl?.trim() || !chatEngine.model?.trim()) {
        sender.send('ai:chat:error', {
          requestId,
          code: 'model_error',
          message:
            'AI 引擎未配置完整：请打开「设置 → AI」，为对话引擎填写服务地址和模型名称（例如 DeepSeek：https://api.deepseek.com/v1 + deepseek-chat）'
        })
        return
      }

      const forceTools = payload.forceTools === true
      const forcedCaps = normalizeForcedCaps(payload)
      const forcing = forcedCaps.length > 0
      // 强制调用时自动临时开启对应能力（仅本轮），让默认关闭的联网/论文/知识库也能被强制使用
      const roundSettings = withForcedToolsEnabled(settings, forcedCaps)
      const isGlobal = payload.scope === 'global'
      // 问候默认跳过工具；但用户点了「强制调用」时仍收集并下发工具
      // （用户明确要搜，不要因为「你好」被跳过）
      const tools =
        category === 'greeting' && !forceTools && !forcing
          ? []
          : (await this.collectTools(roundSettings, controller.signal)).filter(
              // 全库对话无「当前书」：不提供 search_book（书内检索）
              (tool) => !(isGlobal && tool.function.name === BUILTIN_TOOL_NAMES.searchBook)
            )
      const agentMode = roundSettings.agent?.mode || 'auto'
      const useAgent =
        (category !== 'greeting' || forceTools || forcing) &&
        tools.length > 0 &&
        (agentMode === 'tools' || agentMode === 'auto' || forceTools || forcing)

      if (useAgent) {
        await this.chatWithAgent({
          requestId,
          payload,
          sender,
          controller,
          settings: roundSettings,
          chatEngine,
          recentMessages,
          tools,
          forceTools: forceTools || forcing,
          forcedCaps,
          bookOutline,
          bookOutlineDegraded
        })
      } else {
        await this.chatWithPrefetch({
          requestId,
          payload,
          sender,
          controller,
          settings: roundSettings,
          chatEngine,
          recentMessages,
          category,
          bookOutline,
          bookOutlineDegraded
        })
      }

    } catch (error) {
      if (controller.signal.aborted || (error instanceof AiServiceError && error.code === 'cancelled')) {
        sender.send('ai:chat:done', {
          requestId,
          cancelled: true,
          ...(bookOutlineDegraded !== undefined ? { bookOutlineDegraded } : {})
        })
        return
      }
      const code = error instanceof AiServiceError ? error.code : 'model_error'
      const message = error instanceof Error ? error.message : String(error)
      // 记录模型错误日志（含 400 服务端原文），供排查首轮间歇失败
      this.dependencies.onModelError?.({
        code,
        message,
        model: chatEngine?.model,
        at: new Date().toISOString()
      })
      sender.send('ai:chat:error', {
        requestId,
        code,
        message
      })
    } finally {
      if (this.controllers.get(requestId) === controller) this.controllers.delete(requestId)
    }
  }

  /** 收集内置 + MCP 工具定义 */
  private async collectTools(
    settings: AiSettings,
    signal: AbortSignal
  ): Promise<OpenAiToolDef[]> {
    const tools: OpenAiToolDef[] = [...listBuiltinToolDefs(settings)]
    if (settings.mcp?.enabled && this.dependencies.mcpHost) {
      try {
        // 短超时：MCP 工具收集不阻塞主流程
        const mcpController = new AbortController()
        const timeoutId = setTimeout(() => mcpController.abort(), 5000)
        // 如果外部 signal 已取消则直接取消
        if (signal.aborted) mcpController.abort()
        else signal.addEventListener('abort', () => mcpController.abort(), { once: true })

        const listed = await this.dependencies.mcpHost.refreshTools(mcpController.signal)
        clearTimeout(timeoutId)
        tools.push(...this.dependencies.mcpHost.toOpenAiTools(listed))
        const errors = this.dependencies.mcpHost.getLastRefreshErrors?.() || []
        if (errors.length > 0) {
          // 失败不阻断内置工具，但写入检索错误回调便于日志可见
          this.dependencies.onRetrievalError?.(
            new Error(`MCP 部分失败: ${errors.join('；')}`)
          )
        }
      } catch (error) {
        // MCP 失败不阻断内置工具
        this.dependencies.onRetrievalError?.(
          error instanceof Error ? error : new Error(String(error))
        )
      }
    }
    return tools
  }

  /** Agent：模型 tool_call → 执行 → 再答 */
  private async chatWithAgent(args: {
    requestId: string
    payload: AiChatPayload
    sender: AiEventSender
    controller: AbortController
    settings: AiSettings
    chatEngine: AiLlmSettings
    recentMessages: AiHistoryMessage[]
    tools: OpenAiToolDef[]
    forceTools?: boolean
    forcedCaps: string[]
    bookOutline?: BookOutlineContext | null
    bookOutlineDegraded?: boolean
  }): Promise<void> {
    const {
      requestId,
      payload,
      sender,
      controller,
      settings,
      chatEngine,
      recentMessages,
      tools,
      forceTools,
      forcedCaps,
      bookOutline,
      bookOutlineDegraded
    } = args

    // 预检索按需：章内问题有全文则跳过书内检索；联网/学术仅 prefetch 模式挡首字
    const prefetched = await this.prefetchEvidence({
      requestId,
      payload,
      sender,
      controller,
      settings,
      category: classifyQuestion(settings, payload)
    })
    if (prefetched.aborted) return
    let sources: AiSourceRef[] = prefetched.sources
    let webSources: AiWebSourceRef[] = prefetched.webSources
    let webSearchUsed = prefetched.externalSearchUsed
    let toolTraces: AiToolTrace[] = prefetched.toolTraces
    let retrievalStatus: AiHistoryMessage['retrievalStatus'] = prefetched.retrievalStatus
    const timeline = new TurnTimeline()
    for (const trace of toolTraces) timeline.startTool({ ...trace, phase: 'done' })
    let answer = ''
    let reasoning = ''
    let seq = 0

    const bookAlreadyRetrieved = prefetched.sources.length > 0
    const baseToolPool = excludePrefetchedBookTool(tools, bookAlreadyRetrieved)
    // 强制时把工具池收窄为被强制的工具 + 书内检索（书内始终可用）
    const forcedToolNames = new Set(
      forcedCaps
        .map((cap) => FORCE_CAP_TO_TOOL[cap])
        .filter((name): name is string => Boolean(name))
    )
    const agentTools = forcedToolNames.size > 0
      ? baseToolPool.filter(
          (t) => forcedToolNames.has(t.function.name) || t.function.name === BUILTIN_TOOL_NAMES.searchBook
        )
      : baseToolPool
    const toolNames = agentTools.map((t) => t.function.name)
    const budgetInfo: { webTrimmed?: boolean; webDropped?: boolean } = {}
    const baseMessages = buildPromptMessages(
      settings,
      payload,
      prefetched.sources,
      prefetched.webResults,
      budgetInfo,
      bookOutline
    )
    if (budgetInfo.webDropped) {
      // 预算守卫把外部结果整层丢了：痕迹如实标记，避免「显示调了但模型没看到」
      toolTraces = toolTraces.map((t) =>
        t.name === 'web_search' || t.name === 'academic_search'
          ? { ...t, summary: '已检索但内容超限未注入' }
          : t
      )
    }
    const toolHint = toolsSystemPrompt(toolNames, {
      bookEvidenceAlreadyInjected: bookAlreadyRetrieved,
      forceToolNames: [...forcedToolNames]
    })
    const working: AiPromptMessage[] = toolHint
      ? [toolHint, ...baseMessages]
      : [...baseMessages]

    const maxRounds = Math.min(8, Math.max(1, settings.agent?.maxToolRounds ?? 4))

    for (let round = 0; round < maxRounds; round++) {
      if (controller.signal.aborted) break

      let roundText = ''
      let pendingToolCalls: StreamToolCall[] | null = null

      // 最后一轮不再给 tools，强制出最终回答
      const isLastRound = round >= maxRounds - 1
      const roundTools = isLastRound ? undefined : agentTools
      // 本轮强制：第一轮 toolChoice 指定被强制的工具（唯一时指定函数，多个时 required）；
      // 后续轮仍 auto。最后一轮不给 tools，逼出最终回答。
      const forceRequired =
        forceTools && round === 0 && roundTools && roundTools.length > 0
      const forcedInPool = [...forcedToolNames].filter((name) =>
        roundTools?.some((t) => t.function.name === name)
      )
      const forceNamedTool = forceRequired && forcedInPool.length === 1

      for await (const raw of this.stream(chatEngine, working, controller.signal, {
        tools: roundTools,
        // 本轮「思考」开关：关闭时下发厂商禁用参数（不支持的组合不下发）
        disableThinking: payload.disableThinking === true,
        toolChoice: forceNamedTool
          ? { type: 'function', function: { name: forcedInPool[0] } }
          : forceRequired
            ? 'required'
            : roundTools && roundTools.length > 0
              ? 'auto'
              : undefined
      })) {
        if (controller.signal.aborted) break
        const part: StreamPart =
          typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? raw : {}
        if (part.toolCalls && part.toolCalls.length > 0) {
          pendingToolCalls = part.toolCalls
          continue
        }
        if (part.reasoning) {
          reasoning += part.reasoning
          timeline.pushReasoning(part.reasoning)
          sender.send('ai:chat:chunk', { requestId, seq, reasoning: part.reasoning })
          seq += 1
        }
        if (part.text) {
          roundText += part.text
          answer += part.text
          timeline.pushText(part.text)
          sender.send('ai:chat:chunk', { requestId, seq, text: part.text })
          seq += 1
        }
      }

      if (controller.signal.aborted) break

      if (!pendingToolCalls || pendingToolCalls.length === 0) {
        break
      }

      const runningTraces = pendingToolCalls.map((tc) =>
        makeToolTrace(tc.name, {
          id: tc.id,
          ok: true,
          durationMs: 0,
          summary: '调用中…',
          arguments: tc.arguments,
          phase: 'running'
        })
      )
      for (const trace of runningTraces) timeline.startTool(trace)
      sender.send('ai:chat:sources', {
        requestId,
        status: 'searching',
        sources,
        webSources,
        webSearchUsed,
        toolTraces: [...toolTraces, ...runningTraces],
        steps: timeline.snapshot()
      })
      const openaiToolCalls: AiToolCall[] = pendingToolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments || '{}' }
      }))
      working.push({
        role: 'assistant',
        content: roundText || '',
        tool_calls: openaiToolCalls
      })

      for (const tc of pendingToolCalls) {
        if (controller.signal.aborted) break
        const started = Date.now()
        let resultContent: string
        let toolOk: boolean
        try {
          if (isBuiltinTool(tc.name)) {
            const result = await executeBuiltinTool(tc.name, tc.arguments || '{}', {
              settings,
              signal: controller.signal,
              bookId: payload.bookId,
              bookTitle: payload.bookTitle,
              currentChapterIndex: payload.currentChapterIndex,
              retrieve: this.dependencies.retrieve,
              retrieveNmem: this.dependencies.retrieveNmem
            })
            resultContent = result.content
            if (result.sources?.length) {
              sources = mergeSources(sources, result.sources)
              retrievalStatus = 'done'
            }
            if (result.webSources?.length) {
              webSources = mergeWebSources(webSources, result.webSources)
              webSearchUsed = true
            }
            if (result.webSearchUsed) webSearchUsed = true
            toolOk = !/"error"\s*:/.test(resultContent)
            this.dependencies.onToolCall?.({
              name: tc.name,
              ok: toolOk,
              durationMs: Date.now() - started,
              at: new Date().toISOString()
            })
          } else if (tc.name.startsWith('mcp_') && this.dependencies.mcpHost) {
            const result = await this.dependencies.mcpHost.callTool(
              tc.name,
              tc.arguments || '{}',
              controller.signal
            )
            resultContent = result.content
            toolOk = !/"error"\s*:/.test(resultContent)
            this.dependencies.onToolCall?.({
              name: tc.name,
              ok: toolOk,
              durationMs: Date.now() - started,
              at: new Date().toISOString()
            })
          } else {
            resultContent = JSON.stringify({ error: `未知工具: ${tc.name}` })
            toolOk = false
            this.dependencies.onToolCall?.({
              name: tc.name,
              ok: false,
              durationMs: Date.now() - started,
              at: new Date().toISOString()
            })
          }
        } catch (error) {
          // 取消不吞成普通错误结果：直接跳出，让外层 catch 发 done cancelled
          if (controller.signal.aborted || (error instanceof AiServiceError && error.code === 'cancelled')) {
            break
          }
          resultContent = JSON.stringify({
            error: error instanceof Error ? error.message : String(error)
          })
          toolOk = false
          this.dependencies.onToolCall?.({
            name: tc.name,
            ok: false,
            durationMs: Date.now() - started,
            at: new Date().toISOString()
          })
        }

        // 工具返回后若已取消：丢弃该结果，不回填 working、不进下一轮 stream
        if (controller.signal.aborted) break

        const doneTrace = makeToolTrace(tc.name, {
          id: tc.id,
          ok: toolOk,
          durationMs: Date.now() - started,
          summary: summarizeToolResult(resultContent),
          arguments: tc.arguments,
          result: resultContent,
          phase: 'done'
        })
        toolTraces = [...toolTraces, doneTrace]
        timeline.finishTool(tc.id, doneTrace)

        working.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: resultContent
        })
      }

      // 推送来源更新
      sender.send('ai:chat:sources', {
        requestId,
        status: retrievalStatus === 'skipped' && sources.length === 0 ? 'searching' : 'done',
        sources,
        webSources,
        webSearchUsed,
        toolTraces,
        steps: timeline.snapshot()
      })
    }

    if (sources.length > 0) retrievalStatus = 'done'
    else if (webSearchUsed || toolTraces.length > 0) retrievalStatus = 'skipped'

    sender.send('ai:chat:sources', {
      requestId,
      status: 'done',
      sources,
      webSources,
      webSearchUsed,
      toolTraces,
      steps: timeline.snapshot()
    })

    const assistantSteps: AiTurnStep[] = timeline.snapshot()
    const assistantMessage: AiHistoryMessage = {
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: answer,
      reasoning: reasoning || undefined,
      sources,
      webSources,
      webSearchUsed,
      toolTraces: toolTraces.length ? toolTraces : undefined,
      steps: assistantSteps.length ? assistantSteps : undefined,
      retrievalStatus
    }
    const completedMessages: AiHistoryMessage[] = [...recentMessages, assistantMessage]

    if (controller.signal.aborted) {
      await this.dependencies.history.save(
        payload.bookId,
        answer.trim() || reasoning.trim() ? completedMessages : recentMessages,
        payload.conversationId
      )
      sender.send('ai:chat:done', {
        requestId,
        cancelled: true,
        ...(bookOutlineDegraded !== undefined ? { bookOutlineDegraded } : {})
      })
      return
    }

    await this.dependencies.history.save(
      payload.bookId,
      completedMessages,
      payload.conversationId
    )
    sender.send('ai:chat:done', {
      requestId,
      cancelled: false,
      ...(bookOutlineDegraded !== undefined ? { bookOutlineDegraded } : {})
    })

    // 异步生成推荐跟进问题（不阻塞；用「辅助任务」引擎，默认跟随对话引擎，失败自动回退主对话引擎）
    if (!controller.signal.aborted) {
      const auxEngine = resolveEngine(settings, 'aux')
      this.trackSuggestionContext(requestId, payload, completedMessages, auxEngine, settings)
      console.log('[AiService] starting generateSuggestions for', requestId)
      void this.generateSuggestions(
        requestId,
        payload,
        completedMessages,
        auxEngine,
        settings,
        sender,
        controller.signal
      )
    }

    // 可选：用辅助引擎把规则标题精修得更凝练（幂等：标题已被手动改过或已精修则跳过）
    if (settings.chat?.titlePolish && !controller.signal.aborted) {
      void this.polishConversationTitle(payload, completedMessages)
    }
  }

  /**
   * 宿主预检索：书内按需，联网/学术仅旧 prefetch 模式。
   * greeting 跳过；已注入本章且非全书问题不挡首字；检索超时 4s 先出字。
   */
  private async prefetchEvidence(args: {
    requestId: string
    payload: AiChatPayload
    sender: AiEventSender
    controller: AbortController
    settings: AiSettings
    category: AiQuestionCategory
  }): Promise<{
    sources: AiSourceRef[]
    webResults: WebSearchResult[]
    webSources: AiWebSourceRef[]
    toolTraces: AiToolTrace[]
    retrievalStatus: AiHistoryMessage['retrievalStatus']
    externalSearchUsed: boolean
    aborted: boolean
  }> {
    const { requestId, payload, sender, controller, settings, category } = args
    const base = {
      sources: [] as AiSourceRef[],
      webResults: [] as WebSearchResult[],
      webSources: [] as AiWebSourceRef[],
      toolTraces: [] as AiToolTrace[],
      retrievalStatus: 'skipped' as AiHistoryMessage['retrievalStatus'],
      externalSearchUsed: false,
      aborted: false
    }
    if (category === 'greeting') return base

    const hasFullText = Boolean(payload.injectFullText && payload.fullText?.trim())
    const agentMode = settings.agent?.mode || 'auto'
    const retrievalEnabled =
      Boolean(settings.retrieval?.enabled) && Boolean(this.dependencies.retrieve)
    const isGlobal = payload.scope === 'global'
    const retrievalOn =
      retrievalEnabled && shouldPrefetchBookRetrieve(category, hasFullText) && !isGlobal
    // 全库对话（无书上下文）：走 nmem 全局 + 本地全库 RRF（retrieveGlobal 接线）
    const globalRetrievalOn =
      isGlobal && retrievalEnabled && Boolean(this.dependencies.retrieveGlobal)
    const allowExternal = shouldPrefetchExternalEvidence(category, agentMode)
    const webOn = allowExternal && Boolean(settings.webSearch?.enabled)
    const academicOn = allowExternal && Boolean(settings.webSearch?.academicEnabled)
    const sciverseOn =
      allowExternal &&
      Boolean(settings.webSearch?.sciverseEnabled && settings.webSearch?.sciverseApiKey?.trim())
    const externalOn = webOn || academicOn || sciverseOn
    if (!retrievalOn && !globalRetrievalOn && !externalOn) {
      sender.send('ai:chat:sources', {
        requestId,
        status: 'skipped',
        sources: [],
        webSources: [],
        webSearchUsed: false,
        toolTraces: []
      })
      return base
    }

    sender.send('ai:chat:sources', {
      requestId,
      status: 'searching',
      sources: [],
      webSources: [],
      webSearchUsed: false,
      toolTraces: []
    })

    const rawQuery = buildRetrievalQuery(payload, category)
    // 外部搜索用优化后的专题关键词；书内检索保留完整语义 query（向量检索需要上下文）
    const extQuery = optimizeSearchQuery(rawQuery)
    const maxResults = Math.min(10, Math.max(1, settings.webSearch?.maxResults ?? 5))
    const preferred = webOn ? resolveWebSearchHttpBackend(settings) : 'none'

    const webPromise = (async (): Promise<{ results: WebSearchResult[]; ms: number }> => {
      const started = Date.now()
      try {
        // 渠道间可互相兜底，但失败原因不能静默——否则日志只剩「结果=0」，
        // 分不清是 Key 失效、额度耗尽还是域名不通（排查全靠猜）
        const channelErrors: string[] = []
        const collectFailure =
          (label: string) =>
          (error: unknown): WebSearchResult[] => {
            channelErrors.push(
              `${label}: ${error instanceof Error ? error.message : String(error)}`
            )
            return []
          }
        const [web, academic, sciverse] = await Promise.all([
          webOn
            ? runSearchChain({
                query: extQuery,
                maxResults,
                signal: controller.signal,
                preferred,
                configs: webSearchConfigs(settings),
                providerOptions: webSearchProviderOptions(settings),
                customChannels: webSearchCustomChannels(settings),
                onDiagnostic: (d) => {
                  // 逐源诊断：谁被用、谁被跳过、失败原因与建议（排查「为什么没用某源」）
                  console.info(
                    `[web] ${d.provider} status=${d.status} ${d.durationMs}ms n=${d.resultCount}` +
                      (d.creditsUsed != null ? ` credits=${d.creditsUsed}` : '') +
                      (d.skipped ? ` skipped=${d.skipped}` : '') +
                      (d.hint ? ` hint=${d.hint}` : '')
                  )
                }
              })
                .then((r) => r.results)
                .catch(collectFailure('web'))
            : Promise.resolve([] as WebSearchResult[]),
          academicOn
            ? semanticScholarSearch(extQuery, {
                maxResults: Math.min(5, maxResults),
                signal: controller.signal,
                apiKey: settings.webSearch?.semanticScholarApiKey
              }).catch(collectFailure('academic'))
            : Promise.resolve([] as WebSearchResult[]),
          sciverseOn
            ? sciverseMetaSearch(extQuery, {
                maxResults: Math.min(5, maxResults),
                signal: controller.signal,
                apiKey: settings.webSearch!.sciverseApiKey!,
                baseUrl: settings.webSearch?.sciverseBaseUrl
              }).catch(collectFailure('sciverse'))
            : Promise.resolve([] as WebSearchResult[])
        ])
        const results = [...sciverse, ...academic, ...web].slice(0, maxResults + 8)
        // 综合层：长正文（content_size:high 单条最多 3000 字，10 条约 3 万字）先由辅助引擎出要点，
        // 主模型拿「要点 + 原文」。短结果没必要多花一次调用；超时/失败按降级走原始片段。
        let synthesis: string | undefined
        if (shouldSynthesize(results)) {
          const outcome = await summarizeWebResults(
            results,
            resolveEngine(settings, 'aux'),
            controller.signal
          )
          synthesis = `${outcome.reason}${outcome.applied ? ` / ${Date.now() - started}ms` : ''}`
        }
        const parts: string[] = []
        if (sciverse.length) parts.push('sciverse')
        if (academic.length) parts.push('semantic-scholar')
        // 实际服务的源进 provider 标签：doubao / tavily…，日志与工具痕迹一眼看出额度去向
        if (web.length) {
          const first = web[0]
          parts.push(first?.providerDetail ? `${first.provider}(${first.providerDetail})` : first?.provider || preferred)
        }
        const provider =
          parts.length > 0
            ? parts.join('+')
            : preferred === 'none'
              ? 'none'
              : preferred === 'auto'
                ? 'auto'
                : preferred
        this.dependencies.onWebSearch?.({
          query: extQuery,
          provider,
          resultCount: results.length,
          durationMs: Date.now() - started,
          at: new Date().toISOString(),
          error: channelErrors.length > 0 ? channelErrors.join('；') : undefined,
          synthesis
        })
        return { results, ms: Date.now() - started }
      } catch (error) {
        this.dependencies.onWebSearch?.({
          query: extQuery,
          provider: 'error',
          resultCount: 0,
          durationMs: Date.now() - started,
          at: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error)
        })
        return { results: [] as WebSearchResult[], ms: Date.now() - started }
      }
    })()

    let sources: AiSourceRef[] = []
    let retrievalStatus: AiHistoryMessage['retrievalStatus'] = 'skipped'
    const toolTraces: AiToolTrace[] = []
    const bookStarted = Date.now()
    // 「仅书」白名单透明化：全库检索排除的非书源条数（经由 onExcluded 从 retrieveGlobal 传回）
    let excludedNonBook = 0
    /** 融合检索两源原始命中数（trace 透明化：nmem / 本地向量）；回调闭包写入，用 holder 避免 TS 收窄 */
    const fusionHolder: { stats?: { nmem: number; local: number } } = {}

    if (retrievalOn || globalRetrievalOn) {
      try {
        const retrieveWork = retrievalOn
          ? this.dependencies.retrieve!(
              rawQuery,
              settings.retrieval.topK,
              controller.signal,
              {
                bookId: payload.bookId,
                chapterIndex: payload.currentChapterIndex,
                category,
                onFusionStats: (nmemHits, localHits) => {
                  fusionHolder.stats = { nmem: nmemHits, local: localHits }
                }
              },
              (message) => this.dependencies.onRetrievalError?.(message)
            )
: this.dependencies.retrieveGlobal!(
            rawQuery,
            settings.retrieval.topK,
            controller.signal,
            {
              onError: (message) => this.dependencies.onRetrievalError?.(message),
              bookIds: payload.bookIds,
              onExcluded: (info) => {
                excludedNonBook = info.count
              }
            }
          )
        const memories = await retrieveWithBudget(retrieveWork, PREFETCH_RETRIEVE_BUDGET_MS)
        if (memories) {
          // 全库模式不传 bookId（不过滤来源书）、category 用 book_wide（不做章级过滤）：
          // 跨书命中的引用以「书名」为来源标签展示
          sources = retrievalOn
            ? buildSourceRefs(memories, {
                bookId: payload.bookId,
                currentChapterIndex: Math.max(0, payload.currentChapterIndex ?? 0),
                category
              })
            : buildSourceRefs(memories, {
                currentChapterIndex: 0,
                category: 'book_wide'
              })
          retrievalStatus = 'done'
        } else {
          retrievalStatus = 'skipped'
        }
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof NmemBridgeError && error.code === 'cancelled')
        ) {
          sender.send('ai:chat:sources', {
            requestId,
            status: 'skipped',
            sources: [],
            webSources: [],
            webSearchUsed: false,
            toolTraces: []
          })
          sender.send('ai:chat:done', { requestId, cancelled: true })
          return { ...base, aborted: true }
        }
        this.dependencies.onRetrievalError?.(error)
        const offline =
          error instanceof NmemBridgeError &&
          (error.code === 'nmem_offline' || error.code === 'timeout')
        retrievalStatus = offline ? 'offline' : 'error'
      }
    }

    const bookQueryArgs = JSON.stringify({ query: rawQuery, via: 'prefetch' })
    // 书内痕迹（真实耗时）；融合命中拆 nmem / 本地两源计数（透明化）
    if (retrievalOn) {
      const fs = fusionHolder.stats
      const fusionNote = fs ? ` · nmem ${fs.nmem} / 本地 ${fs.local}` : ''
      if (sources.length > 0) {
        toolTraces.push(
          makeToolTrace('search_book', {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: `命中 ${sources.length} 条${fusionNote}`,
            arguments: bookQueryArgs,
            result: sources.map((s, i) => `[${i + 1}] ${s.chapterTitle}\n${s.content}`).join('\n\n')
          })
        )
      } else if (retrievalStatus === 'offline' || retrievalStatus === 'error') {
        toolTraces.push(
          makeToolTrace('search_book', {
            ok: false,
            durationMs: Date.now() - bookStarted,
            summary: retrievalStatus === 'offline' ? '知识库离线' : '检索失败',
            arguments: bookQueryArgs
          })
        )
      } else if (retrievalStatus === 'skipped') {
        toolTraces.push(
          makeToolTrace('search_book', {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: '超时跳过，先作答',
            arguments: bookQueryArgs
          })
        )
      } else {
        toolTraces.push(
          makeToolTrace('search_book', {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: '未命中片段',
            arguments: bookQueryArgs
          })
        )
      }
    }

    // 全库痕迹（无书语境；「预检」前缀如实标注 prefetch 预检索，区别于模型主动调用的工具）
    if (globalRetrievalOn) {
      const traceName = '预检·全库检索'
      if (sources.length > 0) {
        const bookCount = new Set(sources.map((s) => s.bookId)).size
        toolTraces.push(
          makeToolTrace(traceName, {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: `命中 ${sources.length} 条 · ${bookCount} 本书${
              excludedNonBook > 0 ? ` · 排除非书 ${excludedNonBook} 条` : ''
            }`,
            arguments: bookQueryArgs,
            result: sources.map((s, i) => `[${i + 1}] ${s.chapterTitle}\n${s.content}`).join('\n\n')
          })
        )
      } else if (retrievalStatus === 'offline' || retrievalStatus === 'error') {
        toolTraces.push(
          makeToolTrace(traceName, {
            ok: false,
            durationMs: Date.now() - bookStarted,
            summary: retrievalStatus === 'offline' ? '知识库离线' : '检索失败',
            arguments: bookQueryArgs
          })
        )
      } else if (retrievalStatus === 'skipped') {
        // 全库扫描超预算（PREFETCH_RETRIEVE_BUDGET_MS）先出字
        toolTraces.push(
          makeToolTrace(traceName, {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: '超时跳过，先作答',
            arguments: bookQueryArgs
          })
        )
      } else {
        toolTraces.push(
          makeToolTrace(traceName, {
            ok: true,
            durationMs: Date.now() - bookStarted,
            summary: '未命中片段',
            arguments: bookQueryArgs
          })
        )
      }
    }

    const { results: webResults, ms: extMs } = await webPromise

    // 预检索期间被取消：不再发 sources，直接返回 aborted，让 chatWithAgent 立即 return
    if (controller.signal.aborted) {
      return {
        sources,
        webResults,
        webSources: toWebSourceRefs(webResults),
        toolTraces,
        retrievalStatus,
        externalSearchUsed: Boolean(webOn || academicOn || sciverseOn),
        aborted: true
      }
    }
    const webSources = toWebSourceRefs(webResults)
    const nWeb = webSources.filter((s) => !isAcademicWebSource(s)).length
    const nAcademic = webSources.length - nWeb
    const extArgs = JSON.stringify({ query: extQuery, via: 'prefetch' })
    if (webOn) {
      toolTraces.push(
        makeToolTrace('web_search', {
          ok: true,
          durationMs: extMs,
          summary: nWeb > 0 ? `命中 ${nWeb} 条` : '未命中',
          arguments: extArgs,
          result: webSources
            .filter((s) => !isAcademicWebSource(s))
            .map((s) => `${s.title}\n${s.snippet || ''}\n${s.url || ''}`)
            .join('\n\n')
        })
      )
    }
    if (academicOn || sciverseOn) {
      toolTraces.push(
        makeToolTrace('academic_search', {
          ok: true,
          durationMs: extMs,
          summary: nAcademic > 0 ? `命中 ${nAcademic} 条` : '未命中',
          arguments: extArgs,
          result: webSources
            .filter(isAcademicWebSource)
            .map((s) => `${s.title}\n${s.snippet || ''}\n${s.url || ''}`)
            .join('\n\n')
        })
      )
    }

    const externalSearchUsed = Boolean(webOn || academicOn || sciverseOn)

    sender.send('ai:chat:sources', {
      requestId,
      status:
        retrievalStatus === 'error' || retrievalStatus === 'offline'
          ? retrievalStatus
          : 'done',
      sources,
      webSources,
      webSearchUsed: externalSearchUsed,
      toolTraces
    })

    return {
      sources,
      webResults,
      webSources,
      toolTraces,
      retrievalStatus,
      externalSearchUsed,
      aborted: false
    }
  }

  /** 旧路径：宿主预检索后注入 prompt */
  private async chatWithPrefetch(args: {
    requestId: string
    payload: AiChatPayload
    sender: AiEventSender
    controller: AbortController
    settings: AiSettings
    chatEngine: AiLlmSettings
    recentMessages: AiHistoryMessage[]
    category: AiQuestionCategory
    bookOutline?: BookOutlineContext | null
    bookOutlineDegraded?: boolean
  }): Promise<void> {
    const {
      requestId,
      payload,
      sender,
      controller,
      settings,
      chatEngine,
      recentMessages,
      category,
      bookOutline,
      bookOutlineDegraded
    } = args

    const prefetched = await this.prefetchEvidence({
      requestId,
      payload,
      sender,
      controller,
      settings,
      category
    })
    if (prefetched.aborted) return

    const { sources, webResults, webSources, toolTraces } = prefetched
    const retrievalStatus = prefetched.retrievalStatus
    const webSearchUsed = prefetched.externalSearchUsed
    const timeline = new TurnTimeline()
    for (const trace of toolTraces) timeline.startTool({ ...trace, phase: 'done' })
    let answer = ''
    let reasoning = ''
    let seq = 0

    const requestMessages = buildPromptMessages(
      settings,
      payload,
      sources,
      webResults,
      undefined,
      bookOutline
    )

    for await (const raw of this.stream(chatEngine, requestMessages, controller.signal, {
      disableThinking: payload.disableThinking === true
    })) {
      if (controller.signal.aborted) break
      const part: StreamPart =
        typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? raw : {}
      if (part.reasoning) {
        reasoning += part.reasoning
        timeline.pushReasoning(part.reasoning)
        sender.send('ai:chat:chunk', { requestId, seq, reasoning: part.reasoning })
        seq += 1
      }
      if (part.text) {
        answer += part.text
        timeline.pushText(part.text)
        sender.send('ai:chat:chunk', { requestId, seq, text: part.text })
        seq += 1
      }
    }

    const assistantSteps = timeline.snapshot()
    const assistantMessage: AiHistoryMessage = {
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: answer,
      reasoning: reasoning || undefined,
      sources,
      webSources,
      webSearchUsed,
      toolTraces: toolTraces.length ? toolTraces : undefined,
      steps: assistantSteps.length ? assistantSteps : undefined,
      retrievalStatus
    }
    const completedMessages: AiHistoryMessage[] = [...recentMessages, assistantMessage]

    if (controller.signal.aborted) {
      await this.dependencies.history.save(
        payload.bookId,
        answer.trim() || reasoning.trim() ? completedMessages : recentMessages,
        payload.conversationId
      )
      sender.send('ai:chat:done', {
        requestId,
        cancelled: true,
        ...(bookOutlineDegraded !== undefined ? { bookOutlineDegraded } : {})
      })
      return
    }

    await this.dependencies.history.save(
      payload.bookId,
      completedMessages,
      payload.conversationId
    )
    sender.send('ai:chat:done', {
      requestId,
      cancelled: false,
      ...(bookOutlineDegraded !== undefined ? { bookOutlineDegraded } : {})
    })

    // 异步生成推荐跟进问题（不阻塞；用「辅助任务」引擎，默认跟随对话引擎，失败自动回退主对话引擎）
    if (!controller.signal.aborted) {
      const auxEngine = resolveEngine(settings, 'aux')
      this.trackSuggestionContext(requestId, payload, completedMessages, auxEngine, settings)
      console.log('[AiService] starting generateSuggestions for', requestId)
      void this.generateSuggestions(
        requestId,
        payload,
        completedMessages,
        auxEngine,
        settings,
        sender,
        controller.signal
      )
    }

    // 可选：用辅助引擎把规则标题精修得更凝练（幂等：标题已被手动改过或已精修则跳过）
    if (settings.chat?.titlePolish && !controller.signal.aborted) {
      void this.polishConversationTitle(payload, completedMessages)
    }
  }

  /** 换一批用的生成上下文（requestId → 上次对话上下文），上限防泄漏 */
  private readonly suggestionContexts = new Map<
    string,
    {
      payload: SuggestionContextPayload
      messages: AiHistoryMessage[]
      engine: ReturnType<typeof resolveEngine>
      settings: AiSettings
    }
  >()
  private readonly SUGGESTION_CONTEXT_LIMIT = 50

  private trackSuggestionContext(
    requestId: string,
    payload: SuggestionContextPayload,
    messages: AiHistoryMessage[],
    engine: ReturnType<typeof resolveEngine>,
    settings: AiSettings
  ): void {
    this.suggestionContexts.set(requestId, { payload, messages, engine, settings })
    if (this.suggestionContexts.size > this.SUGGESTION_CONTEXT_LIMIT) {
      const oldest = this.suggestionContexts.keys().next().value
      if (oldest !== undefined) this.suggestionContexts.delete(oldest)
    }
  }

  /** 重新生成某条消息的推荐追问（结果仍走 ai:chat:suggestions 事件回传）。
   *  优先用进程内快照；丢失（如重启后换一批）时用渲染层传来的消息快照重建。 */
  regenerateSuggestions(
    requestId: string,
    bookId: string,
    bookTitle: string,
    conversationId: string,
    messages: AiHistoryMessage[],
    sender: AiEventSender
  ): boolean {
    const context = this.suggestionContexts.get(requestId)
    if (context) {
      console.log('[AiService] regenerating suggestions for', requestId, '(live context)')
      void this.generateSuggestions(
        requestId,
        context.payload,
        context.messages,
        context.engine,
        context.settings,
        sender,
        new AbortController().signal
      )
      return true
    }
    if (messages.length === 0) return false
    const settings = this.dependencies.getSettings()
    console.log('[AiService] regenerating suggestions for', requestId, '(rebuilt from snapshot)')
    void this.generateSuggestions(
      requestId,
      { bookId, bookTitle, conversationId, currentChapterIndex: undefined },
      messages,
      resolveEngine(settings, 'aux'),
      settings,
      sender,
      new AbortController().signal
    )
    return true
  }

  /**
   * 对话标题精修（可选开关）：新对话标题仍由规则即时生成；这里用辅助引擎
   * 把首问加工成更凝练的标题。仅当标题仍是规则生成值（未被手动改名/未被精修过）才执行，
   * 失败静默保留规则标题。
   */
  private async polishConversationTitle(
    payload: AiChatPayload,
    messages: AiHistoryMessage[]
  ): Promise<void> {
    try {
      const firstUser = messages.find((m) => m.role === 'user' && m.content.trim())
      if (!firstUser) return
      const ruleTitle = polishTitleText(firstUser.content)
      if (!ruleTitle || ruleTitle === '新对话') return

      const { conversations, activeId } = this.dependencies.history.listConversations(payload.bookId)
      const conv =
        conversations.find((c) => c.id === payload.conversationId) ||
        conversations.find((c) => c.id === activeId)
      if (!conv || conv.title !== ruleTitle) return

      const auxEngine = resolveEngine(this.dependencies.getSettings(), 'aux')
      const result = await collectStreamText(
        auxEngine,
        [
          {
            role: 'system',
            content: '你是一个对话标题生成器。基于用户的第一句提问，生成一个 4-12 字的对话标题。'
          },
          {
            role: 'user',
            content: `第一句提问：${firstUser.content.trim().slice(0, 120)}\n只输出标题本身，不要引号、编号、标点或解释。`
          }
        ],
        new AbortController().signal,
        { maxTokens: 40 }
      )

      const polished = parseSuggestionList(result)[0]?.slice(0, 24) || result.trim().slice(0, 24)
      if (!polished || polished === ruleTitle || polished.length < 2) return
      this.dependencies.history.renameConversation(payload.bookId, conv.id, polished)
    } catch (error) {
      // 精修失败不影响主对话，保留规则标题
      console.log('[AiService] title polish skipped:', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 对话完成后异步生成推荐跟进问题。
   * 引擎 fallback 链：aux 引擎失败 → 主对话引擎 → 都失败才发通用兜底问题。
   * 不阻塞主对话流；失败原因随事件回传（UI 小字提示），完整原因写 logs。
   */
  private async generateSuggestions(
    requestId: string,
    payload: SuggestionContextPayload,
    completedMessages: AiHistoryMessage[],
    auxEngine: ReturnType<typeof resolveEngine>,
    settings: AiSettings,
    sender: AiEventSender,
    signal: AbortSignal
  ): Promise<void> {
    try {
      // 构建最近对话摘要（最多 4 条消息、每条 300 字，控制 token 成本）
      const dialogue = completedMessages.slice(-4).map(m => {
        const role = m.role === 'user' ? '用户' : '助手'
        const text = m.content || ''
        return `${role}: ${text.slice(0, 300)}`
      }).join('\n')

      // 全库对话无「当前阅读」的书（bookTitle 是桶标签），措辞回到话题本身
      const isGlobal = payload.scope === 'global'
      const bookContext =
        !isGlobal && payload.bookTitle ? `当前阅读：《${payload.bookTitle}》` : ''
      const chapterContext = payload.currentChapterIndex !== undefined
        ? `第 ${payload.currentChapterIndex + 1} 章`
        : ''

      const systemPrompt = [
        '你是一个阅读助手，刚刚完成了一轮问答。',
        bookContext,
        chapterContext,
        '现在请基于这段对话，生成 3 个用户可能继续追问的问题。',
        '要求：',
        '1. 每个问题 8-20 个字，具体自然，能接住刚才的话题（深入追问、换角度、补细节都可以）。',
        '2. 不要重复用户已经问过的问题。',
        '3. 不要泛泛而谈（禁止“还有什么吗”“能再讲讲吗”这类空话）。',
        '4. 不要任何开头语、结束语、解释、编号、符号或引号。',
        isGlobal
          ? '5. 即使对话信息很少，也要围绕这个话题硬编 3 个问题，绝对不能输出空内容。'
          : '5. 即使对话信息很少，也要围绕这本书硬编 3 个问题，绝对不能输出空内容。',
        '好坏示例（只参考风格，不要照抄）：',
        '  好：卫分证和卫气营血辨证是什么关系？',
        '  坏：还有什么要问的吗？',
        '  好：银翘散在什么情况下需要加减？',
        '  坏：能再讲一下吗？',
        '输出格式：一共 3 行，每行一个以问号结尾的问题，除此之外什么都不要写。'
      ].filter(Boolean).join('\n')

      const userPrompt = `对话上下文：\n${dialogue}`

      const suggestionMessages: AiPromptMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]

      // fallback 链：默认跟随对话引擎时 aux 与 chat 是同一个引擎，自然跳过重试
      const chatEngine = resolveEngine(settings, 'chat')
      const engines = [auxEngine]
      const sameAsAux =
        chatEngine === auxEngine ||
        (chatEngine?.baseUrl === auxEngine?.baseUrl && chatEngine?.model === auxEngine?.model)
      if (chatEngine && !sameAsAux) engines.push(chatEngine)

      let result = ''
      let usedEngine: ReturnType<typeof resolveEngine> | undefined
      let chainError: unknown
      for (const engine of engines) {
        if (signal.aborted) return
        try {
          result = await collectStreamText(engine, suggestionMessages, signal, { maxTokens: 200 })
          usedEngine = engine
          break
        } catch (error) {
          chainError = error
          console.warn(
            `[AiService] suggestions engine failed (${engine?.model || 'unknown'}):`,
            error instanceof Error ? error.message : String(error)
          )
        }
      }
      if (signal.aborted) return
      if (!usedEngine) throw chainError

      const parsed = parseSuggestionList(result)
      if (parsed.length === 0) {
        // 模型输出没能解析出有效问题：记下原始输出便于排查，再用兜底问题顶上
        console.log('[AiService] suggestion raw response:', JSON.stringify(result.slice(0, 300)))
      }
      const suggestions = withSuggestionFallbacks(
        parsed,
        payload.scope === 'global' ? undefined : payload.bookTitle
      )
      const usedFallback = suggestions.some((s) => !parsed.includes(s))

      await this.persistSuggestions(payload, completedMessages, suggestions)
      sender.send('ai:chat:suggestions', {
        requestId,
        suggestions,
        usedFallback,
        engineName: usedEngine?.model || undefined
      })
      this.dependencies.onSuggestions?.({
        requestId,
        count: suggestions.length,
        engineName: usedEngine?.model,
        rawPreview: parsed.length === 0 ? result.trim().slice(0, 300) || undefined : undefined
      })
    } catch (err) {
      // 推荐问题生成失败不影响主对话；兜底问题照发，保证 UI 永远有内容可点
      if (!signal.aborted) {
        const fallback = fallbackSuggestions(
          payload.scope === 'global' ? undefined : payload.bookTitle
        )
        await this.persistSuggestions(payload, completedMessages, fallback)
        const errorMsg = err instanceof Error ? err.message : String(err)
        sender.send('ai:chat:suggestions', {
          requestId,
          suggestions: fallback,
          usedFallback: true,
          engineName: undefined,
          error: errorMsg
        })
        console.warn('[AiService] generateSuggestions failed:', errorMsg)
        this.dependencies.onSuggestions?.({
          requestId,
          count: 0,
          engineName: undefined,
          error: errorMsg
        })
      }
    }
  }

  /**
   * 把生成的建议写回会话文件。生成发生在主流程保存（completedMessages 落盘）之后，
   * 不补写则刷新/重开会话后 chips 消失。按消息 id 定点替换当前会话中对应消息的
   * suggestions——避免换一批时用旧上下文整段覆盖（丢后到的轮次），也天然幂等。
   */
  private async persistSuggestions(
    payload: SuggestionContextPayload,
    completedMessages: AiHistoryMessage[],
    suggestions: string[]
  ): Promise<void> {
    try {
      if (!payload.conversationId) return
      const last = completedMessages.at(-1)
      if (!last || last.role !== 'assistant') return
      const current = this.dependencies.history.loadConversation(payload.bookId, payload.conversationId)
      const idx = current.findIndex((m) => m.id === last.id)
      if (idx === -1) return
      const next = [...current]
      next[idx] = { ...next[idx], suggestions }
      await this.dependencies.history.save(payload.bookId, next, payload.conversationId)
    } catch (err) {
      console.warn('[AiService] persistSuggestions failed:', err instanceof Error ? err.message : String(err))
    }
  }
}

