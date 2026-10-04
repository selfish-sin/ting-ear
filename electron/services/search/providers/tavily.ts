/**
 * Tavily 搜索适配器（`POST {baseUrl}/search`）。
 *
 * 事实依据（官方文档 + 本机 Key 实测 2026-10）：
 * - 免费 1000 credits/月（每月 1 日重置，免卡）；`search_depth: 'basic'` = **1 credit/次**
 *   （一次最多 10 条）→ 固定 basic，`advanced` 双倍 credit 不开放
 * - 鉴权 `Authorization: Bearer tvly-…`；错误码 `432` 额度耗尽 / `433` PayGo 超限 /
 *   `401` Key 无效 / `429` 限流（带 `Retry-After`）
 * - 响应 `{query, results:[{url,title,content,score,raw_content,id}], response_time, usage}`
 * - **中文实测优秀**（人民网/QuestMobile/MarkLines，score 0.89~0.91，content 900~3400 字符）
 *   → auto 链排第一
 */
import { SearchChannelError } from '../errors'
import { mapEntries, pickNumber } from '../shared'
import type { AdapterCallContext, AdapterFailure, SearchProviderAdapter } from '../types'

export const tavilyAdapter: SearchProviderAdapter = {
  id: 'tavily',
  requiresKey: true,

  buildRequest(ctx: AdapterCallContext) {
    const maxResults = Math.min(Math.max(1, ctx.maxResults), 20)
    return {
      url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/search`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.config.apiKey || ''}`
      },
      body: {
        query: ctx.query,
        // 固定 basic：1 credit。advanced（2 credits）质量提升有限，不开放
        search_depth: 'basic',
        max_results: maxResults,
        // 只要结构化结果，不要 LLM 总结（综合已由 aux 引擎做，重复且耗 credit）
        include_answer: false,
        // 回传额度消耗，供诊断日志显示「这次花了多少」
        include_usage: true
      },
      timeoutMs: ctx.timeoutMs
    }
  },

  parse(raw, maxResults) {
    return mapEntries({
      raw,
      maxResults,
      listPaths: [['results']],
      provider: 'tavily',
      fields: {
        title: [['title']],
        url: [['url']],
        // Tavily 的正文在 content
        snippet: [['content'], ['raw_content'], ['snippet']]
      }
    })
  },

  parseCreditsUsed(raw) {
    return pickNumber(raw, [['usage', 'credits']])
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, message, retryAfterMs } = failure
    if (httpStatus === undefined) {
      return new SearchChannelError({ provider: 'tavily', kind: 'network', message })
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new SearchChannelError({
        provider: 'tavily',
        kind: 'auth',
        message,
        httpStatus,
        code: String(httpStatus),
        hint: 'Tavily API Key 无效，请到 app.tavily.com 重新复制'
      })
    }
    if (httpStatus === 432 || httpStatus === 433) {
      return new SearchChannelError({
        provider: 'tavily',
        kind: 'quota',
        message,
        httpStatus,
        code: String(httpStatus),
        hint:
          httpStatus === 432
            ? 'Tavily 免费额度已用完（每月 1 日重置），或到 app.tavily.com 升级'
            : 'Tavily 按量付费上限已用完，请检查控制台账单设置'
      })
    }
    if (httpStatus === 429) {
      return new SearchChannelError({
        provider: 'tavily',
        kind: 'rate',
        message,
        httpStatus,
        code: '429',
        retryAfterMs,
        hint: 'Tavily 限流，稍后自动重试'
      })
    }
    // 只把「明确的请求构造问题」判为 param；其余未识别码保持可重试（全局原则）
    if (httpStatus === 400 || httpStatus === 422) {
      return new SearchChannelError({
        provider: 'tavily',
        kind: 'param',
        message,
        httpStatus,
        code: String(httpStatus),
        hint: `Tavily 拒绝了本次请求（${httpStatus}），检查查询词或接口地址`
      })
    }
    return new SearchChannelError({
      provider: 'tavily',
      kind: httpStatus >= 500 ? 'network' : 'unknown',
      message,
      httpStatus,
      code: String(httpStatus)
    })
  }
}

// ANCHOR
