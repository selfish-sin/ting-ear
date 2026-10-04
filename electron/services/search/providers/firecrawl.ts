/**
 * Firecrawl 搜索适配器（`POST {baseUrl}/v2/search`）。
 *
 * 事实依据（官方文档 + 本机 Key 实测 2026-10）：
 * - 免费 1000 credits/月（免卡）；**Search = 2 credits / 10 条**（limit=3 实测也记 2）
 * - 限速 10 次/分、2 并发（免费层）
 * - **可免 Key 使用**（限速更低）→ 注册表 `worksWithoutKey: true`
 * - 错误码：**`402` Insufficient credits**（区别于 Tavily 的 432）/ `401` / `429`（带 Retry-After）
 * - 响应 `{success, data:{web:[{url,title,description,position}], news, images}, creditsUsed, id}`
 * - `country:'CN'` 地区定向实测有效（返回中国站点）
 * - ⚠️ `scrapeOptions` 会**按页额外计费**（1 credit/页，JSON 格式再 +4/页），
 *   所以默认不抓正文，只用 `description`（实测仅 80~500 字符）
 */
import { SearchChannelError } from '../errors'
import { mapEntries, pickNumber } from '../shared'
import type { AdapterCallContext, AdapterFailure, SearchProviderAdapter } from '../types'

export const firecrawlAdapter: SearchProviderAdapter = {
  id: 'firecrawl',
  requiresKey: false,

  buildRequest(ctx: AdapterCallContext) {
    const maxResults = Math.min(Math.max(1, ctx.maxResults), 20)
    // 抓正文是**显式开关**（成本敏感）：开启才带 scrapeOptions
    const scrape = ctx.config.options?.scrape === true
    return {
      url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/v2/search`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // 免 Key 时不带 Authorization（服务端走低限速档）
        ...(ctx.config.apiKey ? { Authorization: `Bearer ${ctx.config.apiKey}` } : {})
      },
      body: {
        query: ctx.query,
        limit: maxResults,
        // 地区定向：默认中国区（实测中文命中更好）；可用 options.country 覆盖
        country: (ctx.config.options?.country as string) || 'CN',
        sources: [{ type: 'web' }],
        ...(scrape ? { scrapeOptions: { formats: ['markdown'], onlyMainContent: true } } : {})
      },
      timeoutMs: ctx.timeoutMs
    }
  },

  parse(raw, maxResults) {
    return mapEntries({
      raw,
      maxResults,
      // 抓正文时正文在 markdown，否则只有 description
      listPaths: [['data', 'web'], ['data'], ['results'], ['items']],
      provider: 'firecrawl',
      fields: {
        title: [['title']],
        url: [['url']],
        snippet: [['markdown'], ['description'], ['snippet']]
      }
    })
  },

  parseCreditsUsed(raw) {
    return pickNumber(raw, [['creditsUsed']])
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, message, retryAfterMs } = failure
    if (httpStatus === undefined) {
      return new SearchChannelError({ provider: 'firecrawl', kind: 'network', message })
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new SearchChannelError({
        provider: 'firecrawl',
        kind: 'auth',
        message,
        httpStatus,
        code: String(httpStatus),
        hint: 'Firecrawl API Key 无效，请到 firecrawl.dev 重新复制'
      })
    }
    if (httpStatus === 402) {
      return new SearchChannelError({
        provider: 'firecrawl',
        kind: 'quota',
        message,
        httpStatus,
        code: '402',
        hint: 'Firecrawl 免费额度已用完（每月刷新 1000 credits），或升级 Hobby'
      })
    }
    if (httpStatus === 429) {
      return new SearchChannelError({
        provider: 'firecrawl',
        kind: 'rate',
        message,
        httpStatus,
        code: '429',
        retryAfterMs,
        hint: 'Firecrawl 限流（免费层 10 次/分），稍后自动重试'
      })
    }
    if (httpStatus >= 500) {
      return new SearchChannelError({
        provider: 'firecrawl',
        kind: 'network',
        message,
        httpStatus,
        code: String(httpStatus),
        hint: 'Firecrawl 服务端异常，稍后自动重试'
      })
    }
    return new SearchChannelError({
      provider: 'firecrawl',
      kind: 'unknown',
      message,
      httpStatus,
      code: String(httpStatus)
    })
  }
}
