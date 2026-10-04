/**
 * 搜索渠道统一错误类型（**跨源横切单点**）。
 *
 * 各服务商错误形态差异很大（智谱是 HTTP 200 + `{error:{code,message}}` 双层、
 * Tavily 用 432、Firecrawl 用 402、网络错又是另一套），但**处置动作只有 6 种**
 * （熔断 / 退避 / 换源 / 半开 / 上抛取消 / 记诊断）。把分类收敛到这里，
 * 新增源只需给出「自己的码表 → kind」的映射，不必重写处置逻辑。
 *
 * ⚠️ 不要用 message 文本匹配判断额度/鉴权——服务商文案会变，
 * 判定必须基于结构化 `kind` / `code`（09-17 任务的教训）。
 */
import type { SearchProviderId } from '../../../src/searchProviders'

/** 错误类别 → 决定处置动作（TTL 表见 `health.ts`） */
export type SearchErrorKind =
  /** 额度/套餐耗尽：改了配置才会变 → 熔断到本次进程 */
  | 'quota'
  /** Key 无效/被撤销 → 熔断到本次进程 */
  | 'auth'
  /** 端点或参数配置错 → 重试无意义 → 熔断 */
  | 'param'
  /** 瞬时限流 → 不熔断，按 retryAfter 退避 */
  | 'rate'
  /** 网络不可达/超时/5xx → 短 TTL 熔断后重试 */
  | 'network'
  /** 未识别：默认可重试（宁可多等一次，不误熔断） */
  | 'unknown'

/** 各 kind 的默认处置建议（源可在注册表 `statusLabels` 覆盖） */
const HINTS: Record<SearchErrorKind, string> = {
  quota: '免费额度已用完，充值或等重置',
  auth: 'API Key 无效，请重新复制',
  param: '接口配置有误，检查地址与参数',
  rate: '请求太频繁，稍后再试',
  network: '网络或服务端异常，稍后重试',
  unknown: '调用失败，稍后重试'
}

export interface SearchChannelErrorInit {
  provider: SearchProviderId
  kind: SearchErrorKind
  message: string
  code?: string
  httpStatus?: number
  retryAfterMs?: number
  /** 面向用户的中文处置建议；缺省按 kind 兜底 */
  hint?: string
}

export class SearchChannelError extends Error {
  readonly provider: SearchProviderId
  readonly kind: SearchErrorKind
  readonly code?: string
  readonly httpStatus?: number
  readonly retryAfterMs?: number
  readonly hint: string

  constructor(init: SearchChannelErrorInit) {
    super(init.message)
    this.name = 'SearchChannelError'
    this.provider = init.provider
    this.kind = init.kind
    this.code = init.code
    this.httpStatus = init.httpStatus
    this.retryAfterMs = init.retryAfterMs
    this.hint = init.hint || HINTS[init.kind]
  }

  /** 换 provider 标签（编排层跨源聚合错误时用） */
  withProvider(provider: SearchProviderId): SearchChannelError {
    return new SearchChannelError({
      provider,
      kind: this.kind,
      message: this.message,
      code: this.code,
      httpStatus: this.httpStatus,
      retryAfterMs: this.retryAfterMs,
      hint: this.hint
    })
  }
}

/** 用户取消：不重试、不换源，直接上抛 */
export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name
  return name === 'AbortError' || name === 'CanceledError'
}

/** Key 打码：只用于日志与错误消息，绝不落明文 */
export function maskKey(key?: string): string {
  const raw = (key || '').trim()
  if (!raw) return ''
  if (raw.length <= 10) return `${raw.slice(0, 2)}…`
  return `${raw.slice(0, 6)}…${raw.slice(-4)}`
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const bag = headers as Record<string, unknown>
  // HTTP 头大小写不敏感：'Retry-After' / 'retry-after' / 'RETRY-AFTER' 都要认
  const target = name.toLowerCase()
  for (const key of Object.keys(bag)) {
    if (key.toLowerCase() === target) {
      const v = bag[key]
      if (typeof v === 'string') return v
      if (typeof v === 'number') return String(v)
    }
  }
  // axios v1 的 headers 是 AxiosHeaders，键可能不可枚举，带 get()
  const getter = (bag as { get?: (k: string) => unknown }).get
  if (typeof getter === 'function') {
    const v = getter.call(bag, name)
    if (typeof v === 'string') return v
  }
  return undefined
}

/** `Retry-After`（秒或 HTTP 日期）→ 毫秒；非法值返回 undefined */
export function parseRetryAfterMs(headers: unknown): number | undefined {
  const raw = headerValue(headers, 'retry-after')
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(raw)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

/** 从错误体挖服务商错误码（智谱业务码 / Firecrawl 数字 code 等） */
export function extractErrorCode(body: unknown): string | undefined {
  const bag = asRecord(body)
  if (!bag) return undefined
  const candidates = [
    bag.code,
    asRecord(bag.error)?.code,
    asRecord(bag.detail)?.code,
    asRecord(bag.data)?.code,
    asRecord(bag.error)?.error_code
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim()
    if (typeof c === 'number' && Number.isFinite(c)) return String(c)
  }
  return undefined
}

/** 从错误体挖可读文案（各家字段名不同，全部兜一遍） */
export function extractErrorMessage(body: unknown): string | undefined {
  if (typeof body === 'string') {
    const text = body.trim()
    return text ? text.slice(0, 200) : undefined
  }
  const bag = asRecord(body)
  if (!bag) return undefined
  const candidates = [
    bag.message,
    bag.msg,
    bag.description,
    bag.error,
    asRecord(bag.error)?.message,
    asRecord(bag.detail)?.error,
    asRecord(bag.detail)?.message,
    asRecord(bag.data)?.message
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 200)
  }
  return undefined
}

/** 把 axios 抛出的错误压成 HTTP 事实（各适配器共用） */
export interface HttpFailure {
  httpStatus?: number
  body: unknown
  retryAfterMs?: number
  /** 人话错误文案 */
  message: string
  /** 原始错误（无 response 即网络类） */
  raw: unknown
}

/** 无 response → 网络错；有 response → 交适配器按码表分类 */
export function readHttpFailure(error: unknown): HttpFailure {
  const err = asRecord(error)
  const response = asRecord(err?.response)
  if (!response) {
    return {
      body: undefined,
      message: typeof err?.message === 'string' ? err.message : String(error),
      raw: error
    }
  }
  return {
    httpStatus: typeof response.status === 'number' ? response.status : undefined,
    body: response.data,
    retryAfterMs: parseRetryAfterMs(response.headers),
    message: typeof err?.message === 'string' ? err.message : `HTTP ${response.status}`,
    raw: error
  }
}
