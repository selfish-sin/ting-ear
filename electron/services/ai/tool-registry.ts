/**
 * 内置 AI 工具注册表：把听伴已有能力暴露为 OpenAI function tools，
 * 供 agent 循环被模型真实 tool_call 调用（而非只做预检索摆设）。
 */
import type {
  AiPromptMessage,
  AiSettings,
  AiSourceRef,
  AiWebSourceRef
} from '../../../src/global'
import { resolveWebSearchHttpBackend } from '../../../src/webSearch'
import { webSearch, type WebSearchOptions, type WebSearchResult } from './web-search-service'
import { semanticScholarSearch } from './semantic-scholar-service'
import { sciverseMetaSearch } from './sciverse-service'
import { findOllamaConfig } from './search-config'
import { webSearchConfigs, webSearchCustomChannels, webSearchProviderOptions } from '../search/config'
import type { NmemMemory } from './nmem-bridge'
import { buildSourceRefs, toWebSourceRefs } from './source-utils'
import { resolveEngine } from './ai-config'
import { shouldSynthesize, summarizeWebResults } from './web-synthesis'
import { clipTextHeadTail, fitToolPayload, perItemBudget } from './text-budget'

// 预算策略单点在 text-budget.ts；此处 re-export 兼容既有导入方（tests / mcp-host）
export { clipTextHeadTail, fitToolPayload, perItemBudget }
export type { FitItemPlan } from './text-budget'

export interface OpenAiToolDef {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ToolExecutionContext {
  settings: AiSettings
  signal: AbortSignal
  bookId?: string
  bookTitle?: string
  currentChapterIndex?: number
  retrieve?: (
    query: string,
    limit: number,
    signal: AbortSignal,
    options: {
      bookId?: string
      chapterIndex?: number
      category?: 'chapter' | 'book_wide' | 'general' | 'selection' | 'current_sentence' | 'greeting'
    }
  ) => Promise<NmemMemory[]>
  /** 纯 nmem 知识库检索（跨书全局，无 bookId 过滤），供 search_nmem 工具 */
  retrieveNmem?: (query: string, limit: number, signal: AbortSignal) => Promise<NmemMemory[]>
}

export interface ToolExecutionResult {
  /** 回填模型的 tool 消息正文 */
  content: string
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  webSearchUsed?: boolean
}

export const BUILTIN_TOOL_NAMES = {
  searchBook: 'search_book',
  searchNmem: 'search_nmem',
  webSearch: 'web_search',
  academicSearch: 'academic_search'
} as const

/** P2 修复：Agent 模式下 executeBuiltinTool 直接调 ctx.retrieve() 无超时保护。
 *  预检索路径有 4s 预算（PREFETCH_RETRIEVE_BUDGET_MS），但 agent tool 路径没有。
 *  这里套 15s 超时，超时返回空结果让模型继续回答，而非整轮卡死。 */
const TOOL_RETRIEVE_TIMEOUT_MS = 15000

/** 检索类工具超时保护：超时/取消都以 reject 结束（供 Promise.race 用） */
function rejectAfter(ms: number, signal: AbortSignal, label: string): Promise<never> {
  return new Promise((_, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label}超时（${Math.round(ms / 1000)}s），请稍后重试或检查知识库服务`)),
      ms
    )
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('请求已取消'))
      },
      { once: true }
    )
  })
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return { query: raw }
  }
}

function queryOf(args: Record<string, unknown>): string {
  const q = args.query ?? args.q ?? args.keyword ?? args.text
  return typeof q === 'string' ? q.trim() : ''
}

/** 根据设置开关，生成当前可用的内置 OpenAI tools 定义 */
export function listBuiltinToolDefs(settings: AiSettings): OpenAiToolDef[] {
  const tools: OpenAiToolDef[] = []

  if (settings.retrieval?.enabled) {
    tools.push({
      type: 'function',
      function: {
        name: BUILTIN_TOOL_NAMES.searchBook,
        description:
          '在当前正在阅读的书籍知识库中检索相关段落（本地向量 + nmem）。回答书中内容、情节、概念、作者观点时优先调用。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '检索查询，可用中文关键词或问题改写'
            },
            chapter_only: {
              type: 'boolean',
              description: '为 true 时只在当前章节内检索'
            }
          },
          required: ['query']
        }
      }
    })
  }

  if (settings.nmem?.enabled) {
    tools.push({
      type: 'function',
      function: {
        name: BUILTIN_TOOL_NAMES.searchNmem,
        description:
          '检索 NMEM 知识库（用户同步的全部书籍，跨书全局）。需要跨书查找、比较多本书内容，或问题涉及读过/同步过的其他书时调用；只查当前书优先 search_book。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索查询（中文关键词或问题改写）' }
          },
          required: ['query']
        }
      }
    })
  }

  if (settings.webSearch?.enabled) {
    tools.push({
      type: 'function',
      function: {
        name: BUILTIN_TOOL_NAMES.webSearch,
        description:
          '联网搜索公开网页信息（Ollama Cloud / 智谱 / DuckDuckGo）。需要最新事实、背景补充、书外资料时调用。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词或问题' }
          },
          required: ['query']
        }
      }
    })
  }

  if (settings.webSearch?.academicEnabled || settings.webSearch?.sciverseEnabled) {
    const hasSciverse = Boolean(
      settings.webSearch?.sciverseEnabled && settings.webSearch?.sciverseApiKey?.trim()
    )
    tools.push({
      type: 'function',
      function: {
        name: BUILTIN_TOOL_NAMES.academicSearch,
        description:
          '学术论文检索（Semantic Scholar 默认' +
          (hasSciverse ? ' + SciVerse 补充' : '') +
          '）。查论文、学者、学术定义时调用。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '学术检索查询（中英文均可）' }
          },
          required: ['query']
        }
      }
    })
  }

  return tools
}

export function isBuiltinTool(name: string): boolean {
  return Object.values(BUILTIN_TOOL_NAMES).includes(name as (typeof BUILTIN_TOOL_NAMES)[keyof typeof BUILTIN_TOOL_NAMES])
}

/**
 * 工具路径的联网搜索参数组装（**单点**）。
 *
 * 必须与预取路径（`ai-service.ts` 的 `runSearchChain`）同源：渠道凭据只能来自
 * `webSearchConfigs(settings)`，不能只靠旧平铺 `ollama` 字段——否则 agent 模式下
 * Tavily/豆包等注册表里的源会被 `providerAvailability` 判为 no-key 全部跳过，
 * 表现为「联网搜索全部失败」（只剩 ollama 402 / firecrawl 免 Key 429 / DDG 不可达）。
 */
export function buildWebSearchOptions(
  settings: AiSettings,
  maxResults: number,
  signal: AbortSignal
): WebSearchOptions {
  return {
    maxResults,
    signal,
    preferred: resolveWebSearchHttpBackend(settings),
    configs: webSearchConfigs(settings),
    providerOptions: webSearchProviderOptions(settings),
    ollama: findOllamaConfig(settings),
    customChannels: webSearchCustomChannels(settings)
  }
}

export async function executeBuiltinTool(
  name: string,
  argumentsJson: string,
  ctx: ToolExecutionContext
): Promise<ToolExecutionResult> {
  const args = parseArgs(argumentsJson)
  const query = queryOf(args)
  if (!query) {
    return { content: JSON.stringify({ error: '缺少 query 参数' }) }
  }

  const maxResults = Math.min(10, Math.max(1, ctx.settings.webSearch?.maxResults ?? 5))
  const topK = Math.min(20, Math.max(1, ctx.settings.retrieval?.topK ?? 6))

  if (name === BUILTIN_TOOL_NAMES.searchBook) {
    if (!ctx.retrieve) {
      return { content: JSON.stringify({ error: '书内检索未接线' }) }
    }
    if (!ctx.settings.retrieval?.enabled) {
      return { content: JSON.stringify({ error: '书内检索已关闭' }) }
    }
    const chapterOnly = Boolean(args.chapter_only)
    try {
      // P2 修复：Agent 模式检索套超时，避免 nmem 卡死整轮
      const memories = await Promise.race([
        ctx.retrieve(query, topK, ctx.signal, {
          bookId: ctx.bookId,
          chapterIndex: ctx.currentChapterIndex,
          category: chapterOnly ? 'chapter' : 'book_wide'
        }),
        rejectAfter(TOOL_RETRIEVE_TIMEOUT_MS, ctx.signal, '书内检索')
      ])
      const sources = buildSourceRefs(memories, {
        bookId: ctx.bookId,
        currentChapterIndex: Math.max(0, ctx.currentChapterIndex ?? 0),
        category: chapterOnly ? 'chapter' : 'book_wide'
      })
      if (sources.length === 0) {
        const hasRawHits = memories.length > 0
        const hint =
          hasRawHits
            ? `知识库返回了 ${memories.length} 条片段，但来源标签无法匹配当前书籍（bookId=${ctx.bookId || '无'}）。请重建本地知识库，或检查 nmem 源名是否含 [bookId=…]。`
            : '未检索到书内片段。可尝试：1) AI 面板点「知识库」建立本地向量；2) 确认 nmem 在线且本书已同步；3) 换更具体的关键词。'
        // P1 修复：搜到了但全被丢弃（标签不匹配）应标红失败，而非绿色「完成」
        return {
          content: JSON.stringify(
            hasRawHits
              ? { error: hint, count: 0, results: [], raw_hits: memories.length }
              : { count: 0, results: [], hint }
          ),
          sources: []
        }
      }
      const content = fitToolPayload(
        sources,
        {
          textOf: (s) => s.content,
          withText: (s, text) => ({ ...s, content: text })
        },
        (kept, dropped) => ({
          count: kept.length,
          ...(dropped > 0 ? { dropped } : {}),
          results: kept.map((s) => ({
            cite: `[${s.index}]`,
            index: s.index,
            chapter: s.chapterTitle,
            score: s.score,
            content: s.content
          }))
        })
      )
      return { content, sources }
    } catch (error) {
      return {
        content: JSON.stringify({
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }

  if (name === BUILTIN_TOOL_NAMES.searchNmem) {
    if (!ctx.settings.nmem?.enabled) {
      return { content: JSON.stringify({ error: '知识库（NMEM）已关闭' }) }
    }
    if (!ctx.retrieveNmem) {
      return { content: JSON.stringify({ error: '知识库（NMEM）未接线' }) }
    }
    try {
      // 超时保护同 search_book（15s），nmem 卡死不拖垮整轮
      const memories = await Promise.race([
        ctx.retrieveNmem(query, topK, ctx.signal),
        rejectAfter(TOOL_RETRIEVE_TIMEOUT_MS, ctx.signal, '知识库检索')
      ])
      // 跨书全局：不传 bookId（不过滤来源书）；整本源（ch=-1）与章源都保留
      const sources = buildSourceRefs(memories, {
        currentChapterIndex: 0,
        category: 'book_wide'
      })
      if (sources.length === 0) {
        const hasRawHits = memories.length > 0
        const hint = hasRawHits
          ? `知识库返回了 ${memories.length} 条片段，但来源标签均无法解析（bookId 缺失）。请检查 nmem 源名是否含 [bookId=…]，或在知识库页对账。`
          : '知识库未检索到相关片段。可尝试：1) 确认 nmem 在线且已同步书（书架右键「同步到知识库」）；2) 换更具体的关键词。'
        return {
          content: JSON.stringify(
            hasRawHits
              ? { error: hint, count: 0, results: [], raw_hits: memories.length }
              : { count: 0, results: [], hint }
          ),
          sources: []
        }
      }
      const content = fitToolPayload(
        sources,
        {
          textOf: (s) => s.content,
          withText: (s, text) => ({ ...s, content: text })
        },
        (kept, dropped) => ({
          count: kept.length,
          ...(dropped > 0 ? { dropped } : {}),
          results: kept.map((s) => ({
            cite: `[${s.index}]`,
            index: s.index,
            book: s.chapterTitle,
            bookId: s.bookId,
            score: s.score,
            content: s.content
          }))
        })
      )
      return { content, sources }
    } catch (error) {
      return {
        content: JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          hint: '知识库检索失败。请确认 nmem 服务在线（默认 127.0.0.1:14242），可在设置 → AI → 知识库检查。'
        })
      }
    }
  }

  if (name === BUILTIN_TOOL_NAMES.webSearch) {
    if (!ctx.settings.webSearch?.enabled) {
      return { content: JSON.stringify({ error: '联网搜索已关闭' }) }
    }
    try {
      // 配置组装单点：与预取路径同源（含注册表里各源的 Key / 模型档位 / 自定义渠道）
      const results = await webSearch(
        query,
        buildWebSearchOptions(ctx.settings, maxResults, ctx.signal)
      )
      // 与预取路径共用同一套综合层（web-synthesis）：长正文先由辅助引擎出逐条要点，
      // 主模型拿「要点 + 原文」；3s 超时/失败自动降级为原文，不让综合成为单点。
      let synthesisNote: string | undefined
      if (shouldSynthesize(results)) {
        const outcome = await summarizeWebResults(
          results,
          resolveEngine(ctx.settings, 'aux'),
          ctx.signal
        )
        if (outcome.applied) {
          synthesisNote = `aux 摘要 ${outcome.digested}/${results.length} 条`
        } else {
          // 降级不静默：主进程日志留痕（工具路径无 onWebSearch 回调可写 logs.json）
          console.warn(`[tool-registry] 联网搜索综合降级：${outcome.reason}`)
        }
      }
      return formatWebToolResult(results, '联网搜索', synthesisNote)
    } catch (error) {
      return {
        content: JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          hint: '联网搜索失败。请到 设置 → 工具 → 网页搜索 用「测试连接」逐个检查渠道 Key、额度与网络。'
        }),
        webSearchUsed: true
      }
    }
  }

  if (name === BUILTIN_TOOL_NAMES.academicSearch) {
    const academicOn = ctx.settings.webSearch?.academicEnabled
    const sciverseOn =
      ctx.settings.webSearch?.sciverseEnabled &&
      ctx.settings.webSearch?.sciverseApiKey?.trim()
    if (!academicOn && !sciverseOn) {
      return { content: JSON.stringify({ error: '学术检索已关闭' }) }
    }
    try {
      const results: WebSearchResult[] = []
      const errors: string[] = []
      // S2 默认引擎
      if (academicOn) {
        try {
          const s2Results = await semanticScholarSearch(query, {
            maxResults: Math.min(5, maxResults),
            signal: ctx.signal,
            apiKey: ctx.settings.webSearch?.semanticScholarApiKey
          })
          results.push(...s2Results)
        } catch (err) {
          errors.push(`S2: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      // SciVerse 可选补充
      if (sciverseOn) {
        try {
          const svResults = await sciverseMetaSearch(query, {
            maxResults: Math.min(5, maxResults),
            signal: ctx.signal,
            apiKey: ctx.settings.webSearch!.sciverseApiKey!,
            baseUrl: ctx.settings.webSearch?.sciverseBaseUrl
          })
          results.push(...svResults)
        } catch (err) {
          errors.push(`SciVerse: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (results.length === 0 && errors.length > 0) {
        return {
          content: JSON.stringify({ error: errors.join('；'), hint: '学术检索全部失败，请检查 Key 与网络。' }),
          webSearchUsed: true
        }
      }
      return formatWebToolResult(results, '学术检索')
    } catch (error) {
      return {
        content: JSON.stringify({
          error: error instanceof Error ? error.message : String(error)
        }),
        webSearchUsed: true
      }
    }
  }

  return { content: JSON.stringify({ error: `未知内置工具: ${name}` }) }
}

/** 联网/学术结果 → 工具 JSON（导出供单测：纯函数，不打网络） */
export function formatWebToolResult(
  results: WebSearchResult[],
  channelLabel = '外部检索',
  /** 综合层状态（如 `aux 摘要 4/5 条`）；有值时写进工具 JSON，让模型/痕迹知道要点是二次加工 */
  synthesisNote?: string
): ToolExecutionResult {
  const webSources = toWebSourceRefs(results)
  // 综合要点按序号回查原文结果（toWebSourceRefs 保序，source.index = 数组下标 + 1）
  const digestByIndex = new Map<number, string>()
  results.forEach((r, i) => {
    const digest = r.digest?.trim()
    if (digest) digestByIndex.set(i + 1, digest)
  })
  if (results.length === 0) {
    return {
      content: JSON.stringify({
        count: 0,
        results: [],
        hint: `${channelLabel}无结果。请检查：Ollama/智谱 Key 是否有效、网络是否可达；DuckDuckGo 在部分网络会超时。可在「设置 → AI → 工具服务」切换搜索后端。`
      }),
      webSources: [],
      // 已真实发起过检索请求，即使 0 条也算「用过」
      webSearchUsed: true
    }
  }
  const content = fitToolPayload(
    webSources,
    {
      textOf: (s) => s.snippet,
      withText: (s, text) => ({ ...s, snippet: text })
    },
    (kept, dropped) => ({
      count: kept.length,
      ...(dropped > 0 ? { dropped } : {}),
      ...(synthesisNote ? { synthesis: synthesisNote } : {}),
      results: kept.map((source) => {
        const digest = digestByIndex.get(source.index)
        return {
          cite: source.citeKey || `W${source.index}`,
          title: source.title,
          url: source.url,
          // 要点在前做导引、原文附后保溯源（与预取路径 webResultsPrompt 同形态）
          ...(digest ? { digest } : {}),
          snippet: source.snippet,
          provider: source.provider,
          sourceType: source.sourceType
        }
      })
    })
  )
  return {
    content,
    webSources,
    webSearchUsed: true
  }
}

/** 预检索已命中书内证据时，本轮不再下发 search_book，避免同一轮查两次 */
export function excludePrefetchedBookTool(
  tools: OpenAiToolDef[],
  bookAlreadyRetrieved: boolean
): OpenAiToolDef[] {
  if (!bookAlreadyRetrieved) return tools
  return tools.filter((tool) => tool.function.name !== BUILTIN_TOOL_NAMES.searchBook)
}

/** 注入 system 提示：告诉模型可用工具 */
export function toolsSystemPrompt(
  toolNames: string[],
  options?: { bookEvidenceAlreadyInjected?: boolean; forceToolNames?: string[] }
): AiPromptMessage | null {
  if (toolNames.length === 0) return null
  const bookHint = options?.bookEvidenceAlreadyInjected
    ? '书内证据已注入本轮上下文，不要再调用 search_book，除非用户明确要查其他章节。'
    : '需要书中原文时调用 search_book；'
  const hasAcademic = toolNames.includes(BUILTIN_TOOL_NAMES.academicSearch)
  const academicHint = hasAcademic
    ? '需要学术论文、文献、研究、学者、综述或学术定义时调用 academic_search（不要用 web_search 替代学术检索）；'
    : ''
  const hasNmem = toolNames.includes(BUILTIN_TOOL_NAMES.searchNmem)
  const nmemHint = hasNmem
    ? '需要跨书查用户知识库（全部已同步的书）时调用 search_nmem（只查当前书用 search_book）；'
    : ''
  const forceHint = options?.forceToolNames?.length
    ? `本轮必须先调用 ${options.forceToolNames.join('、')} 再回答，不得跳过。`
    : ''
  return {
    role: 'system',
    content:
      '你可以使用工具获取证据。' +
      bookHint +
      '需要网络事实时调用 web_search；' +
      academicHint +
      nmemHint +
      '外部 MCP 工具名称以 mcp_ 开头。' +
      '先判断是否需要工具，再回答。引用书内证据用 [N]，网页用 [W1]，论文用 [A1]，必须在用过的句子旁标出。' +
      (forceHint ? forceHint + ' ' : '') +
      `当前可用工具：${toolNames.join(', ')}。`
  }
}
