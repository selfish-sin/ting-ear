/** DDG 适配器：HTML 表单、免 Key */
/**
 * DuckDuckGo 适配器（`POST {baseUrl}/lite/`，HTML 表单，免 Key）。
 *
 * 注意：DDG 的属性引号与顺序不稳定（单双引号混用、class 可能出现在 href 之后），
 * 所以按标签级提取：先抓全部 `<a>`/`<td>` 再按 class 过滤。
 * lite 端点部分网络不可达 → 超时快速失败，由编排层换源。
 */
import { SearchChannelError } from '../errors'
import { classifyUrlType } from '../shared'
import type { WebSearchResult } from '../../ai/web-search-service'
import type { AdapterCallContext, AdapterFailure, SearchProviderAdapter } from '../types'

/** 解析 DDG lite HTML（纯函数，供单测覆盖） */
export function parseDdgLite(html: string, max: number): WebSearchResult[] {
  const results: WebSearchResult[] = []
  const links: Array<{ url: string; title: string }> = []
  const linkTagRegex = /<a\b[^>]*>[\s\S]*?<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = linkTagRegex.exec(html)) !== null) {
    const tag = m[0]
    if (!/class\s*=\s*["']?result-link/i.test(tag)) continue
    const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag)
    const url = hrefM?.[1] ? cleanHtml(hrefM[1]) : ''
    const title = cleanHtml(tag.replace(/^<a\b[^>]*>/, '').replace(/<\/a>$/i, ''))
    links.push({ url, title })
  }

  const snippets: string[] = []
  const snippetTagRegex = /<td\b[^>]*>[\s\S]*?<\/td>/gi
  while ((m = snippetTagRegex.exec(html)) !== null) {
    const tag = m[0]
    if (!/class\s*=\s*["']?result-snippet/i.test(tag)) continue
    snippets.push(cleanHtml(tag))
  }

  for (let i = 0; i < links.length && results.length < max; i++) {
    const link = links[i]
    if (!link.url || link.url.includes('duckduckgo.com')) continue
    results.push({
      title: link.title || link.url,
      url: decodeDdgHref(link.url),
      snippet: snippets[i] || ''
    })
  }
  return results
}

/** DDG lite 结果可能是本地跳转 `/l/?uddg=<真实URL>`，解码出真实地址 */
function decodeDdgHref(href: string): string {
  const trimmed = href.trim()
  const uddg = /[?&]uddg=([^&]+)/i.exec(trimmed)
  if (uddg?.[1]) {
    try {
      const decoded = decodeURIComponent(uddg[1])
      if (/^https?:\/\//i.test(decoded)) return decoded
    } catch {
      /* 非法编码保持原样 */
    }
  }
  return trimmed
}

function cleanHtml(s: string): string {
  return s
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim()
}
export const ddgAdapter: SearchProviderAdapter = {
  id: 'ddg',
  requiresKey: false,

  buildRequest(ctx: AdapterCallContext) {
    return {
      url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/lite/`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      // 表单编码：body 是字符串，chain 不会给它套 JSON
      body: `q=${encodeURIComponent(ctx.query)}`,
      timeoutMs: ctx.timeoutMs
    }
  },

  parse(raw, maxResults) {
    const html = typeof raw === 'string' ? raw : ''
    const results = parseDdgLite(html, maxResults).map((r) => ({
      ...r,
      provider: 'ddg' as const,
      sourceType: classifyUrlType(r.url) || '网页'
    }))
    return { results, allLowInformation: results.length > 0 && results.every((r) => !r.snippet) }
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, message } = failure
    if (httpStatus === 429) {
      return new SearchChannelError({
        provider: 'ddg',
        kind: 'rate',
        message,
        httpStatus,
        code: '429',
        retryAfterMs: failure.retryAfterMs,
        hint: 'DuckDuckGo 限流，稍后自动重试'
      })
    }
    // 免 Key 源：403/5xx 多为网络侧问题，一律按可重试处理（不误熔断）
    return new SearchChannelError({
      provider: 'ddg',
      kind: httpStatus === undefined ? 'network' : 'unknown',
      message,
      httpStatus,
      code: httpStatus === undefined ? undefined : String(httpStatus)
    })
  }
}
