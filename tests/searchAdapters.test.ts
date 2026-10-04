import assert from 'node:assert/strict'
import { tavilyAdapter } from '../electron/services/search/providers/tavily'
import { firecrawlAdapter } from '../electron/services/search/providers/firecrawl'

console.log('\nsearch adapters: tavily + firecrawl（样本取自 2026-10-04 本机实测响应）')

// ---------- Tavily：请求构造 ----------

{
  const spec = tavilyAdapter.buildRequest({
    query: '新能源汽车 市场 2026',
    maxResults: 5,
    config: { apiKey: 'tvly-x', baseUrl: 'https://api.tavily.com' },
    timeoutMs: 10_000
  })
  assert.equal(spec.url, 'https://api.tavily.com/search')
  assert.equal(spec.method, 'POST')
  assert.equal(spec.headers.Authorization, 'Bearer tvly-x')
  const body = spec.body as Record<string, unknown>
  assert.equal(body.search_depth, 'basic', '固定 basic（1 credit），不用 advanced')
  assert.equal(body.max_results, 5)
  assert.equal(body.include_answer, false, '不要 LLM 总结（aux 引擎已做，避免重复耗 credit）')
  assert.equal(body.include_usage, true, '回传额度消耗供诊断')
  assert.equal(body.query, '新能源汽车 市场 2026', '中文原样透传（不转义）')
}

{
  const capped = tavilyAdapter.buildRequest({
    query: 'q',
    maxResults: 99,
    config: { apiKey: 'k', baseUrl: 'https://api.tavily.com' },
    timeoutMs: 1000
  })
  assert.equal((capped.body as Record<string, unknown>).max_results, 20, '官方上限 20')
}

// ---------- Tavily：解析实测响应 ----------

const TAVILY_SAMPLE = {
  query: '新能源汽车 市场 2026',
  results: [
    {
      url: 'http://finance.people.com.cn/n1/2026/0701/c1004-40751514.html',
      title: '2026年6月份市场运行情况',
      content: 'x'.repeat(922),
      score: 0.9037116,
      raw_content: null,
      id: '2ba04e-00'
    },
    { url: 'https://www.questmobile.com.cn/x', title: 'QuestMobile 报告', content: 'y'.repeat(3430), score: 0.91 },
    // 脏数据：全空，应被过滤
    { url: '', title: '', content: '' }
  ],
  response_time: 1.23,
  usage: { credits: 1 }
}

{
  const out = tavilyAdapter.parse(TAVILY_SAMPLE, 5)
  assert.equal(out.results.length, 2, '脏条目被过滤')
  assert.equal(out.listFound, true)
  assert.equal(out.allLowInformation, false)
  assert.equal(out.results[0].provider, 'tavily')
  assert.equal(out.results[0].title, '2026年6月份市场运行情况')
  assert.equal(out.results[0].snippet.length, 922)
  assert.equal(out.results[0].sourceType, '权威新闻', 'people.com.cn → 权威新闻')
  assert.equal(tavilyAdapter.parseCreditsUsed(TAVILY_SAMPLE), 1, 'usage.credits 回传')

  // 条数截断
  assert.equal(tavilyAdapter.parse(TAVILY_SAMPLE, 1).results.length, 1)
  // 内容超长截断
  const long = tavilyAdapter.parse(
    { results: [{ url: 'https://x.example', title: 'L', content: 'z'.repeat(5000) }] },
    5
  )
  assert.equal(long.results[0].snippet.length, 3000)
  // 结构不符
  assert.equal(tavilyAdapter.parse({ oops: 1 }, 5).listFound, false)
  assert.deepEqual(tavilyAdapter.parse(null, 5).results, [])
}

// ---------- Tavily：错误分类（码表实测确认） ----------

{
  const mk = (httpStatus: number, retryAfterMs?: number) => ({
    httpStatus,
    body: { detail: { error: 'msg' } },
    message: `HTTP ${httpStatus}`,
    retryAfterMs
  })
  assert.equal(tavilyAdapter.classifyError({ message: 'timeout' }).kind, 'network', '无状态码 = 网络错')
  assert.equal(tavilyAdapter.classifyError(mk(401)).kind, 'auth')
  assert.equal(tavilyAdapter.classifyError(mk(403)).kind, 'auth')
  const quota = tavilyAdapter.classifyError(mk(432))
  assert.equal(quota.kind, 'quota', '432 额度耗尽')
  assert.ok(quota.hint.includes('每月 1 日'), 'hint 写明重置日')
  assert.equal(tavilyAdapter.classifyError(mk(433)).kind, 'quota', '433 PayGo 超限')
  const rate = tavilyAdapter.classifyError(mk(429, 30_000))
  assert.equal(rate.kind, 'rate')
  assert.equal(rate.retryAfterMs, 30_000, '429 带 Retry-After → 不熔断，退避')
  assert.equal(tavilyAdapter.classifyError(mk(400)).kind, 'param', '400 请求构造错 → 不可重试')
  assert.equal(tavilyAdapter.classifyError(mk(500)).kind, 'network')
  assert.equal(tavilyAdapter.classifyError(mk(418)).kind, 'unknown', '未识别的 4xx 仍默认可重试')
}

// ---------- Firecrawl：请求构造 ----------

{
  const spec = firecrawlAdapter.buildRequest({
    query: '新能源汽车 市场 2026',
    maxResults: 5,
    config: { apiKey: 'fc-x', baseUrl: 'https://api.firecrawl.dev' },
    timeoutMs: 20_000
  })
  assert.equal(spec.url, 'https://api.firecrawl.dev/v2/search')
  assert.equal(spec.headers.Authorization, 'Bearer fc-x')
  const body = spec.body as Record<string, unknown>
  assert.equal(body.limit, 5)
  assert.equal(body.country, 'CN', '默认中国区定向（实测中文更好）')
  assert.equal(body.scrapeOptions, undefined, '默认不抓正文（成本护栏）')
  assert.deepEqual(body.sources, [{ type: 'web' }])
}

{
  // 免 Key：不带 Authorization（服务端走低限速档）
  const noKey = firecrawlAdapter.buildRequest({
    query: 'q',
    maxResults: 3,
    config: { baseUrl: 'https://api.firecrawl.dev' },
    timeoutMs: 20_000
  })
  assert.equal(noKey.headers.Authorization, undefined, '免 Key 时不发 Authorization')
  assert.equal(firecrawlAdapter.requiresKey, false, 'Firecrawl 声明为可免 Key 源')
}

{
  // 抓正文开关：开启才带 scrapeOptions（按页计费，必须显式）
  const withScrape = firecrawlAdapter.buildRequest({
    query: 'q',
    maxResults: 3,
    config: { apiKey: 'k', baseUrl: 'https://api.firecrawl.dev', options: { scrape: true } },
    timeoutMs: 20_000
  })
  assert.ok((withScrape.body as Record<string, unknown>).scrapeOptions, '开启后带 scrapeOptions')
}

// ---------- Firecrawl：解析实测响应 ----------

const FIRECRAWL_SAMPLE = {
  success: true,
  data: {
    web: [
      { url: 'https://www.questmobile.com.cn/a', title: 'QuestMobile 盘点', description: 'd'.repeat(485), position: 2 },
      { url: 'https://xueqiu.com/1', title: '市场展望', description: 's'.repeat(84), position: 3 }
    ]
  },
  creditsUsed: 2,
  id: '01a10716-b2b0-719c-8d0a-17e6311a61ef'
}

{
  const out = firecrawlAdapter.parse(FIRECRAWL_SAMPLE, 5)
  assert.equal(out.results.length, 2)
  assert.equal(out.listFound, true)
  assert.equal(out.results[0].provider, 'firecrawl')
  assert.equal(out.results[0].snippet.length, 485)
  assert.equal(firecrawlAdapter.parseCreditsUsed(FIRECRAWL_SAMPLE), 2, 'creditsUsed 回传（2 credits/10 条）')
  assert.equal(firecrawlAdapter.parse({ success: true, data: {} }, 5).listFound, false, '无 web 数组 → parse-failed')

  // 抓正文模式下正文在 markdown
  const scraped = firecrawlAdapter.parse(
    { success: true, data: { web: [{ url: 'https://a.example', title: 'A', markdown: 'm'.repeat(2000) }] }, creditsUsed: 12 },
    5
  )
  assert.equal(scraped.results[0].snippet.length, 2000, 'markdown 优先于 description')
  assert.equal(scraped.allLowInformation, false)
}

// ---------- Firecrawl：错误分类 ----------

{
  const mk = (httpStatus: number, retryAfterMs?: number) => ({
    httpStatus,
    body: { detail: { error: 'msg' } },
    message: `HTTP ${httpStatus}`,
    retryAfterMs
  })
  assert.equal(firecrawlAdapter.classifyError({ message: 'timeout' }).kind, 'network')
  assert.equal(firecrawlAdapter.classifyError(mk(401)).kind, 'auth')
  const quota = firecrawlAdapter.classifyError(mk(402))
  assert.equal(quota.kind, 'quota', '402 = Insufficient credits（与 Tavily 432 不同码）')
  assert.ok(quota.hint.includes('1000 credits'), 'hint 写明免费额度')
  const rate = firecrawlAdapter.classifyError(mk(429, 10_000))
  assert.equal(rate.kind, 'rate')
  assert.equal(rate.retryAfterMs, 10_000)
  assert.equal(firecrawlAdapter.classifyError(mk(503)).kind, 'network')
  assert.equal(firecrawlAdapter.classifyError(mk(418)).kind, 'unknown', '未知码默认可重试')
}

console.log('  ok Tavily / Firecrawl：请求构造 + 实测样本解析 + 错误码表')
// ANCHOR
