/**
 * 豆包搜索适配器单测。
 *
 * 重点回归两件「写出来像优化、实际会让线上崩」的事：
 * 1. deep 档**绝不能**带 `thinking`（方舟必 403）——有人回头想给 deep 也加禁思考时，这里会拦下
 * 2. `annotations` 必须按 url 去重——实测同一引用会返回两份，不去重会双倍占上下文预算
 */
import assert from 'node:assert/strict'
import { doubaoAdapter, DOUBAO_DEFAULT_MODEL } from '../electron/services/search/providers/doubao'
import type { AdapterCallContext, AdapterFailure } from '../electron/services/search/types'

function ctx(options: Record<string, unknown> = {}, maxResults = 5): AdapterCallContext {
  return {
    query: '2026年10月 大模型 新闻',
    maxResults,
    config: {
      apiKey: 'ark-test-key',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/',
      options
    },
    timeoutMs: 20_000
  }
}

// === buildRequest：默认（fast）形态 ===
{
  const spec = doubaoAdapter.buildRequest(ctx())
  assert.equal(spec.method, 'POST')
  assert.equal(spec.url, 'https://ark.cn-beijing.volces.com/api/v3/responses', '尾部斜杠必须剥掉')
  assert.equal(spec.headers?.Authorization, 'Bearer ark-test-key')
  const body = spec.body as Record<string, unknown>
  assert.equal(body.model, DOUBAO_DEFAULT_MODEL)
  assert.equal(body.stream, false)
  const tools = body.tools as Array<Record<string, unknown>>
  assert.equal(tools.length, 1)
  assert.equal(tools[0].type, 'web_search')
  assert.equal(tools[0].sources, undefined, 'fast 档不带 sources')
  assert.deepEqual(body.thinking, { type: 'disabled' }, 'fast 档必须禁思考（实测 41s → 7.6s）')
  assert.equal(body.max_output_tokens, 2048)
  // limit/max_keyword 只对插件形态生效（Custom 版官方明文忽略）；单次搜索上限 20 条
  assert.equal(tools[0].max_keyword, 2, '限制一轮搜索的关键词数（控制调用频次）')
  assert.equal(tools[0].limit, 5, 'limit 随 maxResults 下发（官方：单次搜索最多 20 条）')
  const input = body.input as Array<{ content: Array<{ text: string }> }>
  assert.ok(input[0].content[0].text.includes('2026年10月 大模型 新闻'), '查询词必须进提示词')
  assert.ok(input[0].content[0].text.includes('最多 5 条'), '条数要写进提示词（否则模型自由发挥）')
}

// === buildRequest：deep 档不得带 thinking ===
{
  const spec = doubaoAdapter.buildRequest(ctx({ deep: true }))
  const body = spec.body as Record<string, unknown>
  const tools = body.tools as Array<Record<string, unknown>>
  assert.deepEqual(tools[0].sources, ['doubao'], 'deep 档必须走 sources:["doubao"]')
  assert.equal(
    'thinking' in body,
    false,
    'deep 档下发 sources 后再带 thinking:{type:"disabled"} 会被方舟判 403（实测三次稳定失败）'
  )
  assert.equal('max_output_tokens' in body, false, 'deep 档不压输出长度')
  // Custom 版会忽略 limit/max_keyword，所以不必下发（下发也无害，但不发更干净）
  assert.equal('limit' in tools[0], false, 'Custom 版不支持 limit，不下发')
  assert.equal('max_keyword' in tools[0], false, 'Custom 版不支持 max_keyword，不下发')
}

// === buildRequest：limit 钳制在 1~20（官方：单次搜索最多返回 20 条） ===
{
  const spec = doubaoAdapter.buildRequest(ctx({}, 50))
  const tools = spec.body as Record<string, unknown>
  const tool = (tools.tools as Array<Record<string, unknown>>)[0]
  assert.equal(tool.limit, 20, 'maxResults 超过单次搜索上限时钳到 20')
}

// === buildRequest：模型可被设置覆盖 ===
{
  const spec = doubaoAdapter.buildRequest(ctx({ model: 'doubao-seed-2-1-pro-260915' }))
  assert.equal((spec.body as Record<string, unknown>).model, 'doubao-seed-2-1-pro-260915')
}

/** 造一份与实测同形的响应体（annotations 里故意放一条完全重复的 url） */
function realShape(): unknown {
  const citation = {
    type: 'url_citation',
    title: '发布说明 | OpenAI',
    url: 'https://openai.com/zh-Hans-CN/products/release-notes/',
    logo_url: 'https://example.com/logo.jpeg',
    site_name: 'OpenAI',
    publish_time: '2026年10月15日 00:00:00(CST) 星期四',
    summary: '这是摘要内容，至少要超过 LOW_INFO_THRESHOLD 的长度才算有信息量。'.repeat(4)
  }
  return {
    id: 'resp_1',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'web_search_call', action: { query: 'x', type: 'search' } },
      { type: 'message', content: [{ type: 'output_text', text: '略', annotations: [citation, { ...citation }] }] }
    ],
    usage: {
      input_tokens: 4485,
      output_tokens: 342,
      tool_usage: { web_search: 2 },
      tool_usage_details: { web_search: { search_engine: 2 } }
    }
  }
}

// === parse：映射 + 去重 ===
{
  const out = doubaoAdapter.parse(realShape(), 5)
  assert.equal(out.results.length, 1, '同 url 的重复引用必须去重')
  assert.equal(out.listFound, true)
  assert.equal(out.results[0].title, '发布说明 | OpenAI')
  assert.equal(out.results[0].url, 'https://openai.com/zh-Hans-CN/products/release-notes/')
  assert.equal(out.results[0].provider, 'doubao')
  assert.ok(out.results[0].snippet.includes('OpenAI'), 'site_name 要拼进摘要')
  assert.ok(out.results[0].snippet.includes('2026年10月15日'), 'publish_time 要拼进摘要')
  assert.notEqual(out.allLowInformation, true, '有摘要就不算低信息量')
}

// === parse：maxResults 截断 ===
{
  const raw = {
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: '',
            annotations: Array.from({ length: 6 }, (_, i) => ({
              type: 'url_citation',
              title: `标题${i}`,
              url: `https://example.com/${i}`,
              summary: '内容'.repeat(100)
            }))
          }
        ]
      }
    ]
  }
  assert.equal(doubaoAdapter.parse(raw, 2).results.length, 2, '按 maxResults 硬截断')
}

// === parse：结构缺失的两种语义 ===
{
  assert.equal(doubaoAdapter.parse({}, 5).listFound, false, '完全没有 output → parse-failed')
  const noMessage = { output: [{ type: 'web_search_call' }] }
  const out = doubaoAdapter.parse(noMessage, 5)
  assert.equal(out.listFound, true, '有 output 但没回答 = 模型没搜到源，按 empty 不熔断')
  assert.equal(out.results.length, 0)
}

// === parse：非 url_citation 的 annotation 要忽略 ===
{
  const raw = {
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: '',
            annotations: [{ type: 'file_citation', file_id: 'f-1' }]
          }
        ]
      }
    ]
  }
  assert.equal(doubaoAdapter.parse(raw, 5).results.length, 0)
}

// === creditsUsed ===
{
  assert.equal(doubaoAdapter.parseCreditsUsed?.(realShape()), 2, '优先取 usage.tool_usage.web_search')
  const onlyDetail = {
    usage: { tool_usage_details: { web_search: { search_engine: 3 } } }
  }
  assert.equal(doubaoAdapter.parseCreditsUsed?.(onlyDetail), 3, '回退到明细求和')
  assert.equal(doubaoAdapter.parseCreditsUsed?.({}), undefined, '没有 usage 不造数')
}

// === classifyError：错误码全表 ===
function failure(partial: Partial<AdapterFailure>): AdapterFailure {
  return { body: undefined, message: 'HTTP error', ...partial }
}

{
  const cases: Array<[Partial<AdapterFailure>, string, string]> = [
    [failure({ httpStatus: 401, body: { error: { code: 'AuthenticationError' } } }), 'auth', 'Key 无效'],
    [
      failure({ httpStatus: 403, body: { error: { code: 'AccessDenied', message: 'web search' } } }),
      'param',
      '组件未开通'
    ],
    [failure({ httpStatus: 404, body: { error: { code: 'ToolNotOpen' } } }), 'param', '组件未开通'],
    [failure({ httpStatus: 404, body: { error: { code: 'ModelNotOpen' } } }), 'param', '模型'],
    [
      failure({ httpStatus: 404, body: { error: { code: 'InvalidEndpointOrModel.NotFound' } } }),
      'param',
      '模型'
    ],
    [failure({ httpStatus: 403, body: { error: { code: 'AccountOverdueError' } } }), 'quota', '欠费'],
    [failure({ httpStatus: 429, body: { error: { code: 'QuotaExceeded' } } }), 'quota', '额度'],
    [failure({ httpStatus: 429, body: { error: { code: 'RateLimitExceeded' } } }), 'rate', '限流'],
    [failure({ httpStatus: 429, body: { error: { code: 'ServerOverloaded' } } }), 'rate', '限流'],
    [failure({ httpStatus: 500, body: { error: { code: 'InternalServiceError' } } }), 'network', '服务端'],
    [failure({ httpStatus: undefined, message: 'socket hang up' }), 'network', '方舟']
  ]
  for (const [input, kind, keyword] of cases) {
    const err = doubaoAdapter.classifyError(input)
    assert.equal(err.kind, kind, `${input.httpStatus}/${JSON.stringify(input.body)} → ${kind}`)
    assert.ok(err.hint.includes(keyword), `处置建议要能看懂：${err.hint}`)
    assert.equal(err.provider, 'doubao')
  }
}

console.log('[doubaoProvider] 全部断言通过')
