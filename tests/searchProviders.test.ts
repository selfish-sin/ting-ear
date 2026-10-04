import assert from 'node:assert/strict'
import {
  PROVIDER_FALLBACK_LABELS,
  SEARCH_PROVIDERS,
  SEARCH_PROVIDER_IDS,
  SEARCH_PROVIDER_MAP,
  getSearchProvider,
  isSearchProviderId,
  orderedProviders,
  providerAvailability,
  providerStatusLabels,
  resolveProviderBaseUrl,
  type ProviderHealthSnapshot
} from '../src/searchProviders'
import { AI_DEFAULTS, mergeAiSettings, migrateLegacyWebSearch } from '../src/aiSettings'

console.log('\nsearchProviders registry')

// ---------- 注册表 basics ----------

assert.equal(SEARCH_PROVIDERS.length, 5, '注册表 5 个源')
assert.deepEqual(SEARCH_PROVIDER_IDS, ['tavily', 'firecrawl', 'ollama', 'ddg', 'zhipu'])
assert.equal(new Set(SEARCH_PROVIDER_IDS).size, SEARCH_PROVIDER_IDS.length, 'id 不重复')
assert.ok(
  SEARCH_PROVIDER_IDS.every((id) => Boolean(SEARCH_PROVIDER_MAP[id])),
  '每个 id 都能在 map 里查到'
)

// auto 链顺序 = defaultPriority 升序（智谱 retired 排最后）
const priorities = SEARCH_PROVIDERS.map((p) => p.defaultPriority)
assert.deepEqual([...priorities].sort((a, b) => a - b), priorities, '注册表已按优先级排好序')
assert.equal(SEARCH_PROVIDER_MAP.zhipu.status, 'retired', '智谱已标 retired（套餐过期）')
assert.ok(SEARCH_PROVIDER_MAP.zhipu.retiredNote, 'retired 源要说明停用原因')
assert.equal(SEARCH_PROVIDER_MAP.ddg.auth, 'none', 'DDG 免 Key')
assert.equal(SEARCH_PROVIDER_MAP.firecrawl.worksWithoutKey, true, 'Firecrawl 可免 Key 使用')
assert.ok(SEARCH_PROVIDER_MAP.firecrawl.scrapeOption, 'Firecrawl 有抓正文开关（成本敏感）')
assert.equal(SEARCH_PROVIDER_MAP.firecrawl.quota.unitCost.includes('2 credits'), true, 'Firecrawl 成本已标注')

// 免 Key 源不该要求 keyUrl
assert.equal(SEARCH_PROVIDER_MAP.ddg.keyUrl, undefined)

// ---------- id / baseUrl ----------

assert.equal(isSearchProviderId('tavily'), true)
assert.equal(isSearchProviderId('firecrawl'), true)
assert.equal(isSearchProviderId('bocha'), false, '未注册源不算合法 id')
assert.equal(isSearchProviderId(''), false)
assert.equal(getSearchProvider('nope'), undefined)

const tavily = SEARCH_PROVIDER_MAP.tavily
assert.equal(resolveProviderBaseUrl(tavily), 'https://api.tavily.com', '空 baseUrl 回落默认')
assert.equal(resolveProviderBaseUrl(tavily, '  '), 'https://api.tavily.com', '空白串也回落')
assert.equal(
  resolveProviderBaseUrl(tavily, 'https://my-proxy.example.com/'),
  'https://my-proxy.example.com',
  '去尾部斜杠'
)

// ---------- 状态徽标 ----------

assert.equal(providerStatusLabels(tavily, 'ready').tone, 'ok')
assert.equal(
  providerStatusLabels(tavily, 'quota-exhausted').hint.includes('每月 1 日'),
  true,
  'Tavily 额度耗尽 hint 写明重置日'
)
assert.equal(
  providerStatusLabels(SEARCH_PROVIDER_MAP.firecrawl, 'quota-exhausted').hint.includes('1000 credits'),
  true,
  'Firecrawl 额度耗尽 hint 写明额度'
)
assert.equal(
  providerStatusLabels(SEARCH_PROVIDER_MAP.ollama, 'quota-exhausted').badge,
  PROVIDER_FALLBACK_LABELS['quota-exhausted'].badge,
  '未定制源走全局兜底文案'
)
assert.equal(
  providerStatusLabels(SEARCH_PROVIDER_MAP.firecrawl, 'low-quality').badge,
  '摘要偏短',
  'Firecrawl 定制低质量文案'
)

// ---------- providerAvailability：可用性判定单点 ----------

const healthOf = (patch: Partial<ProviderHealthSnapshot>): ProviderHealthSnapshot => ({
  status: 'unknown',
  ...patch
})

// 1) retired 永不参与
assert.deepEqual(providerAvailability(SEARCH_PROVIDER_MAP.zhipu, { config: { apiKey: 'k' } }).skipReason, 'retired')
// 2) 手动关闭
assert.deepEqual(
  providerAvailability(tavily, { config: { apiKey: 'k', enabled: false } }).skipReason,
  'disabled'
)
// 3) 没 Key
assert.deepEqual(providerAvailability(tavily, {}).skipReason, 'no-key')
assert.deepEqual(providerAvailability(tavily, { config: { apiKey: '  ' } }).skipReason, 'no-key')
assert.equal(providerAvailability(tavily, { config: { apiKey: 'k' } }).usable, true, '有 Key 即可用')
// 4) 免 Key 源无凭据也可用
assert.equal(providerAvailability(SEARCH_PROVIDER_MAP.ddg, {}).usable, true, 'DDG 免 Key')
assert.equal(
  providerAvailability(SEARCH_PROVIDER_MAP.firecrawl, {}).usable,
  true,
  'Firecrawl 未配 Key 走免 Key 档'
)
// 5) 永久熔断
for (const status of ['quota-exhausted', 'auth-failed', 'misconfigured', 'no-key'] as const) {
  const r = providerAvailability(tavily, {
    config: { apiKey: 'k' },
    health: healthOf({ status, hint: 'x' })
  })
  assert.equal(r.usable, false, `${status} 应熔断`)
  assert.equal(r.skipReason, 'tripped')
}
// 6) 瞬时熔断：未到期拦截，到期半开
const now = 1_000_000
const tripped = providerAvailability(tavily, {
  config: { apiKey: 'k' },
  health: healthOf({ status: 'rate-limited', until: now + 10_000 }),
  now
})
assert.equal(tripped.usable, false, '限流未到期应跳过')

const halfOpen = providerAvailability(tavily, {
  config: { apiKey: 'k' },
  health: healthOf({ status: 'rate-limited', until: now - 1 }),
  now
})
assert.equal(halfOpen.usable, true, '限流到期后半开，允许试探')

assert.equal(
  providerAvailability(tavily, {
    config: { apiKey: 'k' },
    health: healthOf({ status: 'low-quality' }),
    now
  }).usable,
  true,
  '低质量不算熔断（下轮照常试）'
)

// ---------- orderedProviders：顺序单点 ----------

const allKeys = {
  tavily: { apiKey: 't' },
  firecrawl: { apiKey: 'f' },
  ollama: { apiKey: 'o' }
}
assert.deepEqual(
  orderedProviders(allKeys).map((p) => p.id),
  ['tavily', 'firecrawl', 'ollama', 'ddg'],
  'auto 链：按优先级，DDG 免 Key 兜底在末位，智谱 retired 不进链'
)

assert.deepEqual(
  orderedProviders({ tavily: { apiKey: 't' } }).map((p) => p.id),
  ['tavily', 'firecrawl', 'ddg'],
  '只配 Tavily：Firecrawl 仍进链（免 Key 档，worksWithoutKey），未配 Key 的 Ollama 不进链'
)

assert.deepEqual(
  orderedProviders(allKeys, { tavily: healthOf({ status: 'quota-exhausted' }) }).map((p) => p.id),
  ['firecrawl', 'ollama', 'ddg'],
  '额度耗尽的源被跳过'
)

assert.deepEqual(
  orderedProviders({ ...allKeys, ollama: { apiKey: 'o', enabled: false } }).map((p) => p.id),
  ['tavily', 'firecrawl', 'ddg'],
  '手动关闭的源不进链'
)

assert.deepEqual(orderedProviders({}).map((p) => p.id), ['firecrawl', 'ddg'], '全空时只剩免 Key 源')

// ---------- 旧配置懒迁移 ----------

const legacy = migrateLegacyWebSearch({
  ollamaApiKey: ' ok-key ',
  ollamaBaseUrl: 'https://ollama.com',
  zhipuApiKey: 'z-key',
  zhipuBaseUrl: 'https://open.bigmodel.cn/api/paas/v4/'
} as never)
assert.deepEqual(legacy, {
  ollama: { apiKey: 'ok-key' },
  zhipu: { apiKey: 'z-key' }
}, '旧平铺字段迁进 providers，baseUrl 等于默认值时剔除')

const merged = migrateLegacyWebSearch({
  ollamaApiKey: 'legacy-key',
  zhipuApiKey: 'legacy-zhipu',
  providers: { tavily: { apiKey: ' tv ' }, ollama: { apiKey: 'new-key' } }
} as never)
assert.equal(merged.tavily?.apiKey, 'tv', '新字段 trim 后写入')
assert.equal(merged.ollama?.apiKey, 'new-key', '新字段优先于旧字段')
assert.equal(merged.zhipu?.apiKey, 'legacy-zhipu', '旧字段仍能补齐未迁移的源')

assert.deepEqual(migrateLegacyWebSearch(undefined), {}, '无输入返回空 map')
assert.deepEqual(
  migrateLegacyWebSearch({ providers: { tavily: {} } } as never),
  {},
  '空壳条目被剔除，不在 settings 里堆垃圾'
)

assert.deepEqual(
  migrateLegacyWebSearch({ providers: { tavily: { apiKey: 'k', enabled: false } } } as never),
  { tavily: { apiKey: 'k', enabled: false } },
  'enabled=false 保留'
)

assert.deepEqual(
  migrateLegacyWebSearch({
    providers: { tavily: { apiKey: 'k', baseUrl: 'https://proxy.example.com' } }
  } as never),
  { tavily: { apiKey: 'k', baseUrl: 'https://proxy.example.com' } },
  '自定义 baseUrl 保留'
)

// ---------- mergeAiSettings 集成 ----------

const withLegacy = mergeAiSettings({
  webSearch: { ollamaApiKey: 'legacy-ok', zhipuApiKey: 'legacy-zp' } as never
})
assert.equal(withLegacy.webSearch.providers?.ollama?.apiKey, 'legacy-ok')
assert.equal(withLegacy.webSearch.providers?.zhipu?.apiKey, 'legacy-zp')

assert.equal(mergeAiSettings({ webSearch: { backend: 'tavily' } }).webSearch.backend, 'tavily')
assert.equal(mergeAiSettings({ webSearch: { backend: 'firecrawl' } }).webSearch.backend, 'firecrawl')
assert.equal(mergeAiSettings({ webSearch: { backend: 'zhipu' } }).webSearch.backend, 'zhipu', '旧值仍合法')
assert.equal(mergeAiSettings({ webSearch: { backend: 'none' } }).webSearch.backend, 'none')
assert.equal(
  mergeAiSettings({ webSearch: { backend: 'bogus' as never } }).webSearch.backend,
  AI_DEFAULTS.webSearch.backend,
  '非法 backend 回落默认'
)

const defaults = mergeAiSettings({})
assert.deepEqual(defaults.webSearch.providers, {}, '默认无源配置')
assert.equal(defaults.webSearch.firecrawlScrape, false, '抓正文默认关（成本护栏）')
assert.equal(
  mergeAiSettings({ webSearch: { firecrawlScrape: true } }).webSearch.firecrawlScrape,
  true,
  '抓正文开关可开'
)
assert.equal(
  mergeAiSettings({ webSearch: { firecrawlScrape: 'yes' as never } }).webSearch.firecrawlScrape,
  false,
  '非 boolean 回落 false'
)

console.log('  ok 注册表 / 可用性判定 / auto 顺序 / 懒迁移 / merge 集成')
