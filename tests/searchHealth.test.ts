import assert from 'node:assert/strict'
import {
  SearchChannelError,
  extractErrorCode,
  extractErrorMessage,
  isAbortError,
  maskKey,
  parseRetryAfterMs,
  readHttpFailure
} from '../electron/services/search/errors'
import {
  getHealth,
  getHealthSnapshot,
  recordFailure,
  recordLowQuality,
  recordNoKey,
  recordParseFailed,
  recordSuccess,
  resetSearchHealth
} from '../electron/services/search/health'
import { orderedProviders } from '../src/searchProviders'

console.log('\nsearch health + errors')

// ---------- Key 打码（绝不落明文） ----------

assert.equal(maskKey(''), '')
assert.equal(maskKey(undefined), '')
assert.equal(maskKey('short'), 'sh…', '过短的 Key 只留前缀')
const masked = maskKey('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')
assert.equal(masked, 'tvly-d…vUUS', '保留前 6 + 后 4')
assert.ok(!masked.includes('4UAhpi'), '打码后不含中段明文')
assert.ok(!maskKey('fc-b4964ec1296240059cbe32b05848182c').includes('b4964ec1'))

// ---------- Retry-After ----------

assert.equal(parseRetryAfterMs({ 'retry-after': '30' }), 30_000, '秒 → 毫秒')
assert.equal(parseRetryAfterMs({ 'Retry-After': '0' }), 0)
assert.equal(
  parseRetryAfterMs({ get: (k: string) => (k === 'retry-after' ? '12' : undefined) }),
  12_000,
  'axios v1 AxiosHeaders.get()'
)
const dateMs = parseRetryAfterMs({ 'retry-after': new Date(Date.now() + 45_000).toUTCString() })
assert.ok(dateMs !== undefined && dateMs > 40_000 && dateMs <= 45_000, 'HTTP 日期格式也能解析')
assert.equal(parseRetryAfterMs({ 'retry-after': 'soon' }), undefined, '非法值返回 undefined')
assert.equal(parseRetryAfterMs(undefined), undefined)

// ---------- 错误体解析（各家字段名兜一遍） ----------

assert.equal(extractErrorCode({ error: { code: '1113', message: '欠费' } }), '1113', '智谱双层错误体')
assert.equal(extractErrorCode({ code: 402 }), '402', 'Firecrawl 数字 code')
assert.equal(extractErrorCode({ detail: { code: 432 } }), '432')
assert.equal(extractErrorCode('plain text'), undefined)

assert.equal(extractErrorMessage({ error: { code: '1113', message: '您的账户已欠费' } }), '您的账户已欠费')
assert.equal(extractErrorMessage({ detail: { error: 'Plan limit exceeded' } }), 'Plan limit exceeded')
assert.equal(extractErrorMessage({ error: 'quota used up' }), 'quota used up', 'Tavily 扁平形态')
assert.equal(extractErrorMessage({ message: 'boom' }), 'boom')
assert.equal(extractErrorMessage(undefined), undefined)

// ---------- readHttpFailure ----------

const withResponse = readHttpFailure({
  message: 'Request failed with status code 401',
  response: {
    status: 401,
    data: { error: { code: '1000', message: '身份验证失败' } },
    headers: { 'retry-after': '5' }
  }
})
assert.equal(withResponse.httpStatus, 401)
assert.deepEqual(withResponse.body, { error: { code: '1000', message: '身份验证失败' } })
assert.equal(withResponse.retryAfterMs, 5_000)

const networkErr = readHttpFailure(new Error('connect ECONNREFUSED 127.0.0.1:443'))
assert.equal(networkErr.httpStatus, undefined, '无 response 即网络错')
assert.ok(networkErr.message.includes('ECONNREFUSED'))

// ---------- 取消 / 错误对象 ----------

assert.equal(isAbortError({ name: 'AbortError' }), true)
assert.equal(isAbortError({ name: 'CanceledError' }), true)
assert.equal(isAbortError(new Error('normal')), false)
assert.equal(isAbortError(null), false)

const quotaErr = new SearchChannelError({
  provider: 'tavily',
  kind: 'quota',
  message: '432',
  code: '432',
  httpStatus: 432
})
assert.equal(quotaErr.hint, '免费额度已用完，充值或等重置', '缺省 hint 按 kind 兜底')
assert.equal(quotaErr.withProvider('firecrawl').provider, 'firecrawl', 'withProvider 换标签保留分类')
assert.equal(quotaErr.withProvider('firecrawl').kind, 'quota')

console.log('  ok errors / 打码 / Retry-After / 错误体解析')

// ---------- 状态机 ----------

resetSearchHealth()
assert.equal(getHealth('tavily'), undefined, '初始无记录')

recordSuccess('tavily', { creditsUsed: 1, durationMs: 820 })
assert.equal(getHealth('tavily')?.status, 'ready')
assert.equal(getHealth('tavily')?.creditsUsed, 1)
assert.ok(
  getHealthSnapshot().tavily !== undefined,
  '快照含该源（编排层与设置页共用）'
)
assert.equal(
  (getHealthSnapshot().tavily as { until?: number }).until,
  undefined,
  '成功态无熔断到期时间'
)

// 永久熔断：quota / auth / param
for (const [kind, status] of [
  ['quota', 'quota-exhausted'],
  ['auth', 'auth-failed'],
  ['param', 'misconfigured']
] as const) {
  resetSearchHealth()
  recordFailure('tavily', new SearchChannelError({ provider: 'tavily', kind, message: 'x', code: 'c' }))
  const h = getHealth('tavily')!
  assert.equal(h.status, status)
  assert.equal(h.until, undefined, `${kind} 是永久熔断（本次进程）`)
}

// 瞬时熔断 TTL
resetSearchHealth()
const before = Date.now()
recordFailure(
  'firecrawl',
  new SearchChannelError({ provider: 'firecrawl', kind: 'rate', message: '429', retryAfterMs: 5_000 })
)
assert.equal(getHealth('firecrawl')?.status, 'rate-limited')
assert.ok((getHealth('firecrawl')?.until ?? 0) >= before + 5_000 - 50, 'rate 用 Retry-After 当 TTL')

resetSearchHealth()
recordFailure('firecrawl', new SearchChannelError({ provider: 'firecrawl', kind: 'rate', message: '429' }))
assert.ok((getHealth('firecrawl')?.until ?? 0) >= before + 60_000 - 50, 'rate 缺省 60s')

resetSearchHealth()
recordFailure('ollama', new SearchChannelError({ provider: 'ollama', kind: 'network', message: 'timeout' }))
assert.equal(getHealth('ollama')?.status, 'failed')
assert.ok((getHealth('ollama')?.until ?? 0) >= before + 5 * 60_000 - 50, 'network 5min')

resetSearchHealth()
recordParseFailed('firecrawl', { message: '解析到 0 条' })
assert.equal(getHealth('firecrawl')?.status, 'parse-failed')
assert.ok((getHealth('firecrawl')?.until ?? 0) >= before + 10 * 60_000 - 50, 'parse-failed 10min')

resetSearchHealth()
recordLowQuality('tavily', { message: '摘要全空' })
assert.equal(getHealth('tavily')?.status, 'low-quality')
assert.equal(getHealth('tavily')?.until, undefined, '低质量不熔断，下轮照试')
recordNoKey('ollama')
assert.equal(getHealth('ollama')?.status, 'no-key')

// ---------- 状态机 × 可用性判定联动（跨层一致性） ----------

resetSearchHealth()
const configs = { tavily: { apiKey: 't' }, firecrawl: { apiKey: 'f' }, ollama: { apiKey: 'o' } }
assert.deepEqual(orderedProviders(configs).map((p) => p.id), ['tavily', 'firecrawl', 'ollama', 'ddg'])

// Tavily 额度耗尽 → 后续 auto 链跳过它，其余照旧
recordFailure('tavily', new SearchChannelError({ provider: 'tavily', kind: 'quota', message: '432' }))
assert.deepEqual(
  orderedProviders(configs, getHealthSnapshot()).map((p) => p.id),
  ['firecrawl', 'ollama', 'ddg'],
  '额度耗尽的源被 auto 链跳过'
)

// 网络失败熔断 5min → 立即跳过；把 until 推到过去 → 半开恢复
recordSuccess('ollama')
recordFailure('ollama', new SearchChannelError({ provider: 'ollama', kind: 'network', message: 'timeout' }))
assert.deepEqual(
  orderedProviders(configs, getHealthSnapshot()).map((p) => p.id),
  ['firecrawl', 'ddg'],
  '网络失败的源被短期熔断'
)
recordSuccess('ollama', { durationMs: 300 })
assert.deepEqual(
  orderedProviders(configs, getHealthSnapshot()).map((p) => p.id),
  ['firecrawl', 'ollama', 'ddg'],
  '恢复成功后重新进链'
)

resetSearchHealth()
console.log('  ok 状态机 TTL / 永久熔断 / 半开 / 与 auto 链联动')
