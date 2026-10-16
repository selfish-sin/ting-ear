/**
 * 搜索源健康状态机 + 熔断（**进程内，重启即清**）。
 *
 * 为什么进程内：熔断语义是「这个源现在用不了」——过期/欠费的是**套餐**，
 * 用户充值后重启应用就该立刻恢复。落盘会造出「充值了却仍被跳过、还得找按钮清」的坑。
 *
 * TTL 表（唯一决策点，`recordFailure` 按 kind 分派）：
 * | kind（quota/auth/param）        | 本次进程永久 |  半开 |
 * | rate                            | Retry-After 或 60s | 是 |
 * | network                         | 5min         | 是 |
 * | parse-failed                    | 10min        | 是 |
 * | low-quality                     | 不熔断（下轮照试） | — |
 *
 * 可用性判定在 `src/searchProviders.ts` 的 `providerAvailability`（**唯一判定单点**），
 * 本模块只负责「记录状态 + 算 until」。
 */
import {
  type ProviderHealthSnapshot,
  type ProviderStatus,
  type SearchProviderId
} from '../../../src/searchProviders'
import type { SearchChannelError, SearchErrorKind } from './errors'

export interface ProviderHealth extends ProviderHealthSnapshot {
  status: ProviderStatus
  at: number
  /** 熔断到期时间戳；undefined = 永久（本次进程内不再尝试）。快照里必须带上：
   *  判定（`providerAvailability`）靠它做半开，剥掉会让瞬时熔断失效。 */
  until?: number
}

const store = new Map<SearchProviderId, ProviderHealth>()

/** kind → 状态 */
const KIND_TO_STATUS: Record<SearchErrorKind, ProviderStatus> = {
  quota: 'quota-exhausted',
  auth: 'auth-failed',
  param: 'misconfigured',
  rate: 'rate-limited',
  network: 'failed',
  unknown: 'failed'
}

/** 永久熔断的 kind（改了配置才会变 → 本次进程不再尝试） */
const PERMANENT_KINDS = new Set<SearchErrorKind>(['quota', 'auth', 'param'])

/** 瞬时熔断 TTL（到期半开） */
const TRANSIENT_TTL_MS: Record<string, number> = {
  rate: 60_000,
  network: 5 * 60_000,
  unknown: 5 * 60_000
}

/** 解析失败单独计时（服务商可能改结构，等久一点再试） */
const PARSE_FAILED_TTL_MS = 10 * 60_000

export function getHealth(id: SearchProviderId): ProviderHealth | undefined {
  return store.get(id)
}

/** 全量快照（编排层算 auto 顺序、设置页渲染徽标都用它；**保留 until**，半开判定依赖它） */
export function getHealthSnapshot(): Partial<Record<SearchProviderId, ProviderHealth>> {
  const out: Partial<Record<SearchProviderId, ProviderHealth>> = {}
  for (const [id, health] of store) {
    out[id] = { ...health }
  }
  return out
}

/** 成功：清空该源熔断状态（保留上次的 code 便于回看） */
export function recordSuccess(
  id: SearchProviderId,
  patch: { creditsUsed?: number; durationMs?: number } = {}
): void {
  const prev = store.get(id)
  store.set(id, {
    status: 'ready',
    at: Date.now(),
    httpStatus: prev?.httpStatus,
    code: prev?.code,
    durationMs: patch.durationMs,
    creditsUsed: patch.creditsUsed
  })
}

/**
 * 有结果但信息量不足（摘要全空/极短）。
 * **不算失败、不熔断**——只提示编排层本轮换下一源；下轮照常再试。
 */
export function recordLowQuality(
  id: SearchProviderId,
  patch: { message?: string; durationMs?: number } = {}
): void {
  store.set(id, {
    status: 'low-quality',
    at: Date.now(),
    message: patch.message,
    durationMs: patch.durationMs
  })
}

/** 响应结构异常（HTTP 200 但解析不到条目） */
export function recordParseFailed(
  id: SearchProviderId,
  patch: { message?: string; durationMs?: number; httpStatus?: number } = {}
): void {
  const now = Date.now()
  store.set(id, {
    status: 'parse-failed',
    at: now,
    until: now + PARSE_FAILED_TTL_MS,
    httpStatus: patch.httpStatus,
    message: patch.message,
    hint: '接口返回结构变了，可能是服务商改版；稍后自动重试',
    durationMs: patch.durationMs
  })
}

/** 未配置凭据（探测时发现；`worksWithoutKey` 源不会进这里） */
export function recordNoKey(id: SearchProviderId): void {
  store.set(id, { status: 'no-key', at: Date.now(), hint: '未配置 API Key' })
}

/** 失败：按 kind 分派 TTL（唯一 TTL 决策点） */
export function recordFailure(
  id: SearchProviderId,
  error: SearchChannelError,
  patch: { durationMs?: number } = {}
): void {
  const now = Date.now()
  const status = KIND_TO_STATUS[error.kind] ?? 'failed'
  const until = PERMANENT_KINDS.has(error.kind)
    ? undefined
    : now + (error.retryAfterMs ?? TRANSIENT_TTL_MS[error.kind] ?? TRANSIENT_TTL_MS.unknown)
  store.set(id, {
    status,
    at: now,
    until,
    httpStatus: error.httpStatus,
    code: error.code,
    message: error.message,
    hint: error.hint,
    retryAfterMs: error.retryAfterMs,
    durationMs: patch.durationMs
  })
}

/**
 * 清除熔断状态。**「重启才恢复」这条唯一的出路太贵**：
 * 用户充值/改好配置后不该为了清一块进程内状态去重启整个应用。
 *
 * @param id 省略 = 全部清除；指定 = 只清这一个源（设置页「清除熔断」按钮）
 * @returns 被清除的源 id 列表（UI 用它给反馈）
 */
export function resetSearchHealth(id?: SearchProviderId): SearchProviderId[] {
  if (id) {
    const cleared = store.delete(id) ? [id] : []
    return cleared
  }
  const ids = [...store.keys()]
  store.clear()
  return ids
}
