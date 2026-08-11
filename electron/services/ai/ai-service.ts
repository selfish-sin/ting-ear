import type {
  AiChatPayload,
  AiHistoryMessage,
  AiHistoryRepository,
  AiLlmSettings,
  AiPromptMessage,
  AiQuestionCategory,
  AiSourceRef,
  AiSettings,
  AiToolCall,
  AiToolTrace,
  AiWebSourceRef
} from '../../../src/global'
import {
  AiServiceError,
  streamChat,
  type StreamChatOptions,
  type StreamPart,
  type StreamToolCall
} from './llm-caller'
import { resolveEngine } from './ai-config'
import { NmemBridgeError, type NmemMemory } from './nmem-bridge'
import { webSearch, type WebSearchResult } from './web-search-service'
import { semanticScholarSearch } from './semantic-scholar-service'
import { sciverseMetaSearch } from './sciverse-service'
import { resolveWebSearchHttpBackend } from '../../../src/webSearch'
import {
  executeBuiltinTool,
  isBuiltinTool,
  listBuiltinToolDefs,
  toolsSystemPrompt,
  type OpenAiToolDef
} from './tool-registry'
import { findZhipuConfig, findOllamaConfig } from './search-config'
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
    options: { bookId?: string; chapterIndex?: number; category?: AiQuestionCategory },
    /** nmem 检索失败但对话继续（本地向量兜底）时通知上层记录降级原因 */
    onRetrievalError?: (message: string) => void
  ) => Promise<NmemMemory[]>
  onRetrievalError?: (error: unknown) => void
  /** 联网/学术搜索调用日志 */
  onWebSearch?: (info: {
    query: string
    provider: string
    resultCount: number
    durationMs: number
    at: string
  }) => void
  /** 可选 MCP 宿主；不传则仅用内置工具 */
  mcpHost?: McpHost
  onToolCall?: (info: {
    name: string
    ok: boolean
    durationMs: number
    at: string
  }) => void
}

function matchesPatterns(patterns: string[], text: string): boolean {
  return patterns.some((pattern) => {
    try {
      return new RegExp(pattern, 'i').test(text.trim())
    } catch {
      return false
    }
  })
}

function normalizedQuotes(payload: AiChatPayload): string[] {
  return [...new Set((payload.quotes || []).map((quote) => quote.trim()).filter(Boolean))].slice(0, 5)
}

export function classifyQuestion(
  settings: AiSettings,
  payload: AiChatPayload
): AiQuestionCategory {
  if (normalizedQuotes(payload).length > 0) return 'selection'
  const lastUserText = [...payload.messages]
    .reverse()
    .find((message) => message.role === 'user')?.content || ''
  if (matchesPatterns(settings.chat.greetingPatterns, lastUserText)) return 'greeting'
  if (matchesPatterns(settings.chat.bookWidePatterns, lastUserText)) return 'book_wide'
  if (matchesPatterns(settings.chat.chapterPatterns, lastUserText)) return 'chapter'
  if (payload.autoContext?.trim()) return 'current_sentence'
  return 'general'
}

import {
  buildSourceRefs,
  parseSourceMetadata,
  toWebSourceRefs,
  type SourceMetadata
} from './source-utils'

export {
  buildSourceRefs,
  parseSourceMetadata,
  toWebSourceRefs,
  type SourceMetadata
}

function sourcePrompt(
  sources: AiSourceRef[],
  maxContextChars: number,
  evidencePrompt: string
): AiPromptMessage[] {
  if (sources.length === 0) return []
  let remaining = Math.max(0, maxContextChars)
  const sections: string[] = []
  for (const source of sources) {
    if (remaining === 0) break
    const content = source.content.trim().slice(0, remaining)
    if (!content) continue
    remaining -= content.length
    sections.push(`来源 [${source.index}]（${source.chapterTitle}）：\n${content}`)
  }
  if (sections.length === 0) return []
  return [
    ...(evidencePrompt.trim()
      ? [{ role: 'system' as const, content: evidencePrompt }]
      : []),
    {
      role: 'user',
      content: `<book-evidence>\n${sections.join('\n\n')}\n</book-evidence>`
    }
  ]
}

function webResultsPrompt(results: WebSearchResult[]): AiPromptMessage[] {
  if (results.length === 0) return []
  const sections = results.map(
    (r, i) =>
      `[W${i + 1}] ${r.title}（${r.sourceType || '网页'}）\n${r.snippet}\n链接: ${r.url || '无'}`
  )
  return [
    {
      role: 'user',
      content: `<web-results>\n${sections.join('\n\n')}\n</web-results>`
    }
  ]
}

function readingContextPrompt(content: string, contextPrompt: string): AiPromptMessage[] {
  if (!content.trim()) return []
  return [
    ...(contextPrompt.trim()
      ? [{ role: 'system' as const, content: contextPrompt }]
      : []),
    {
      role: 'user',
      content: '<reader-context>\n' + content.trim() + '\n</reader-context>'
    }
  ]
}

function selectionPrompt(payload: AiChatPayload, policyPrompt: string): AiPromptMessage[] {
  const quotes = normalizedQuotes(payload)
  if (quotes.length === 0) return []
  return [
    ...(policyPrompt.trim()
      ? [{ role: 'system' as const, content: policyPrompt }]
      : []),
    {
      role: 'user',
      content: `<selected-quotes>\n${quotes
        .map((quote, index) => `引用 ${index + 1}：\n${quote}`)
        .join('\n\n')}\n</selected-quotes>`
    }
  ]
}

export function buildRetrievalQuery(payload: AiChatPayload): string {
  const lastUserText = [...payload.messages]
    .reverse()
    .find((message) => message.role === 'user')?.content || ''
  const parts: string[] = []
  // 书名有助于全书级问题命中正确源
  if (payload.bookTitle?.trim()) parts.push(payload.bookTitle.trim())
  if (lastUserText.trim()) parts.push(lastUserText.trim())
  const quotes = normalizedQuotes(payload)
  if (quotes.length > 0) parts.push(quotes.join(' '))
  if (payload.autoContext?.trim()) {
    // 从 autoContext 中提取当前句和章节标题
    const lines = payload.autoContext.split('\n')
    for (const line of lines) {
      const trimmed = line.trim()
      if (
        trimmed.startsWith('当前句：') ||
        trimmed.startsWith('章节：') ||
        trimmed.startsWith('书籍：')
      ) {
        parts.push(trimmed.replace(/^(当前句：|章节：|书籍：)/, ''))
      }
    }
  }
  // 去重并限制总长，避免检索 query 过长
  const unique = [...new Set(parts.map((p) => p.trim()).filter(Boolean))]
  return unique.join(' ').slice(0, 800)
}

/**
 * 搜索词优化（专题聚焦）：去口语壳、疑问前缀与尾部语气词，让搜索引擎聚焦主题词。
 * 用于 web / academic 渠道；书内检索保留完整语义 query（向量检索需要上下文）。
 */
export function optimizeSearchQuery(raw: string, maxLen = 200): string {
  let q = (raw || '').trim()
  q = q.replace(
    /^(请|麻烦|帮我|帮我一下|请问|我想知道|我想问|你知道|不知道|能不能|能否|可以不可以)\s*(帮|给我)?\s*/g,
    ''
  )
  q = q.replace(/^(什么是|啥是|为什么|为何|怎么|如何|怎么样|解释一下|介绍一下|说说|讲讲)\s*/g, '')
  q = q.replace(/[？?！!。，,\.\s]+$/g, '').trim()
  q = q.replace(/\s+/g, ' ')
  return q.slice(0, maxLen) || (raw || '').trim().slice(0, maxLen)
}

function fullTextPrompt(content: string, policyPrompt: string): AiPromptMessage[] {
  if (!content.trim()) return []
  return [
    ...(policyPrompt.trim()
      ? [{ role: 'system' as const, content: policyPrompt }]
      : []),
    {
      role: 'user',
      content: `<chapter-full-text>\n${content.trim()}\n</chapter-full-text>`
    }
  ]
}

/**
 * prompt 总字符预算守卫。各层各自有上限，但全文注入 + 证据 + web + 历史可同时存在，
 * 叠加可能超出模型上下文窗口被静默截断。超预算时按优先级丢弃最胖且最可替代的层：
 * 1) chapter-full-text → 2) web-results → 3) reader-context。
 * systemPrompt / 证据 / 选中引用 / 历史始终保留。
 */
const MAX_PROMPT_CHARS = 60000
const FULL_TEXT_TAG = '<chapter-full-text>'
const WEB_RESULTS_TAG = '<web-results>'
const READER_CONTEXT_TAG = '<reader-context>'

function totalChars(messages: AiPromptMessage[]): number {
  return messages.reduce((sum, m) => sum + m.content.length, 0)
}

function dropLayer(messages: AiPromptMessage[], tag: string): AiPromptMessage[] {
  return messages.filter((m) => !m.content.includes(tag))
}

/** 按预算缩放 web 结果：逐条保留，保证至少塞进一条；完全放不下返回 null（由调用方决定整层丢弃） */
function scaleWebResults(
  messages: AiPromptMessage[],
  webResults: WebSearchResult[],
  budget: number
): AiPromptMessage[] | null {
  if (webResults.length === 0) return null
  const rest = messages.filter((m) => !m.content.includes(WEB_RESULTS_TAG))
  const room = budget - totalChars(rest)
  if (room <= 0) return null
  const kept: WebSearchResult[] = []
  for (const r of webResults) {
    const probe = webResultsPrompt([...kept, r])
    if (totalChars(probe) <= room) {
      kept.push(r)
      continue
    }
    if (kept.length === 0) {
      // 单条也放不下：截断 snippet 强塞一条
      kept.push({ ...r, snippet: (r.snippet || '').slice(0, Math.max(60, room - 300)) })
    }
    break
  }
  if (kept.length === 0) return null
  return [...rest, ...webResultsPrompt(kept)]
}

export function buildPromptMessages(
  settings: AiSettings,
  payload: AiChatPayload,
  sources: AiSourceRef[] = [],
  webResults: WebSearchResult[] = [],
  /** out 参数：报告预算守卫是否裁剪 / 丢弃了 web 层，供调用方标记工具痕迹 */
  budgetInfo?: { webTrimmed?: boolean; webDropped?: boolean }
): AiPromptMessage[] {
  const recentMessages = payload.messages
    .slice(-settings.chat.maxHistoryMessages)
    .map(({ role, content }) => ({ role, content }))
  const category = classifyQuestion(settings, payload)
  const includeContext = Boolean(payload.autoContext?.trim()) && category !== 'greeting'
  // 本章注入：与检索并存（当前章字数在上限内时每轮可注入，保证追问有正文）
  const includeFullText =
    Boolean(payload.injectFullText) &&
    Boolean(payload.fullText?.trim()) &&
    category !== 'greeting'
  const webSearchPrompt =
    settings.webSearch?.prompt?.trim() ||
    '你已启用联网搜索。回答时请区分书籍内容与网络搜索结果，网络信息需注明来源。优先以书籍内容为准，网络搜索仅作补充。'

  const messages: AiPromptMessage[] = [
    ...(settings.chat.systemPrompt
      ? [{ role: 'system' as const, content: settings.chat.systemPrompt }]
      : []),
    ...(settings.webSearch?.enabled || settings.webSearch?.academicEnabled
      ? [{ role: 'system' as const, content: webSearchPrompt }]
      : []),
    ...(includeContext
      ? readingContextPrompt(payload.autoContext || '', settings.chat.readerContextPrompt)
      : []),
    ...(includeFullText
      ? fullTextPrompt(payload.fullText || '', settings.chat.fullTextInjectPrompt || '')
      : []),
    // 始终附带检索证据（启用检索且有结果时），即使已注入全文
    ...sourcePrompt(sources, settings.retrieval.maxContextChars, settings.chat.evidencePrompt),
    ...webResultsPrompt(webResults),
    ...selectionPrompt(payload, settings.chat.selectionPrompt),
    ...recentMessages
  ]

  // 总预算守卫：超限时按优先级丢弃（全文 → web（先截断保底）→ 读者上下文）
  let guarded = messages
  const dropLabels: string[] = []
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    const next = dropLayer(guarded, FULL_TEXT_TAG)
    if (next.length !== guarded.length) {
      dropLabels.push(FULL_TEXT_TAG)
      guarded = next
    }
  }
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    // web 层优先按预算截断保留部分条目，而非整层丢弃（避免"调了但模型没看到"）
    const scaled = scaleWebResults(guarded, webResults, MAX_PROMPT_CHARS)
    if (scaled) {
      guarded = scaled
      if (budgetInfo) budgetInfo.webTrimmed = true
    }
    if (totalChars(guarded) > MAX_PROMPT_CHARS) {
      const next = dropLayer(guarded, WEB_RESULTS_TAG)
      if (next.length !== guarded.length) {
        dropLabels.push(WEB_RESULTS_TAG)
        if (budgetInfo) budgetInfo.webDropped = true
        guarded = next
      }
    }
  }
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    const next = dropLayer(guarded, READER_CONTEXT_TAG)
    if (next.length !== guarded.length) {
      dropLabels.push(READER_CONTEXT_TAG)
      guarded = next
    }
  }
  if (dropLabels.length > 0) {
    // 记录被丢层名，不静默丢弃
    console.warn(`[prompt-budget] 丢弃层: ${dropLabels.join(', ')}（总字符 ${totalChars(messages)} > ${MAX_PROMPT_CHARS}）`)
  }
  return guarded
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

    try {
      const chatEngine = resolveEngine(settings, 'chat')
      if (!chatEngine.baseUrl?.trim() || !chatEngine.model?.trim()) {
        sender.send('ai:chat:error', {
          requestId,
          code: 'model_error',
          message:
            'AI 引擎未配置完整：请打开「设置 → AI」，为对话引擎填写服务地址和模型名称（例如 DeepSeek：https://api.deepseek.com/v1 + deepseek-chat）'
        })
        return
      }

      const tools = category === 'greeting' ? [] : await this.collectTools(settings, controller.signal)
      const agentMode = settings.agent?.mode || 'auto'
      const useAgent =
        category !== 'greeting' &&
        tools.length > 0 &&
        (agentMode === 'tools' || agentMode === 'auto')

      if (useAgent) {
        await this.chatWithAgent({
          requestId,
          payload,
          sender,
          controller,
          settings,
          chatEngine,
          recentMessages,
          tools
        })
      } else {
        await this.chatWithPrefetch({
          requestId,
          payload,
          sender,
          controller,
          settings,
          chatEngine,
          recentMessages,
          category
        })
      }
    } catch (error) {
      if (controller.signal.aborted || (error instanceof AiServiceError && error.code === 'cancelled')) {
        sender.send('ai:chat:done', { requestId, cancelled: true })
        return
      }
      sender.send('ai:chat:error', {
        requestId,
        code: error instanceof AiServiceError ? error.code : 'model_error',
        message: error instanceof Error ? error.message : String(error)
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
  }): Promise<void> {
    const {
      requestId,
      payload,
      sender,
      controller,
      settings,
      chatEngine,
      recentMessages,
      tools
    } = args

    // 宿主预检索：书内 + 联网 + 学术先跑一轮并注入 prompt（不依赖模型心情决定是否用外部源）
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
    let answer = ''
    let reasoning = ''
    let seq = 0

    const toolNames = tools.map((t) => t.function.name)
    const budgetInfo: { webTrimmed?: boolean; webDropped?: boolean } = {}
    const baseMessages = buildPromptMessages(
      settings,
      payload,
      prefetched.sources,
      prefetched.webResults,
      budgetInfo
    )
    if (budgetInfo.webDropped) {
      // 预算守卫把外部结果整层丢了：痕迹如实标记，避免「显示调了但模型没看到」
      toolTraces = toolTraces.map((t) =>
        t.name === 'web_search' || t.name === 'academic_search'
          ? { ...t, summary: '已检索但内容超限未注入' }
          : t
      )
    }
    const toolHint = toolsSystemPrompt(toolNames)
    const working: AiPromptMessage[] = toolHint
      ? [toolHint, ...baseMessages]
      : [...baseMessages]

    const maxRounds = Math.min(8, Math.max(1, settings.agent?.maxToolRounds ?? 4))

    for (let round = 0; round < maxRounds; round++) {
      if (controller.signal.aborted) break

      let roundText = ''
      let roundReasoning = ''
      let pendingToolCalls: StreamToolCall[] | null = null

      // 最后一轮不再给 tools，强制出最终回答
      const isLastRound = round >= maxRounds - 1
      const roundTools = isLastRound ? undefined : tools
      // 可能仍有 tool_calls 时先缓冲；最后一轮可边收边推
      const liveStream = isLastRound

      for await (const raw of this.stream(chatEngine, working, controller.signal, {
        tools: roundTools,
        toolChoice: roundTools && roundTools.length > 0 ? 'auto' : undefined
      })) {
        if (controller.signal.aborted) break
        const part: StreamPart =
          typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? raw : {}
        if (part.toolCalls && part.toolCalls.length > 0) {
          pendingToolCalls = part.toolCalls
          continue
        }
        if (part.reasoning) {
          roundReasoning += part.reasoning
          if (liveStream) {
            reasoning += part.reasoning
            sender.send('ai:chat:chunk', { requestId, seq, reasoning: part.reasoning })
            seq += 1
          }
        }
        if (part.text) {
          roundText += part.text
          if (liveStream) {
            answer += part.text
            sender.send('ai:chat:chunk', { requestId, seq, text: part.text })
            seq += 1
          }
        }
      }

      if (controller.signal.aborted) break

      if (!pendingToolCalls || pendingToolCalls.length === 0) {
        if (!liveStream) {
          if (roundReasoning) {
            reasoning += roundReasoning
            sender.send('ai:chat:chunk', { requestId, seq, reasoning: roundReasoning })
            seq += 1
          }
          if (roundText) {
            answer = roundText
            sender.send('ai:chat:chunk', { requestId, seq, text: roundText })
            seq += 1
          }
        }
        break
      }

      // 有 tool_calls：回填 assistant + 执行（本轮 text 不展示给用户）
      if (!liveStream && roundReasoning) {
        reasoning += roundReasoning
        sender.send('ai:chat:chunk', { requestId, seq, reasoning: roundReasoning })
        seq += 1
      }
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
        let resultContent = ''
        let toolOk = true
        try {
          if (isBuiltinTool(tc.name)) {
            const result = await executeBuiltinTool(tc.name, tc.arguments || '{}', {
              settings,
              signal: controller.signal,
              bookId: payload.bookId,
              bookTitle: payload.bookTitle,
              currentChapterIndex: payload.currentChapterIndex,
              retrieve: this.dependencies.retrieve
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

        toolTraces = [
          ...toolTraces,
          {
            name: tc.name,
            ok: toolOk,
            durationMs: Date.now() - started,
            summary: summarizeToolResult(resultContent)
          }
        ]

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
        toolTraces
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
      toolTraces
    })

    const assistantMessage: AiHistoryMessage = {
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: answer,
      reasoning: reasoning || undefined,
      sources,
      webSources,
      webSearchUsed,
      toolTraces: toolTraces.length ? toolTraces : undefined,
      retrievalStatus
    }
    const completedMessages: AiHistoryMessage[] = [...recentMessages, assistantMessage]

    if (controller.signal.aborted) {
      await this.dependencies.history.save(
        payload.bookId,
        answer.trim() || reasoning.trim() ? completedMessages : recentMessages,
        payload.conversationId
      )
      sender.send('ai:chat:done', { requestId, cancelled: true })
      return
    }

    await this.dependencies.history.save(
      payload.bookId,
      completedMessages,
      payload.conversationId
    )
    sender.send('ai:chat:done', { requestId, cancelled: false })
  }

  /**
   * 宿主预检索（prefetch 与 agent 共用）：书内 + 联网 + 学术三渠道并行，跟随设置开关。
   * 结果注入 prompt、合成 toolTraces 供 UI 展示；greeting 跳过；任一渠道失败不阻断其余。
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

    const retrievalOn = Boolean(settings.retrieval?.enabled) && Boolean(this.dependencies.retrieve)
    const webOn = Boolean(settings.webSearch?.enabled)
    const academicOn = Boolean(settings.webSearch?.academicEnabled)
    const sciverseOn = Boolean(
      settings.webSearch?.sciverseEnabled && settings.webSearch?.sciverseApiKey?.trim()
    )
    const externalOn = webOn || academicOn || sciverseOn
    if (!retrievalOn && !externalOn) return base

    sender.send('ai:chat:sources', {
      requestId,
      status: 'searching',
      sources: [],
      webSources: [],
      webSearchUsed: externalOn,
      toolTraces: []
    })

    const rawQuery = buildRetrievalQuery(payload)
    // 外部搜索用优化后的专题关键词；书内检索保留完整语义 query（向量检索需要上下文）
    const extQuery = optimizeSearchQuery(rawQuery)
    const maxResults = Math.min(10, Math.max(1, settings.webSearch?.maxResults ?? 5))
    const preferred = webOn ? resolveWebSearchHttpBackend(settings) : 'none'

    const webPromise = (async (): Promise<{ results: WebSearchResult[]; ms: number }> => {
      const started = Date.now()
      try {
        const [web, academic, sciverse] = await Promise.all([
          webOn
            ? webSearch(extQuery, {
                maxResults,
                signal: controller.signal,
                preferred,
                ollama: findOllamaConfig(settings),
                zhipu: findZhipuConfig(settings)
              }).catch(() => [] as WebSearchResult[])
            : Promise.resolve([] as WebSearchResult[]),
          academicOn
            ? semanticScholarSearch(extQuery, {
                maxResults: Math.min(5, maxResults),
                signal: controller.signal,
                apiKey: settings.webSearch?.semanticScholarApiKey
              }).catch(() => [] as WebSearchResult[])
            : Promise.resolve([] as WebSearchResult[]),
          sciverseOn
            ? sciverseMetaSearch(extQuery, {
                maxResults: Math.min(5, maxResults),
                signal: controller.signal,
                apiKey: settings.webSearch!.sciverseApiKey!,
                baseUrl: settings.webSearch?.sciverseBaseUrl
              }).catch(() => [] as WebSearchResult[])
            : Promise.resolve([] as WebSearchResult[])
        ])
        const results = [...sciverse, ...academic, ...web].slice(0, maxResults + 8)
        const parts: string[] = []
        if (sciverse.length) parts.push('sciverse')
        if (academic.length) parts.push('semantic-scholar')
        if (web.length) parts.push(web[0]?.provider || preferred)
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
          at: new Date().toISOString()
        })
        return { results, ms: Date.now() - started }
      } catch {
        this.dependencies.onWebSearch?.({
          query: extQuery,
          provider: 'error',
          resultCount: 0,
          durationMs: Date.now() - started,
          at: new Date().toISOString()
        })
        return { results: [] as WebSearchResult[], ms: Date.now() - started }
      }
    })()

    let sources: AiSourceRef[] = []
    let retrievalStatus: AiHistoryMessage['retrievalStatus'] = 'skipped'
    const toolTraces: AiToolTrace[] = []
    const bookStarted = Date.now()

    if (retrievalOn) {
      try {
        const memories = await this.dependencies.retrieve!(
          rawQuery,
          settings.retrieval.topK,
          controller.signal,
          {
            bookId: payload.bookId,
            chapterIndex: payload.currentChapterIndex,
            category
          },
          (message) => this.dependencies.onRetrievalError?.(message)
        )
        sources = buildSourceRefs(memories, {
          bookId: payload.bookId,
          currentChapterIndex: Math.max(0, payload.currentChapterIndex ?? 0),
          category
        })
        retrievalStatus = 'done'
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
            webSearchUsed: externalOn,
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

    // 书内痕迹（真实耗时）
    if (retrievalOn) {
      if (sources.length > 0) {
        toolTraces.push({
          name: 'search_book',
          ok: true,
          durationMs: Date.now() - bookStarted,
          summary: `命中 ${sources.length} 条`
        })
      } else if (retrievalStatus === 'offline' || retrievalStatus === 'error') {
        toolTraces.push({
          name: 'search_book',
          ok: false,
          durationMs: Date.now() - bookStarted,
          summary: retrievalStatus === 'offline' ? '知识库离线' : '检索失败'
        })
      } else {
        toolTraces.push({
          name: 'search_book',
          ok: true,
          durationMs: Date.now() - bookStarted,
          summary: '未命中片段'
        })
      }
    }

    const { results: webResults, ms: extMs } = await webPromise
    const webSources = toWebSourceRefs(webResults)
    const nWeb = webSources.filter((s) => !isAcademicSource(s)).length
    const nAcademic = webSources.length - nWeb
    if (webOn) {
      toolTraces.push({
        name: 'web_search',
        ok: true,
        durationMs: extMs,
        summary: nWeb > 0 ? `命中 ${nWeb} 条` : '未命中'
      })
    }
    if (academicOn || sciverseOn) {
      toolTraces.push({
        name: 'academic_search',
        ok: true,
        durationMs: extMs,
        summary: nAcademic > 0 ? `命中 ${nAcademic} 条` : '未命中'
      })
    }

    sender.send('ai:chat:sources', {
      requestId,
      status:
        retrievalStatus === 'error' || retrievalStatus === 'offline'
          ? retrievalStatus
          : 'done',
      sources,
      webSources,
      webSearchUsed: externalOn,
      toolTraces
    })

    return {
      sources,
      webResults,
      webSources,
      toolTraces,
      retrievalStatus,
      externalSearchUsed: externalOn,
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
  }): Promise<void> {
    const {
      requestId,
      payload,
      sender,
      controller,
      settings,
      chatEngine,
      recentMessages,
      category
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
    let answer = ''
    let reasoning = ''
    let seq = 0

    const requestMessages = buildPromptMessages(settings, payload, sources, webResults)

    for await (const raw of this.stream(chatEngine, requestMessages, controller.signal)) {
      if (controller.signal.aborted) break
      const part: StreamPart =
        typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? raw : {}
      if (part.reasoning) {
        reasoning += part.reasoning
        sender.send('ai:chat:chunk', { requestId, seq, reasoning: part.reasoning })
        seq += 1
      }
      if (part.text) {
        answer += part.text
        sender.send('ai:chat:chunk', { requestId, seq, text: part.text })
        seq += 1
      }
    }

    const assistantMessage: AiHistoryMessage = {
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: answer,
      reasoning: reasoning || undefined,
      sources,
      webSources,
      webSearchUsed,
      toolTraces: toolTraces.length ? toolTraces : undefined,
      retrievalStatus
    }
    const completedMessages: AiHistoryMessage[] = [...recentMessages, assistantMessage]

    if (controller.signal.aborted) {
      await this.dependencies.history.save(
        payload.bookId,
        answer.trim() || reasoning.trim() ? completedMessages : recentMessages,
        payload.conversationId
      )
      sender.send('ai:chat:done', { requestId, cancelled: true })
      return
    }

    await this.dependencies.history.save(
      payload.bookId,
      completedMessages,
      payload.conversationId
    )
    sender.send('ai:chat:done', { requestId, cancelled: false })
  }
}

/** 把工具 JSON 结果压成一行 UI 摘要 */
function summarizeToolResult(content: string): string {
  const raw = (content || '').trim()
  if (!raw) return '空结果'
  try {
    const parsed = JSON.parse(raw) as {
      error?: unknown
      count?: unknown
      hint?: unknown
      results?: unknown
      provider?: unknown
    }
    if (typeof parsed.error === 'string' && parsed.error) {
      return `失败: ${parsed.error.slice(0, 120)}`
    }
    if (typeof parsed.count === 'number') {
      if (parsed.count > 0) {
        const provider =
          typeof parsed.provider === 'string' && parsed.provider
            ? `（${parsed.provider}）`
            : ''
        return `命中 ${parsed.count} 条${provider}`
      }
      if (typeof parsed.hint === 'string' && parsed.hint) return parsed.hint.slice(0, 120)
      return '0 条'
    }
    if (Array.isArray(parsed.results)) return `命中 ${parsed.results.length} 条`
  } catch {
    /* plain text */
  }
  return raw.replace(/\s+/g, ' ').slice(0, 120)
}

function mergeSources(existing: AiSourceRef[], incoming: AiSourceRef[]): AiSourceRef[] {
  const seen = new Set(existing.map((s) => s.content.slice(0, 80)))
  const merged = [...existing]
  for (const s of incoming) {
    const key = s.content.slice(0, 80)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push({ ...s, index: merged.length + 1 })
  }
  return merged
}

function mergeWebSources(
  existing: AiWebSourceRef[],
  incoming: AiWebSourceRef[]
): AiWebSourceRef[] {
  const seen = new Set(existing.map((s) => s.url || s.title))
  const merged = [...existing]
  for (const s of incoming) {
    const key = s.url || s.title
    if (seen.has(key)) continue
    seen.add(key)
    merged.push({ ...s, index: merged.length + 1 })
  }
  return merged
}

/** 学术来源判定（与渲染层 isAcademic 同判据：provider 或 sourceType 含学术字样） */
function isAcademicSource(s: AiWebSourceRef): boolean {
  if (s.provider === 'semantic-scholar' || s.provider === 'sciverse') return true
  const t = (s.sourceType || '').toLowerCase()
  return t.includes('学术') || t.includes('论文') || t.includes('scholar')
}
