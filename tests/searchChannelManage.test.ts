/**
 * 渠道可管理性单测：① 顺序单点 ② 上移/下移 ③ 健康状态投影。
 *
 * 这里守的核心不变量：**设置页看到的顺序 == 真实 auto 链尝试的顺序**。
 * 二者一旦分叉，用户按 UI 挪了半天却发现检索顺序没变，是极难自查的问题。
 */
import assert from 'node:assert/strict'
import {
  moveProvider,
  orderedProviders,
  providerAvailability,
  resolveProviderOrder,
  SEARCH_PROVIDER_MAP,
  type SearchProviderConfigs
} from '../src/searchProviders'
import type { SearchProviderId } from '../src/searchProviders'
import { getHealth, recordFailure, resetSearchHealth } from '../electron/services/search/health'
import { SearchChannelError } from '../electron/services/search/errors'
import {
  buildWebSearchChannelBundle,
  parseWebSearchChannels
} from '../src/searchChannelBundle'

console.log('\nsearch channel manageability')

// ---------- 默认顺序 = 注册表 defaultPriority ----------

{
  const order = resolveProviderOrder({}).map((p) => p.id)
  assert.deepEqual(order, ['tavily', 'doubao', 'firecrawl', 'ollama', 'ddg'])
  const priorities = resolveProviderOrder({}).map((p) => p.defaultPriority)
  assert.deepEqual(
    [...priorities].sort((a, b) => a - b),
    priorities,
    '无自定义权重时应与注册表默认优先级一致'
  )
}

// ---------- 自定义 priority 覆盖默认值 ----------

{
  const configs: SearchProviderConfigs = { ddg: { priority: 0 } }
  const order = resolveProviderOrder(configs).map((p) => p.id)
  assert.equal(order[0], 'ddg', 'ddg 被用户提到最前')
  assert.deepEqual(order, ['ddg', 'tavily', 'doubao', 'firecrawl', 'ollama'])
}

// ---------- moveProvider：相邻交换，且首尾不越界 ----------

{
  const base: SearchProviderConfigs = {}
  const up = moveProvider(base, 'doubao', 'up')
  assert.equal(resolveProviderOrder(up)[0].id, 'doubao', '豆包上移后到首位')
  assert.equal(up.doubao?.priority, 0, '落 priority=0')
  assert.equal(up.tavily?.priority, 1, '被挤下的 Tavily 记为 1')

  const down = moveProvider(base, 'doubao', 'down')
  assert.equal(resolveProviderOrder(down)[2].id, 'doubao', '下移一位 → 与 Firecrawl 交换')

  // 边界：首位再上移、末位再下移都不动而且不改配置
  const first = moveProvider(base, 'tavily', 'up')
  assert.equal(first, base, '首位上移无操作（同一引用）')
  const last = moveProvider(base, 'ddg', 'down')
  assert.equal(last, base, '末位下移无操作（同一引用）')

  // 未知 id 不产生垃圾
  assert.equal(moveProvider(base, 'nope' as SearchProviderId, 'up'), base)
}

// ---------- 移动后的顺序连续、可重复移动（幂等 + 无残留旧权重） ----------

{
  let configs: SearchProviderConfigs = {}
  // DDG 默认在末位（第 5），上移 4 次到首位：每次只跨一个邻居，可预期
  for (let i = 0; i < 4; i++) configs = moveProvider(configs, 'ddg', 'up')
  const order = resolveProviderOrder(configs).map((p) => p.id)
  assert.equal(order[0], 'ddg', '连续上移到首位')
  assert.equal(order.length, 5)
  const weights = order.map((id) => configs[id]?.priority)
  assert.deepEqual(weights, [0, 1, 2, 3, 4], '移动后权重连续，不会留 90 之类的旧值')

  // 再往下移回来一位，顺序应对调整体退一辈
  const back = moveProvider(configs, 'ddg', 'down')
  assert.deepEqual(resolveProviderOrder(back).map((p) => p.id), ['tavily', 'ddg', 'doubao', 'firecrawl', 'ollama'])
}

// ---------- 排序不影响可用性判定 ----------

{
  const configs: SearchProviderConfigs = { ddg: { priority: 0 }, tavily: { apiKey: 't' } }
  const usable = orderedProviders(configs).map((p) => p.id)
  assert.deepEqual(usable, ['ddg', 'tavily', 'firecrawl'], 'DDG 排最前但仍只是「顺序靠前」，可用性不变')
  assert.equal(
    providerAvailability(SEARCH_PROVIDER_MAP.ollama, { config: {} }).skipReason,
    'no-key',
    '排序不会让没 Key 的源变得可用'
  )
}

console.log('  ok 渠道顺序单点与上移/下移')

// ---------- 熔断与「免重启清除」 ----------

{
  resetSearchHealth()

  // 额度耗尽是永久熔断（改配置才会变）：本进程内不再尝试
  recordFailure('tavily', new SearchChannelError({ provider: 'tavily', kind: 'quota', message: '额度耗尽' }))
  assert.equal(getHealth('tavily')?.status, 'quota-exhausted')
  assert.equal(
    providerAvailability(SEARCH_PROVIDER_MAP.tavily, { config: { apiKey: 't' }, health: getHealth('tavily') }).usable,
    false,
    '熔断后不可用'
  )

  // 只清一个源
  const clearedOne = resetSearchHealth('tavily')
  assert.deepEqual(clearedOne, ['tavily'], '返回被清除的源，供 UI 反馈')
  assert.equal(getHealth('tavily'), undefined, '清除后同一次会话内立即恢复可用')
  assert.equal(
    providerAvailability(SEARCH_PROVIDER_MAP.tavily, { config: { apiKey: 't' } }).usable,
    true,
    '不用重启应用'
  )

  // 清除全部
  recordFailure('doubao', new SearchChannelError({ provider: 'doubao', kind: 'auth', message: 'Key 无效' }))
  recordFailure('ollama', new SearchChannelError({ provider: 'ollama', kind: 'network', message: '超时' }))
  const clearedAll = resetSearchHealth()
  assert.equal(clearedAll.length, 2, '清空全部并返回被清的源数量')
  assert.equal(getHealth('doubao'), undefined)
  assert.equal(getHealth('ollama'), undefined)

  // 清除不存在的源 = 空操作（UI 不该报「已清除」）
  assert.deepEqual(resetSearchHealth('ddg'), [], '没有熔断记录的源返回空数组')
}

console.log('  ok 熔断记录与免重启清除')

// ---------- 渠道配置导出 / 导入（白名单 + 未知源丢弃） ----------

{
  const bundle = buildWebSearchChannelBundle({
    backend: 'auto',
    providers: {
      tavily: { apiKey: 'tvly-key', enabled: true, priority: 0 },
      doubao: { apiKey: 'ark-key', baseUrl: 'https://ark.example.com' },
      // 未注册的源：导出阶段就应丢弃，别把它写进文件
      bocha: { apiKey: 'ghost' }
    } as never,
    doubaoMode: 'deep',
    // 与渠道无关的设置：不得被带走
    academicEnabled: true,
    sciverseApiKey: 'should-not-leak'
  })

  assert.equal(bundle.kind, 'ting-ear-web-search-channels')
  assert.equal(bundle.version, 1)
  assert.deepEqual(Object.keys(bundle.providers).sort(), ['doubao', 'tavily'], '未知源不导出')
  assert.equal(bundle.doubaoMode, 'deep')
  assert.ok(!('sciverseApiKey' in bundle), '渠道导出不带走无关设置')
  assert.ok(!('academicEnabled' in bundle))

  // 回环：导入后与导出一致
  const parsed = parseWebSearchChannels(JSON.parse(JSON.stringify(bundle)))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.channels?.providers.tavily?.apiKey, 'tvly-key')
  assert.equal(parsed.channels?.providers.tavily?.priority, 0, '顺序权重要能来回搬')
  assert.equal(parsed.channels?.doubaoMode, 'deep')

  // 拒绝非渠道文件（整包设置等）
  assert.equal(parseWebSearchChannels({ ai: {} }).ok, false, '缺少 kind → 拒绝')
  assert.equal(parseWebSearchChannels([]).ok, false, '数组 → 拒绝')
  assert.equal(parseWebSearchChannels(null).ok, false)
  assert.equal(
    parseWebSearchChannels({ kind: 'ting-ear-web-search-channels', version: 99, providers: {} }).ok,
    false,
    '高于支持版本 → 拒绝'
  )
  // 注入字段不得存活
  const dirty = parseWebSearchChannels({
    kind: 'ting-ear-web-search-channels',
    version: 1,
    providers: { tavily: { apiKey: 'k', __proto__: 'x' } },
    evil: 'payload'
  })
  assert.equal(dirty.ok, true)
  assert.ok(!('evil' in (dirty.channels || {})), '白名单之外的字段不落进配置')
  assert.deepEqual(Object.keys(dirty.channels?.providers.tavily || {}), ['apiKey'])
}

console.log('  ok 渠道配置导出/导入与白名单')
console.log('searchChannelManage result: ok')
