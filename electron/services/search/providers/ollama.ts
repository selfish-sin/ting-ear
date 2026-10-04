/**
 * Ollama Cloud 搜索适配器（`POST {baseUrl}/api/web_search`）。
 * 结构与旧实现一致，仅把「构造请求 / 解析 / 分类」三件事收进适配器契约。
 */
import { SearchChannelError } from '../errors'
import { mapEntries } from '../shared'
import type { AdapterCallContext, AdapterFailure, SearchProviderAdapter } from '../types'

export const ollamaAdapter: SearchProviderAdapter = {
  id: 'ollama',
  requiresKey: true,

  buildRequest(ctx: AdapterCallContext) {
    return {
      url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/api/web_search`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.config.apiKey || ''}`
      },
      body: {
        query: ctx.query,
        max_results: Math.min(Math.max(1, ctx.maxResults), 10)
      },
      timeoutMs: ctx.timeoutMs
    }
  },

  parse(raw, maxResults) {
    return mapEntries({
      raw,
      maxResults,
      listPaths: [['results']],
      provider: 'ollama',
      fields: {
        title: [['title']],
        url: [['url']],
        // Ollama 用 content，退回旧字段名 snippet
        snippet: [['content'], ['snippet']]
      }
    })
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, message } = failure
    // 无 HTTP 状态 = 网络层问题（DNS/超时/连接拒绝）
    if (httpStatus === undefined) {
      return new SearchChannelError({ provider: 'ollama', kind: 'network', message })
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new SearchChannelError({
        provider: 'ollama',
        kind: 'auth',
        message,
        httpStatus,
        code: String(httpStatus),
        hint: 'Ollama API Key 无效，请到 ollama.com/settings/keys 重新复制'
      })
    }
    if (httpStatus === 402 || httpStatus === 429) {
      return new SearchChannelError({
        provider: 'ollama',
        kind: httpStatus === 429 ? 'rate' : 'quota',
        message,
        httpStatus,
        code: String(httpStatus),
        retryAfterMs: failure.retryAfterMs,
        hint:
          httpStatus === 429
            ? 'Ollama 限流，稍后自动重试'
            : 'Ollama 账户额度不足，请到 ollama.com 检查订阅'
      })
    }
    // 5xx 与未知状态都按可重试处理（宁可多等一次，不误熔断）
    return new SearchChannelError({
      provider: 'ollama',
      kind: httpStatus >= 500 ? 'network' : 'unknown',
      message,
      httpStatus,
      code: String(httpStatus)
    })
  }
}
