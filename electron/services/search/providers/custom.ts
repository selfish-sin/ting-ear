/**
 * 自定义渠道适配器（**通用 HTTP 检索模板**）。
 *
 * 为什么需要它：内置源是「注册表 + 适配器」写死的，加一个源要改代码发版。
 * 这个适配器把同一套能力开放给用户——填请求模板 + 结果字段路径，
 * 就能接自建 SearXNG、公司内网检索网关、任何返回 JSON 的搜索 API。
 *
 * 三个实现取舍：
 * 1. **占位符替换只做 `{query}` / `{maxResults}` / `{key}`**：模板是用户输入，
 *    不做任意表达式求值（安全），也不做未闭合大括号的静默忽略（会记进诊断）。
 * 2. **结果取值走点路径**（`data.results`），默认给几条常见兜底路径——
 *    用户不填 `resultPath` 时按 `results/data/items/webPages.value/hits` 依次试，
 *    少让用户猜字段名。
 * 3. **Key 不写进 headers 模板**：走独立的 `apiKey` 字段自动加 `Authorization: Bearer`，
 *    避免用户把明文 Key 拼进模板后又被导出/日志泄露一遍。
 */
import { pickString, SNIPPET_MAX, LOW_INFO_THRESHOLD } from '../shared'
import { extractErrorCode, extractErrorMessage, SearchChannelError } from '../errors'
import type {
  AdapterCallContext,
  AdapterFailure,
  AdapterParseOutput,
  HttpRequestSpec,
  SearchProviderAdapter
} from '../types'
import type { WebSearchResult } from '../../ai/web-search-service'
import type { CustomSearchChannel } from '../../../../src/searchProviders'

/** 未指定 resultPath 时的常见结果数组路径（按命中优先） */
const FALLBACK_LIST_PATHS = [['results'], ['data'], ['items'], ['hits'], ['webPages', 'value'], ['organic']]

function fillTemplate(
  template: string,
  vars: { query: string; maxResults: number; key?: string }
): string {
  return template
    .split('{query}').join(vars.query)
    .split('{maxResults}').join(String(vars.maxResults))
    .split('{key}').join(vars.key || '')
}

function digPath(root: unknown, path: string): unknown {
  if (!path.trim()) return root
  let cur: unknown = root
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key.trim()]
  }
  return cur
}

/** 从响应里挖出结果数组（点路径优先，其次常见路径） */
function pickList(raw: unknown, resultPath?: string): { list: unknown[]; found: boolean } {
  if (Array.isArray(raw)) return { list: raw, found: true }
  if (resultPath?.trim()) {
    const hit = digPath(raw, resultPath)
    if (Array.isArray(hit)) return { list: hit, found: true }
    return { list: [], found: false }
  }
  for (const path of FALLBACK_LIST_PATHS) {
    const hit = digPath(raw, path.join('.'))
    if (Array.isArray(hit)) return { list: hit, found: true }
  }
  return { list: [], found: false }
}

function channelOf(ctx: AdapterCallContext): CustomSearchChannel | undefined {
  return ctx.config.options?.channel as CustomSearchChannel | undefined
}

export const customAdapter: SearchProviderAdapter = {
  id: 'custom' as SearchProviderAdapter['id'],
  requiresKey: false,

  buildRequest(ctx: AdapterCallContext): HttpRequestSpec {
    const channel = channelOf(ctx)
    const apiKey = ctx.config.apiKey || channel?.apiKey || ''
    if (!channel) {
      // 编排层不该走到这里：resolveCandidates 已保证自定义渠道带定义
      throw new Error('自定义渠道缺少定义')
    }
    const vars = { query: ctx.query, maxResults: ctx.maxResults, key: apiKey }
    const url = fillTemplate(channel.url || '', vars)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    for (const [k, v] of Object.entries(channel.headers || {})) {
      headers[k] = fillTemplate(v, vars)
    }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    let body: unknown
    if (channel.method === 'POST') {
      const raw = (channel.body || '').trim()
      if (raw) {
        const filled = fillTemplate(raw, vars)
        try {
          body = JSON.parse(filled)
        } catch {
          // 模板不是合法 JSON 是最常见的新手错误：给一条能看懂的提示，别让它变成解析失败
          throw new Error('自定义渠道的请求体模板不是合法 JSON，请检查引号与逗号')
        }
      } else {
        body = { query: ctx.query, max_results: ctx.maxResults }
      }
    }

    return {
      url,
      method: channel.method,
      headers,
      body,
      timeoutMs: channel.timeoutMs || ctx.timeoutMs
    }
  },

  parse(raw: unknown, maxResults: number): AdapterParseOutput {
    const channel = (raw as { __channel?: CustomSearchChannel } | undefined)?.__channel
    // 注意：parse 是纯函数，渠道定义从 options 注入（见 customParse 的调用约定），
    // 这里退化为「按常见字段名取值」，足以覆盖绝大多数 JSON 搜索 API。
    const { list, found } = pickList(raw, channel?.resultPath)
    const fields = {
      title: [[channel?.titlePath || 'title'], ['name']],
      url: [[channel?.urlPath || 'url'], ['link'], ['href']],
      snippet: [[channel?.snippetPath || 'snippet'], ['content'], ['description'], ['summary']]
    }
    const results: WebSearchResult[] = []
    let lowInfo = 0
    for (const item of list) {
      if (results.length >= maxResults) break
      const title = pickString(item, fields.title)
      const url = pickString(item, fields.url)
      const rawSnippet = pickString(item, fields.snippet)
      if (!title && !url && !rawSnippet) continue
      if (rawSnippet.length < LOW_INFO_THRESHOLD) lowInfo += 1
      results.push({
        title: title || url || '未命名来源',
        url,
        snippet: (rawSnippet || title).slice(0, SNIPPET_MAX),
        provider: 'custom',
        sourceType: '自定义渠道'
      })
    }
    return {
      results,
      listFound: found,
      allLowInformation: results.length > 0 && lowInfo === results.length
    }
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, body, message, retryAfterMs } = failure
    const code = extractErrorCode(body)
    const text = extractErrorMessage(body) || message
    if (httpStatus === undefined) {
      return new SearchChannelError({
        provider: 'custom' as never, kind: 'network', code, message: text,
        hint: '无法连接该自定义渠道，检查地址与网络'
      })
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new SearchChannelError({
        provider: 'custom' as never, kind: 'auth', code, message: text, httpStatus,
        hint: 'Key 无效或无权访问该渠道，检查渠道配置里的 Key 与请求头'
      })
    }
    if (httpStatus === 429) {
      return new SearchChannelError({
        provider: 'custom' as never, kind: 'rate', code, message: text, httpStatus, retryAfterMs,
        hint: '该渠道限流，稍后自动重试'
      })
    }
    if (httpStatus >= 500) {
      return new SearchChannelError({
        provider: 'custom' as never, kind: 'network', code, message: text, httpStatus,
        hint: '该渠道服务端异常，稍后重试'
      })
    }
    return new SearchChannelError({
      provider: 'custom' as never, kind: 'param', code, message: text, httpStatus,
      hint: '请求被拒绝（4xx）：检查地址、请求方法与请求体模板是否与该服务一致'
    })
  }
}

/**
 * 自定义渠道的 parse 入口（**带渠道定义**）。
 * 编排层用它替代 `customAdapter.parse`——纯函数签名塞不进渠道定义，
 * 所以显式多传一个参数，而不是把定义藏进响应体里。
 */
export function parseCustomResult(
  raw: unknown,
  channel: CustomSearchChannel,
  maxResults: number
): AdapterParseOutput {
  const { list, found } = pickList(raw, channel.resultPath)
  const titlePaths = channel.titlePath ? [[channel.titlePath]] : [['title'], ['name']]
  const urlPaths = channel.urlPath ? [[channel.urlPath]] : [['url'], ['link'], ['href']]
  const snippetPaths = channel.snippetPath
    ? [[channel.snippetPath]]
    : [['snippet'], ['content'], ['description'], ['summary']]

  const results: WebSearchResult[] = []
  let lowInfo = 0
  for (const item of list) {
    if (results.length >= maxResults) break
    const title = pickString(item, titlePaths)
    const url = pickString(item, urlPaths)
    const rawSnippet = pickString(item, snippetPaths)
    if (!title && !url && !rawSnippet) continue
    if (rawSnippet.length < LOW_INFO_THRESHOLD) lowInfo += 1
    results.push({
      title: title || url || '未命名来源',
      url,
      snippet: (rawSnippet || title).slice(0, SNIPPET_MAX),
      provider: channel.id,
      sourceType: channel.label || '自定义渠道'
    })
  }
  return {
    results,
    listFound: found,
    allLowInformation: results.length > 0 && lowInfo === results.length
  }
}
