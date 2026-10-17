/**
 * 自定义渠道单测：归一化白名单 / 通用适配器 / 与内置源共用顺序。
 *
 * 守三条容易被忽视的约束：
 * 1. **URL 必须是 http(s)**——自定义渠道地址直接进 fetch，
 *    放行 `javascript:`/`file:` 会变成本地文件读取入口。
 * 2. **未知字段一律丢弃**——导入文件是不可信输入，不能 Object.assign 进 settings。
 * 3. **占位符替换不做求值**——模板只替换 `{query}`/`{maxResults}`/`{key}`。
 */
import assert from 'node:assert/strict'
import {
  buildCustomMeta,
  isCustomChannelId,
  normalizeCustomChannels,
  resolveProviderOrder,
  type CustomSearchChannel
} from '../src/searchProviders'
import { customAdapter, parseCustomResult } from '../electron/services/search/providers/custom'
import { SearchChannelError } from '../electron/services/search/errors'
import type { AdapterCallContext } from '../electron/services/search/types'

console.log('\ncustom search channel')

const channel = (patch: Partial<CustomSearchChannel> = {}): CustomSearchChannel => ({
  id: 'custom:test1',
  label: '自建 SearXNG',
  method: 'POST',
  url: 'https://searx.example.com/search',
  body: '{"q": "{query}", "n": {maxResults}}',
  resultPath: 'results',
  titlePath: 'title',
  urlPath: 'url',
  snippetPath: 'content',
  ...patch
})

// ---------- 归一化：白名单 + 协议限制 ----------

{
  const [ok] = normalizeCustomChannels([channel()])
  assert.equal(ok.id, 'custom:test1')
  assert.equal(ok.label, '自建 SearXNG')
  assert.equal(ok.method, 'POST')

  // id 必须带前缀，否则整条丢弃（防止污染内置源命名空间）
  assert.deepEqual(normalizeCustomChannels([channel({ id: 'tavily' })]), [], '内置源 id 不可冒充')
  assert.deepEqual(normalizeCustomChannels([channel({ id: 'no-prefix' })]), [])

  // 只允许 http/https
  for (const bad of ['file:///C:/secrets', 'javascript:alert(1)', 'ftp://x']) {
    assert.deepEqual(
      normalizeCustomChannels([channel({ url: bad })]),
      [],
      `危险协议必须被挡下：${bad}`
    )
  }

  // 非数组 / 空数组
  assert.deepEqual(normalizeCustomChannels(undefined), [])
  assert.deepEqual(normalizeCustomChannels('nope' as never), [])

  // 未知字段被剥掉
  const [clean] = normalizeCustomChannels([
    channel({ evil: 'x', apiKey: ' k ', priority: Number.NaN } as never)
  ])
  assert.ok(!('evil' in clean), '白名单之外的字段不落进配置')
  assert.equal(clean.apiKey, 'k')
  assert.equal(clean.priority, undefined, 'NaN 权重直接丢（会让排序变未定义行为）')

  // timeoutMs 被钳制
  const [t] = normalizeCustomChannels([channel({ timeoutMs: 999_999 })])
  assert.equal(t.timeoutMs, 60_000)
}

// ---------- 与内置源共用顺序 ----------

{
  const metas = resolveProviderOrder({}, [channel({ priority: 5 })])
  assert.equal(metas[0].id, 'custom:test1', 'priority=5 排在最前（Tavily 10 之前）')
  assert.equal(isCustomChannelId('custom:test1'), true)
  assert.equal(isCustomChannelId('tavily'), false)

  // 停用的自定义渠道不进候选
  const disabled = resolveProviderOrder({}, [channel({ enabled: false })])
  assert.equal(disabled.some((m) => m.id === 'custom:test1'), false, '停用渠道不进顺序')

  // 元数据形状与内置源一致（health/UI 都按同一形状消费）
  const meta = buildCustomMeta(channel())
  assert.equal(meta.defaultBaseUrl, 'https://searx.example.com/search')
  assert.equal(meta.auth, 'none')
  assert.equal(buildCustomMeta(channel({ apiKey: 'k' })).auth, 'bearer')
}

// ---------- 适配器：请求构造（占位符替换 + 非法 JSON 早报错） ----------

{
  const ctx: AdapterCallContext = {
    query: '大模型 新闻',
    maxResults: 3,
    config: {
      apiKey: 'sk-test',
      baseUrl: 'https://searx.example.com',
      options: { channel: channel() }
    },
    timeoutMs: 15_000
  }
  const spec = customAdapter.buildRequest(ctx)
  assert.equal(spec.url, 'https://searx.example.com/search')
  assert.equal(spec.method, 'POST')
  assert.equal(spec.headers?.Authorization, 'Bearer sk-test', 'Key 自动加 Bearer，不写进模板')
  assert.deepEqual(spec.body, { q: '大模型 新闻', n: 3 }, '{query}/{maxResults} 要替换进 JSON')

  // GET 时忽略 body
  const getSpec = customAdapter.buildRequest({
    ...ctx,
    config: { apiKey: '', baseUrl: '', options: { channel: channel({ method: 'GET', url: 'https://x.com/s?q={query}' }) } }
  })
  assert.equal(getSpec.url, 'https://x.com/s?q=大模型 新闻')
  assert.equal(getSpec.body, undefined)

  // 模板不是合法 JSON → 立刻给出可行动错误（而不是变成解析失败）
  assert.throws(
    () => customAdapter.buildRequest({ ...ctx, config: { apiKey: '', baseUrl: '', options: { channel: channel({ body: '{"q": {query},}' }) } } }),
    /合法 JSON/,
    '模板语法错误要在构造阶段就报出来'
  )

  // 缺渠道定义：编排层不该走到这里
  assert.throws(
    () => customAdapter.buildRequest({ ...ctx, config: { apiKey: '', baseUrl: '', options: {} } }),
    /缺少定义/
  )
}

// ---------- 适配器：解析（自定义字段路径 + 常见路径兜底） ----------

{
  const raw = {
    results: [
      { title: '标题A', url: 'https://a.example/1', content: 'A 的摘要'.repeat(30) },
      { title: '标题B', link: 'https://b.example/2', description: 'B 的摘要'.repeat(30) }
    ]
  }
  const out = parseCustomResult(raw, channel(), 5)
  assert.equal(out.results.length, 2)
  assert.equal(out.results[0].title, '标题A')
  assert.equal(out.results[0].url, 'https://a.example/1')
  assert.equal(out.results[0].provider, 'custom:test1')
  assert.equal(out.listFound, true)

  // 用户没填 resultPath → 按常见路径依次试
  const noPath = parseCustomResult({ data: [{ title: 'X', url: 'https://x/1', snippet: '摘要'.repeat(40) }] }, channel({ resultPath: undefined }), 5)
  assert.equal(noPath.results.length, 1, 'data 路径兜底')
  assert.equal(noPath.results[0].title, 'X')

  // maxResults 截断
  const many = parseCustomResult(
    { results: Array.from({ length: 8 }, (_, i) => ({ title: `t${i}`, url: `https://x/${i}`, content: 'c'.repeat(200) })) },
    channel(),
    2
  )
  assert.equal(many.results.length, 2)

  // 结构对不上 → listFound=false（编排层记 parse-failed，不是 empty）
  assert.equal(parseCustomResult({ nope: 1 }, channel(), 5).listFound, false)
}

// ---------- 适配器：错误分类 ----------

{
  const e = (h?: number, code?: string) =>
    customAdapter.classifyError({ httpStatus: h, body: code ? { error: { code } } : undefined, message: 'boom' })
  assert.equal(e(401).kind, 'auth')
  assert.equal(e(403).kind, 'auth')
  assert.equal(e(429).kind, 'rate')
  assert.equal(e(500).kind, 'network')
  assert.equal(e(undefined).kind, 'network', '无 HTTP 状态 = 网络类')
  assert.equal(e(400).kind, 'param', '其余 4xx 视为参数/配置问题')
  assert.ok(e(400).hint.includes('模板'), '提示要指到模板')
  assert.equal(e(401).provider, 'custom' as never)
  assert.ok(e(401) instanceof SearchChannelError)
}

console.log('  ok 自定义渠道：归一化 / 顺序 / 请求 / 解析 / 错误分类')
console.log('customChannel result: ok')
