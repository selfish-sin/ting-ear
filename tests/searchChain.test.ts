import assert from 'node:assert/strict'
import { PROVIDER_ADAPTERS, runSearchChain } from '../electron/services/search/chain'
import { getHealth, resetSearchHealth } from '../electron/services/search/health'
import { ollamaAdapter } from '../electron/services/search/providers/ollama'
import { doubaoAdapter } from '../electron/services/search/providers/doubao'
import { ddgAdapter } from '../electron/services/search/providers/ddg'
import { pickArrayFound } from '../electron/services/search/shared'
import type { HttpRequestSpec } from '../electron/services/search/types'

console.log('\nsearch chain + adapters')

// S3 编排测试只用既有源（Tavily/Firecrawl 的适配器测试见 S4 段）。
// Firecrawl 显式关掉：它是免 Key 源，不关会以免 Key 档进入 auto 序列，干扰调用次数断言。
const CONFIGS = { ollama: { apiKey: 'ok' }, firecrawl: { enabled: false } }

/** 假 send：按 url 含有的标记返回对应响应；同时记录调用顺序 */
function fakeSend(routes: Array<{ match: string; respond: () => unknown }>) {
  const calls: string[] = []
  const send = async (spec: HttpRequestSpec) => {
    calls.push(spec.url)
    for (const r of routes) {
      if (spec.url.includes(r.match)) return r.respond()
    }
    throw new Error(`no route for ${spec.url}`)
  }
  return { send, calls }
}

function httpError(status: number, body: unknown, headers: Record<string, string> = {}): Error {
  const err = new Error(`Request failed with status code ${status}`)
  ;(err as unknown as Record<string, unknown>).response = { status, data: body, headers }
  return err
}

/**
 * 造一段 DDG lite HTML。
 * 注意：解析器要求 `class=result-link` 落在 `<a>` 标签上（与旧实现一致），
 * snippet 用 `<td class="result-snippet">`。
 */
function ddgHtml(url: string, title: string, snippet: string): string {
  return (
    `<a class="result-link" href="${url}">${title}</a>` +
    `<td class="result-snippet">${snippet}</td>`
  )
}

// ---------- 适配器注册 ----------

assert.ok(PROVIDER_ADAPTERS.ollama && PROVIDER_ADAPTERS.ddg && PROVIDER_ADAPTERS.doubao)
assert.ok(PROVIDER_ADAPTERS.tavily && PROVIDER_ADAPTERS.firecrawl, 'Tavily / Firecrawl 已接入（S4）')
// ---------- 编排（需要 await，包在 main 里） ----------
async function main() {
  // ---------- auto 编排：首个成功即停 ----------

resetSearchHealth()
{
  const { send, calls } = fakeSend([
    {
      match: 'ollama.com',
      respond: () => ({ results: [{ title: 'T1', url: 'https://a.example/1', content: 'x'.repeat(300) }] })
    }
  ])
  const out = await runSearchChain({
    query: 'q',
    maxResults: 5,
    preferred: 'auto',
    configs: CONFIGS,
    health: {},
    send
  })
  assert.equal(out.provider, 'ollama', 'Tavily 无适配器 → 落到 Ollama')
  assert.equal(out.results.length, 1)
  assert.equal(out.results[0].snippet.length, 300)
  assert.equal(calls.length, 1, '首个成功即停，不打 DDG')
  assert.equal(getHealth('ollama')?.status, 'ready')
}

// ---------- 0 条 → 换下一源 ----------

resetSearchHealth()
{
  const { send, calls } = fakeSend([
    { match: 'ollama.com', respond: () => ({ results: [] }) },
    {
      match: 'duckduckgo',
      respond: () => ddgHtml('https://b.example/2', 'Title B', 'y'.repeat(200))
    }
  ])
  const out = await runSearchChain({ query: 'q', maxResults: 5, preferred: 'auto', configs: CONFIGS, health: {}, send })
  assert.equal(out.provider, 'ddg', 'Ollama 0 条 → 落 DDG')
  assert.equal(out.results[0].url, 'https://b.example/2')
  assert.equal(calls.length, 2)
}

// ---------- 全低信息量 → 记 low-quality 并换源 ----------

resetSearchHealth()
{
  const { send } = fakeSend([
    // 三条 snippet 均为空 → mapEntries 用 title 兜底并标记 allLowInformation
    { match: 'ollama.com', respond: () => ({ results: [{ title: 'A', url: 'https://a.example', content: '' }] }) },
    { match: 'duckduckgo', respond: () => ddgHtml('https://c.example', 'C', 'z'.repeat(200)) }
  ])
  const out = await runSearchChain({ query: 'q', maxResults: 5, preferred: 'auto', configs: CONFIGS, health: {}, send })
  assert.equal(getHealth('ollama')?.status, 'low-quality', '低质量被记录（不熔断）')
  assert.equal(out.provider, 'ddg', '低质量不算成功，换下一源')
}

// ---------- 解析不到数组 → parse-failed（不静默当 0 条） ----------

resetSearchHealth()
{
  const { send } = fakeSend([
    { match: 'ollama.com', respond: () => ({ totallyUnexpected: true }) },
    { match: 'duckduckgo', respond: () => ddgHtml('https://d.example', 'D', 'w'.repeat(200)) }
  ])
  const out = await runSearchChain({ query: 'q', maxResults: 5, preferred: 'auto', configs: CONFIGS, health: {}, send })
  assert.equal(getHealth('ollama')?.status, 'parse-failed')
  assert.ok((getHealth('ollama')?.until ?? 0) > Date.now(), 'parse-failed 熔断 10min')
  assert.equal(out.provider, 'ddg')
}
// ---------- 额度耗尽 → 熔断 + 逐源可读错误 ----------

resetSearchHealth()
{
  const { send } = fakeSend([
    { match: 'ollama.com', respond: () => { throw httpError(402, { detail: { error: 'no credits' } }) } },
    { match: 'duckduckgo', respond: () => { throw httpError(503, 'upstream down') } }
  ])
  await assert.rejects(
    () => runSearchChain({ query: 'q', maxResults: 5, preferred: 'auto', configs: CONFIGS, health: {}, send }),
    /联网搜索全部失败/
  )
  assert.equal(getHealth('ollama')?.status, 'quota-exhausted', '402 → 额度耗尽（永久熔断）')
  assert.equal(getHealth('ollama')?.until, undefined)
  assert.equal(getHealth('ddg')?.status, 'failed', '503 → 网络类（5min 熔断）')
}

// ---------- 熔断中的源在 auto 链里被跳过 ----------

resetSearchHealth()
{
  const { send, calls } = fakeSend([
    { match: 'duckduckgo', respond: () => ddgHtml('https://e.example', 'E', 'q'.repeat(200)) }
  ])
  const out = await runSearchChain({
    query: 'q',
    maxResults: 5,
    preferred: 'auto',
    configs: CONFIGS,
    // Ollama 已额度耗尽 → 应被跳过，直接落 DDG
    health: { ollama: { status: 'quota-exhausted' } },
    send
  })
  assert.equal(out.provider, 'ddg')
  assert.equal(calls.length, 1, '熔断源不再发请求')
  const skipped = out.diagnostics.find((d) => d.provider === 'ollama')
  assert.equal(skipped?.skipped, 'tripped')
  assert.ok(skipped?.hint, '跳过也要给原因')
}

// ---------- 显式指定源失败 → 落 DDG 兜底 ----------

resetSearchHealth()
{
  const { send } = fakeSend([
    { match: 'ollama.com', respond: () => { throw httpError(401, { detail: { error: 'bad key' } }) } },
    { match: 'duckduckgo', respond: () => ddgHtml('https://f.example', 'F', 'r'.repeat(200)) }
  ])
  const out = await runSearchChain({ query: 'q', maxResults: 5, preferred: 'ollama', configs: CONFIGS, health: {}, send })
  assert.equal(out.provider, 'ddg', '显式源失败后落 DDG')
  assert.equal(getHealth('ollama')?.status, 'auth-failed')
}

// ---------- 显式指定某源：不可重试错误（Key 无效）直接熔断并落 DDG 兜底 ----------

resetSearchHealth()
{
  const { send } = fakeSend([
    { match: 'api.tavily.com', respond: () => { throw httpError(401, { error: 'invalid key' }) } },
    { match: 'duckduckgo', respond: () => ddgHtml('https://g.example', 'G', 's'.repeat(200)) }
  ])
  const out = await runSearchChain({
    query: 'q',
    maxResults: 5,
    preferred: 'tavily',
    configs: { tavily: { apiKey: 'bad' } },
    health: {},
    send
  })
  assert.equal(out.provider, 'ddg', '显式指定源失败 → DDG 兜底')
  assert.equal(getHealth('tavily')?.status, 'auth-failed', '401 → Key 无效并熔断')
}
// ---------- Abort 上抛（不重试不换源） ----------

resetSearchHealth()
{
  const send = async () => {
    const err = new Error('canceled')
    err.name = 'CanceledError'
    throw err
  }
  await assert.rejects(
    () => runSearchChain({ query: 'q', maxResults: 5, preferred: 'auto', configs: CONFIGS, health: {}, send }),
    /canceled/
  )
}

// ---------- preferred=none 不发请求 ----------

resetSearchHealth()
{
  const { send, calls } = fakeSend([])
  const out = await runSearchChain({ query: 'q', maxResults: 5, preferred: 'none', configs: CONFIGS, health: {}, send })
  assert.equal(out.results.length, 0)
  assert.equal(calls.length, 0)
}

// ---------- 适配器：请求构造 ----------
}

main()


{
  const spec = ollamaAdapter.buildRequest({
    query: 'hello',
    maxResults: 5,
    config: { apiKey: 'ok-123', baseUrl: 'https://ollama.com' },
    timeoutMs: 1234
  })
  assert.equal(spec.url, 'https://ollama.com/api/web_search')
  assert.equal(spec.headers.Authorization, 'Bearer ok-123')
  assert.deepEqual(spec.body, { query: 'hello', max_results: 5 })
  assert.equal(spec.timeoutMs, 1234, '源级超时由注册表给')

  const ddgSpec = ddgAdapter.buildRequest({
    query: 'a b',
    maxResults: 5,
    config: { baseUrl: 'https://lite.duckduckgo.com' },
    timeoutMs: 8000
  })
  assert.equal(ddgSpec.url, 'https://lite.duckduckgo.com/lite/')
  assert.equal(ddgSpec.body, 'q=a%20b', '表单编码，query 正确转义')
  assert.equal(ddgSpec.headers['Content-Type'], 'application/x-www-form-urlencoded')

  const dSpec = doubaoAdapter.buildRequest({
    query: 'q',
    maxResults: 5,
    config: { apiKey: 'dk', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    timeoutMs: 20_000
  })
  assert.equal(dSpec.url, 'https://ark.cn-beijing.volces.com/api/v3/responses')
  const dBody = dSpec.body as Record<string, unknown>
  assert.deepEqual(dBody.tools, [{ type: 'web_search', max_keyword: 2, limit: 5 }], 'fast 档走联网插件')
  assert.deepEqual(dBody.thinking, { type: 'disabled' }, 'fast 档必须禁思考')
}

// ---------- 豆包：deep 档不得带 thinking（实测会同发必 403） ----------

{
  const spec = doubaoAdapter.buildRequest({
    query: 'q',
    maxResults: 5,
    config: { apiKey: 'dk', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', options: { deep: true } },
    timeoutMs: 20_000
  })
  const body = spec.body as Record<string, unknown>
  assert.deepEqual(body.tools, [{ type: 'web_search', sources: ['doubao'] }])
  assert.equal('thinking' in body, false, 'deep 档带 thinking 会被方舟判 403')
}

// ---------- 适配器：parse 容错 ----------

{
  const ollamaOut = ollamaAdapter.parse(
    { results: [{ title: 'A', url: 'https://a.example', content: 'c'.repeat(200) }, { title: '', url: '', content: '' }] },
    5
  )
  assert.equal(ollamaOut.results.length, 1, '全空条目被过滤')
  assert.equal(ollamaOut.listFound, true)
  assert.equal(ollamaOut.allLowInformation, false)

  assert.deepEqual(ollamaAdapter.parse(null, 5).results, [], 'null 响应不炸')
  assert.equal(ollamaAdapter.parse(null, 5).listFound, false, '拿不到数组 → parse-failed')

  // 豆包：annotations 多路径 + 非 url_citation 忽略
  const doubaoRaw = (summary: string, extra: unknown[] = []) => ({
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: '',
            annotations: [
              { type: 'url_citation', title: 'Z', url: 'https://z.example', summary },
              ...extra
            ]
          }
        ]
      }
    ]
  })
  assert.equal(doubaoAdapter.parse(doubaoRaw('v'.repeat(200)), 5).results.length, 1)
  assert.equal(
    doubaoAdapter.parse(doubaoRaw('w'.repeat(200), [{ type: 'file_citation', file_id: 'f' }]), 5).results.length,
    1,
    '非 url_citation 的 annotation 要忽略'
  )

  // 低信息量：摘要全空 → 用标题兜底 + 标记
  const lowQ = doubaoAdapter.parse(doubaoRaw(''), 5)
  assert.equal(lowQ.allLowInformation, true, '摘要全空 → allLowInformation')
  assert.equal(lowQ.results[0].snippet, 'Z', '用标题兜底')

  // 摘要超长截断
  const longQ = doubaoAdapter.parse(doubaoRaw('x'.repeat(9000)), 5)
  assert.equal(longQ.results[0].snippet.length, 3000)
}

console.log('  ok 编排（成功/0 条/低质量/parse 失败/熔断跳过/显式+兜底/智谱轮换/取消）+ 适配器构造与解析')
// ---------- 适配器：错误分类码表 ----------

{
  // Ollama
  assert.equal(ollamaAdapter.classifyError({ message: 'x' }).kind, 'network', '无 HTTP 状态 = 网络错')
  assert.equal(ollamaAdapter.classifyError({ httpStatus: 401, message: 'x' }).kind, 'auth')
  assert.equal(ollamaAdapter.classifyError({ httpStatus: 429, message: 'x', retryAfterMs: 3000 }).kind, 'rate')
  assert.equal(ollamaAdapter.classifyError({ httpStatus: 402, message: 'x' }).kind, 'quota')
  assert.equal(ollamaAdapter.classifyError({ httpStatus: 500, message: 'x' }).kind, 'network')
  assert.equal(ollamaAdapter.classifyError({ httpStatus: 418, message: 'x' }).kind, 'unknown', '未知码默认可重试')

  // DDG（免 Key：403/5xx 不当鉴权失败）
  assert.equal(ddgAdapter.classifyError({ httpStatus: 429, message: 'x' }).kind, 'rate')
  assert.equal(ddgAdapter.classifyError({ httpStatus: 403, message: 'x' }).kind, 'unknown')
  assert.equal(ddgAdapter.classifyError({ message: 'timeout' }).kind, 'network')

  // 豆包 / 方舟业务码（完整码表见 tests/doubaoProvider.test.ts，这里只验最关键的两条）
  const mk = (status: number, code: string, message = 'x') => ({
    httpStatus: status,
    body: { error: { code, message } },
    message
  })
  const denied = doubaoAdapter.classifyError(mk(403, 'AccessDenied'))
  assert.equal(denied.kind, 'param', '搜索组件未开通 → 不可重试')
  assert.ok(denied.hint.includes('开通'), 'hint 要指向「去控制台开通」')
  assert.equal(doubaoAdapter.classifyError(mk(404, 'ModelNotOpen')).kind, 'param', '模型未开通')
  assert.equal(doubaoAdapter.classifyError(mk(429, 'RateLimitExceeded')).kind, 'rate', '限流可重试')
  assert.equal(doubaoAdapter.classifyError({ message: 'ENOTFOUND' }).kind, 'network')
}

// ---------- 公共工具：多候选路径 ----------

{
  assert.deepEqual(pickArrayFound({ a: { b: [1, 2] } }, [['a', 'b']]).list, [1, 2])
  assert.equal(pickArrayFound({ a: { b: [1] } }, [['x'], ['a', 'b']]).found, true, '第二候选命中')
  const miss = pickArrayFound({ a: 1 }, [['results'], ['data']])
  assert.equal(miss.found, false, '全不命中 → found=false（与「空数组」区分）')
  assert.equal(pickArrayFound({ results: [] }, [['results']]).found, true, '命中空数组 → found=true')
}

console.log('  ok 错误分类码表（豆包方舟码 / Ollama / DDG）+ 多候选路径工具')
// ANCHOR
