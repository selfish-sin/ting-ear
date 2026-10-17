/**
 * 豆包搜索适配器（火山方舟 Ark Responses API）。
 *
 * 与其余适配器的根本差异：**它不是一个「搜索 API」，而是让大模型代跑搜索**
 * （`tools:[{type:'web_search'}]`，引用挂在回答文本的 `annotations` 里）。
 * 所以这里多了其余源没有的成本/延迟变量：**思考要不要开、输出压多少**。
 *
 * 三条来自实机验证的硬约束（`docs/doubao-search-integration-prep-2026-10-16.md` §一）：
 * 1. `sources:['doubao']`（豆包搜索 Custom 版）**不能与 `thinking:{type:'disabled'}` 同发**——
 *    连测多次稳定 403 `AccessDenied`；同一 body 去掉 thinking 立刻 200。**别凭直觉给 deep 档加禁思考。**
 * 2. 禁用思考是决定性的优化：同插件形态下 41.6s → **7.6s**，output_tokens 2600 → 342，reasoning 归零。
 *    我们要的是引用清单不是推理，所以 **fast 档（默认）必须禁思考**。
 * 3. `annotations` **会返回完全重复的同 url 条目**（实测 8 条里 2 条一模一样）→ 必须按 url 去重，
 *    否则白占 `text-budget` 的上下文配额。
 *
 * `usage` 实测形态：`{tool_usage:{web_search:2}, tool_usage_details:{web_search:{search_engine:2}}}`
 * ——两种档位的明细键名**都是** `search_engine`（不是 doubao），写死 `.doubao` 会取不到值。
 */
import { pickString, pickNumber, SNIPPET_MAX, LOW_INFO_THRESHOLD } from '../shared'
import { extractErrorCode, extractErrorMessage, SearchChannelError } from '../errors'
import type {
  AdapterCallContext,
  AdapterFailure,
  AdapterParseOutput,
  HttpRequestSpec,
  SearchProviderAdapter
} from '../types'
import type { WebSearchResult } from '../../ai/web-search-service'

/** 默认模型：本机实测可访问且价格最低档（输入 0.8 元/M、输出 2.7 元/M token） */
export const DOUBAO_DEFAULT_MODEL = 'doubao-seed-2-1-lite-260915'

/** 省 output token：fast 档的答案只要 N 条来源清单 */
const MAX_OUTPUT_TOKENS = 2048

interface DoubaoOptions {
  model?: string
  /** deep = 豆包搜索 Custom 版（更全，28~57s）；fast = 联网插件 + 禁思考（默认，7.6s） */
  deep?: boolean
}

function readOptions(ctx: AdapterCallContext): DoubaoOptions {
  const raw = ctx.config.options || {}
  const deep = raw.deep === true
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DOUBAO_DEFAULT_MODEL
  return { model, deep }
}

/**
 * 搜索指令只有一个目的：**拿到来源清单**，不是让模型写文章——
 * 多输出一个字都是多花 token，且占了我们的上下文预算。
 */
function buildSearchPrompt(query: string, maxResults: number): string {
  return (
    `联网搜索「${query}」。` +
    `请只列出最相关的来源清单（每条 = 标题 + 链接 + 一句话摘要），最多 ${Math.max(1, maxResults)} 条，` +
    '不要长篇回答，不要开场白和总结。'
  )
}

/** `output[]` 里属于回答文本的那一段（= 引用挂在它身上） */
function outputTextOf(raw: unknown): { annotations: unknown[]; found: boolean } {
  const root = raw as { output?: unknown } | undefined
  const list = Array.isArray(root?.output) ? (root!.output as unknown[]) : undefined
  if (!list) return { annotations: [], found: false }
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const node = item as Record<string, unknown>
    if (node.type !== 'message') continue
    const content = Array.isArray(node.content) ? (node.content as unknown[]) : []
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const piece = part as Record<string, unknown>
      if (piece.type !== 'output_text') continue
      return { annotations: Array.isArray(piece.annotations) ? piece.annotations : [], found: true }
    }
  }
  // 有 output 但没有 message：模型没产出回答（罕见），按「命中了结构但 0 条」处理
  return { annotations: [], found: true }
}

/** 引用条目 → 统一结果；**按 url 去重**（实测会有完全重复的引用） */
function entriesFrom(annotations: unknown[], maxResults: number): {
  results: WebSearchResult[]
  lowInfo: number
} {
  const results: WebSearchResult[] = []
  const seen = new Set<string>()
  let lowInfo = 0

  for (const item of annotations) {
    if (results.length >= maxResults) break
    if (!item || typeof item !== 'object') continue
    const ann = item as Record<string, unknown>
    if (ann.type !== 'url_citation') continue

    const url = pickString(ann, [['url']])
    const title = pickString(ann, [['title']])
    const summary = pickString(ann, [['summary']])
    if (!url && !title && !summary) continue
    const key = url || `${title}|${summary.slice(0, 40)}`
    if (seen.has(key)) continue
    seen.add(key)

    if (summary.length < LOW_INFO_THRESHOLD) lowInfo += 1

    // 站点与发布时间拼到摘要尾部：模型引用时更容易判断时效，也比纯域名更有信息量
    const site = pickString(ann, [['site_name']])
    const publishTime = pickString(ann, [['publish_time']])
    const tail = [site, publishTime].filter(Boolean).join(' · ')

    results.push({
      title: title || url || '未命名来源',
      url,
      snippet: (summary ? `${summary}${tail ? `\n[${tail}]` : ''}` : tail || title).slice(0, SNIPPET_MAX),
      provider: 'doubao',
      sourceType: '网页'
    })
  }
  return { results, lowInfo }
}

export const doubaoAdapter: SearchProviderAdapter = {
  id: 'doubao',
  requiresKey: true,

  buildRequest(ctx: AdapterCallContext): HttpRequestSpec {
    const { model, deep } = readOptions(ctx)
    const body: Record<string, unknown> = {
      model,
      stream: false,
      // ⚠️ deep 档下发 sources 后**不得**带 thinking（原因见文件头第 1 条）
      tools: deep
        ? [{ type: 'web_search', sources: ['doubao'] }]
        // fast 档（联网内容插件）：limit/max_keyword 只在这个形态生效——
        // Custom 版（sources:['doubao']）会把它们忽略，这是官方明文
        : [
            {
              type: 'web_search',
              max_keyword: 2,
              // 官方：范围 1~50 默认 10，且「单次搜索最多可返回 20 条」→ 钳到 20
              limit: Math.max(1, Math.min(20, ctx.maxResults))
            }
          ],
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: buildSearchPrompt(ctx.query, ctx.maxResults) }
          ]
        }
      ]
    }
    if (!deep) {
      body.thinking = { type: 'disabled' }
      body.max_output_tokens = MAX_OUTPUT_TOKENS
    }
    return {
      url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/responses`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.config.apiKey || ''}`
      },
      body,
      timeoutMs: ctx.timeoutMs
    }
  },

  parse(raw: unknown, maxResults: number): AdapterParseOutput {
    const { annotations, found } = outputTextOf(raw)
    const { results, lowInfo } = entriesFrom(annotations, maxResults)
    return {
      results,
      listFound: found,
      allLowInformation: results.length > 0 && lowInfo === results.length
    }
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, body, message, retryAfterMs } = failure
    const code = extractErrorCode(body)
    const text = extractErrorMessage(body) || message

    if (httpStatus === undefined) {
      return new SearchChannelError({
        provider: 'doubao',
        kind: 'network',
        code,
        message: text,
        hint: '无法连接火山方舟，检查网络或 baseUrl（默认 https://ark.cn-beijing.volces.com/api/v3）'
      })
    }
    if (httpStatus === 401) {
      return new SearchChannelError({
        provider: 'doubao', kind: 'auth', code, message: text, httpStatus,
        hint: 'Ark API Key 无效，请到火山方舟控制台重新复制'
      })
    }
    // 组件未开通：三种 code 都是「去控制台开通」类，给直达入口而不是让用户猜
    if (code === 'AccessDenied' || code === 'ToolNotOpen') {
      return new SearchChannelError({
        provider: 'doubao', kind: 'param', code, message: text, httpStatus,
        hint:
          '豆包搜索组件未开通：火山方舟控制台 → 应用组件库 → 豆包搜索 → 开通服务' +
          '（开通「联网内容插件」则请在设置里把档位切回「快速」）'
      })
    }
    if (code === 'ModelNotOpen' || (code || '').startsWith('InvalidEndpointOrModel')) {
      return new SearchChannelError({
        provider: 'doubao', kind: 'param', code, message: text, httpStatus,
        hint: '模型未开通或 ID 不对：到方舟控制台开通该模型，或在设置里换一个豆包模型'
      })
    }
    if (code === 'AccountOverdueError') {
      return new SearchChannelError({
        provider: 'doubao', kind: 'quota', code, message: text, httpStatus,
        hint: '火山账号欠费，请到火山引擎交易中心充值'
      })
    }
    if (code === 'QuotaExceeded') {
      return new SearchChannelError({
        provider: 'doubao', kind: 'quota', code, message: text, httpStatus,
        hint: '免费试用额度已用完，到方舟控制台开通/充值'
      })
    }
    if (
      httpStatus === 429 ||
      /RateLimit|ServerOverloaded|ModelLoadingError/i.test(code || '')
    ) {
      return new SearchChannelError({
        provider: 'doubao', kind: 'rate', code, message: text, httpStatus, retryAfterMs,
        hint: '火山方舟限流或过载，稍后自动重试'
      })
    }
    if (httpStatus >= 500) {
      return new SearchChannelError({
        provider: 'doubao', kind: 'network', code, message: text, httpStatus,
        hint: '火山方舟服务端异常，稍后重试'
      })
    }
    return new SearchChannelError({
      provider: 'doubao', kind: 'unknown', code, message: text, httpStatus
    })
  },

  /**
   * 搜索次数（不是 token）。实测 `tool_usage.web_search` 一定存在，
   * 明细 `tool_usage_details.web_search` 的键名两种档位都是 `search_engine`。
   */
  parseCreditsUsed(raw: unknown): number | undefined {
    const direct = pickNumber(raw, [['usage', 'tool_usage', 'web_search']])
    if (typeof direct === 'number') return direct
    const bag = (raw as { usage?: { tool_usage_details?: Record<string, unknown> } } | undefined)
      ?.usage?.tool_usage_details
    const web = bag?.web_search
    if (web && typeof web === 'object') {
      const sum = Object.values(web as Record<string, unknown>)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .reduce((acc, v) => acc + v, 0)
      return sum > 0 ? sum : undefined
    }
    return undefined
  }
}
