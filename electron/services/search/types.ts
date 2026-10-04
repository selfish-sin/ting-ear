/**
 * 搜索源适配器契约（新增搜索源只需实现这一个接口 + 在注册表加一条元数据）。
 *
 * 编排层（`chain.ts`）只依赖本契约，**不认识任何具体源**；
 * 各源之间零互相依赖。所以「加一个源」不需要改主循环 / UI / IPC。
 */
import type { SearchProviderId } from '../../../src/searchProviders'
import type { ProviderHealth } from './health'
import type { WebSearchResult } from '../ai/web-search-service'
import type { SearchChannelError } from './errors'

/** 一次 HTTP 调用的描述（适配器只负责构造，不负责发） */
export interface HttpRequestSpec {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: unknown
  /** 源级超时（ms），来自注册表 meta.timeoutMs */
  timeoutMs: number
}

/** 源在一次调用里拿到的配置（已由编排层归一化：baseUrl 一定非空） */
export interface ProviderRuntimeConfig {
  apiKey?: string
  baseUrl: string
  /** 源特有开关（如 Firecrawl 抓正文）；来自 settings，本层不解释语义 */
  options?: Record<string, unknown>
}

export interface AdapterParseOutput {
  results: WebSearchResult[]
  /** 本次调用消耗的额度（Tavily `usage.credits` / Firecrawl `creditsUsed`） */
  creditsUsed?: number
  /** 全部条目都缺摘要 → 编排层记 low-quality 并换源（避免空摘要白占上下文预算） */
  allLowInformation?: boolean
  /**
   * 是否命中了结果数组字段。
   * `true` + 0 条 = 「确实没匹配结果」（不熔断）；`false` = 「结构对不上」→ `parse-failed`。
   */
  listFound?: boolean
}

/** 适配器分类输入（由 `readHttpFailure` 产出，适配器不用碰 axios） */
export interface AdapterFailure {
  httpStatus?: number
  body: unknown
  retryAfterMs?: number
  /** axios 原始 message（网络错时用） */
  message: string
}

export interface AdapterRunResult extends AdapterParseOutput {
  /** 实际服务的子渠道（智谱返回命中的引擎名，如 `search_pro_sogou`） */
  detail?: string
  /** 源内轮换过程的可读错误（拼进最终诊断，不单独抛） */
  errors?: string[]
}

/** chain 提供给适配器的发送能力（发请求 + 读超时），适配器不直接碰 axios */
export type SendRequest = (spec: HttpRequestSpec) => Promise<unknown>

export interface SearchProviderAdapter {
  readonly id: SearchProviderId
  readonly requiresKey: boolean
  /**
   * 构造 HTTP 请求（**不发送**）——chain 用 axios 统一发送，这样 chain 不需要
   * 认识任何具体源，源之间的差异全部收敛在适配器里。
   */
  buildRequest(ctx: AdapterCallContext): HttpRequestSpec
  /** 解析响应体 → 统一结果。必须纯函数（便于单测）且必须容错 */
  parse(raw: unknown, maxResults: number): AdapterParseOutput
  /** HTTP 错误体/网络错 → 统一分类（各源自己的码表在这里落地） */
  classifyError(failure: AdapterFailure): SearchChannelError
  /** 从响应里取额度消耗（Tavily `usage.credits` / Firecrawl `creditsUsed`） */
  parseCreditsUsed?(raw: unknown): number | undefined
  /**
   * 源内子渠道轮换（智谱四引擎套餐）。
   * chain 不知道子渠道是什么，只提供 `send` —— 轮换顺序也留在适配器里。
   * 不实现时 chain 走「单次 buildRequest + send」。
   */
  runWithRotation?(ctx: AdapterCallContext, send: SendRequest): Promise<AdapterRunResult>
}

export interface AdapterCallContext {
  query: string
  maxResults: number
  config: ProviderRuntimeConfig
  signal?: AbortSignal
  /** 源级超时 */
  timeoutMs: number
  /** 供适配器读健康状态（如判断是否刚被限流） */
  health?: ProviderHealth
}
