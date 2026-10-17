import axios from 'axios'
import { runSearchChain } from '../search/chain'
import type {
  CustomSearchChannel,
  SearchProviderConfigs,
  SearchProviderId
} from '../../../src/searchProviders'

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  /** 搜索提供方（源 id，见 `src/searchProviders.ts`；论文源另有其值） */
  provider?: string
  /** 结果类型标签，用于 UI 展示 */
  sourceType?: string
  /** 检索时间 ISO */
  fetchedAt?: string
  /** 提供方内部子渠道（如智谱实际服务引擎 search_pro_sogou），用于额度去向可见性 */
  providerDetail?: string
  /** 辅助模型产出的逐条要点（预取综合层；无则只注入原始 snippet） */
  digest?: string
}

export interface WebSearchOptions {
  maxResults?: number
  signal?: AbortSignal
  /**
   * 首选后端：
   * - auto：按源注册表顺序依次尝试（过滤未配置/已熔断/已停用）
   * - 某个源 id：强制指定（失败落 DDG 兜底）
   * - none：不搜索
   */
  preferred?: 'auto' | 'none' | SearchProviderId
  /** 各源凭据（来自 `webSearch.providers`；注册表见 `src/searchProviders.ts`） */
  configs?: SearchProviderConfigs
  /** 源特有开关（如 Firecrawl 抓正文、智谱引擎名） */
  providerOptions?: Partial<Record<SearchProviderId, Record<string, unknown>>>
  /** 用户自定义渠道（默认空，保证老调用点行为不变） */
  customChannels?: CustomSearchChannel[]
  /** 逐源诊断回调（写 logs.json / 设置页徽标） */
  onDiagnostic?: (d: import('../search/chain').SearchDiagnostic) => void
  /** 注入 HTTP 发送实现（测试用） */
  send?: (spec: import('../search/types').HttpRequestSpec) => Promise<unknown>
  /** @deprecated 旧字段：新代码走 `configs.ollama` */
  ollama?: { apiKey: string; baseUrl?: string } | null
}

/**
 * 旧回退链实现（if/else 硬编码分支）。
 *
 * @deprecated **新逻辑走 `electron/services/search/chain.ts` 的 `runSearchChain`**
 * （注册表驱动 + 配额熔断 + 逐源诊断）。本函数仅保留作回滚对照与历史兼容，
 * 不再是默认路径；内部只认 ollama/ddg 两个源（智谱源已于 2026-10-16 完全移除）。
 */
export async function webSearchLegacy(
  query: string,
  maxResultsOrOptions: number | WebSearchOptions = 5,
  signalLegacy?: AbortSignal
): Promise<WebSearchResult[]> {
  // 兼容旧签名：webSearch(query, maxResults, signal)
  const options: WebSearchOptions =
    typeof maxResultsOrOptions === 'number'
      ? {
          maxResults: maxResultsOrOptions,
          signal: signalLegacy
        }
      : maxResultsOrOptions

  const maxResults = options.maxResults ?? 5
  const signal = options.signal
  const preferred = options.preferred ?? 'auto'

  if (preferred === 'none') return []

  const fetchedAt = new Date().toISOString()
  // 旧实现只认三个源；新源 id 交给 runSearchChain
  const legacyPreferred =
    preferred === 'ollama' || preferred === 'ddg' ? preferred : 'auto'
  const order = resolveProviderOrder(legacyPreferred, options)
  const errors: string[] = []

  for (const provider of order) {
    try {
      let results: WebSearchResult[] = []
      if (provider === 'ollama' && options.ollama?.apiKey) {
        results = await ollamaSearch(query, maxResults, options.ollama, signal)
      } else if (provider === 'ddg') {
        results = await ddgSearch(query, maxResults, signal)
      } else if (provider === 'ollama' && !options.ollama?.apiKey) {
        errors.push('ollama: 未配置 API Key')
        continue
      }
      if (results.length > 0) {
        return results.map((r) => ({
          ...r,
          provider: r.provider || provider,
          sourceType: r.sourceType || defaultSourceType(provider, r.url),
          fetchedAt: r.fetchedAt || fetchedAt
        }))
      }
      errors.push(`${provider}: 无结果`)
    } catch (error) {
      // 尝试下一个提供方，但保留错误供最终诊断
      errors.push(
        `${provider}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  // 全部失败时抛出可读错误，避免工具层只看到空数组却不知道原因
  if (errors.length > 0 && order.length > 0) {
    throw new Error(`联网搜索全部失败（${errors.join('；')}）`)
  }

  return []
}

export function resolveProviderOrder(
  preferred: NonNullable<WebSearchOptions['preferred']>,
  options: WebSearchOptions
): Array<'ollama' | 'ddg'> {
  if (preferred === 'ollama') return ['ollama', 'ddg']
  if (preferred === 'ddg') return ['ddg']
  // auto：Ollama 优先（配了 Key 才算），最后 DDG 兜底
  const order: Array<'ollama' | 'ddg'> = []
  if (options.ollama?.apiKey) order.push('ollama')
  order.push('ddg')
  return order
}

function defaultSourceType(provider: string, url: string): string {
  if (provider === 'ollama') return classifyUrlType(url) || '网页'
  if (provider === 'ddg') return classifyUrlType(url) || '网页'
  return '网页'
}

/** 根据域名粗分类型，便于 UI 标签展示 */
export function classifyUrlType(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (host.includes('pubmed') || host.includes('nih.gov')) return '学术数据库'
    if (host.includes('arxiv.org')) return '学术预印本'
    if (host.includes('wikipedia') || host.includes('wiki')) return '百科'
    if (
      host.includes('xinhua') ||
      host.includes('people.com.cn') ||
      host.includes('bbc.') ||
      host.includes('reuters') ||
      host.includes('nytimes')
    ) {
      return '权威新闻'
    }
    if (host.includes('github.com') || host.includes('stackoverflow')) return '技术社区'
    if (host.endsWith('.gov') || host.endsWith('.gov.cn')) return '政府网站'
    if (host.endsWith('.edu') || host.endsWith('.edu.cn')) return '教育机构'
    return '网页'
  } catch {
    return '网页'
  }
}

/**
 * Ollama Cloud Web Search
 * POST https://ollama.com/api/web_search
 * Auth: Bearer <OLLAMA_API_KEY>
 * Body: { query, max_results? }
 * Response: { results: [{ title, url, content }] }
 */
export async function ollamaSearch(
  query: string,
  maxResults: number,
  config: { apiKey: string; baseUrl?: string },
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const baseUrl = (config.baseUrl || 'https://ollama.com').replace(/\/+$/, '')
  const resp = await axios.post(
    `${baseUrl}/api/web_search`,
    {
      query,
      max_results: Math.min(Math.max(1, maxResults), 10)
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      timeout: 20_000,
      signal
    }
  )

  const raw = resp.data?.results
  if (!Array.isArray(raw)) return []

  return raw
    .map((item: { title?: unknown; url?: unknown; content?: unknown; snippet?: unknown }) => {
      const title = typeof item.title === 'string' ? item.title : ''
      const url = typeof item.url === 'string' ? item.url : ''
      const snippet =
        typeof item.content === 'string'
          ? item.content
          : typeof item.snippet === 'string'
            ? item.snippet
            : ''
      if (!title && !url && !snippet) return null
      return {
        title: title || url || '未命名来源',
        url,
        snippet: snippet.slice(0, 3000),
        provider: 'ollama' as const,
        sourceType: classifyUrlType(url)
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .slice(0, maxResults)
}

/**
 * DuckDuckGo HTML 轻量搜索（免费、无 key）。
 * 注意：lite.duckduckgo.com 部分网络不可达；超时 8s 快速失败，
 * auto 链里留给后续提供方（或直接给用户明确错误）。
 */
export async function ddgSearch(
  query: string,
  maxResults = 5,
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const url = 'https://lite.duckduckgo.com/lite/'
  const resp = await axios.post(url, `q=${encodeURIComponent(query)}`, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    },
    timeout: 8_000,
    signal
  })

  const html: string = resp.data
  return parseDdgLite(html, maxResults).map((r) => ({
    ...r,
    provider: 'ddg' as const,
    sourceType: classifyUrlType(r.url)
  }))
}

/**
 * 解析 DDG lite HTML。
 * 注意：DDG 的属性引号与顺序不稳定（双引号/单引号、class 可能位于 href 之后），
 * 所以按标签级提取：先抓全部 <a>/<td> 再按 class 过滤，href 从任意位置取。
 */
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

/**
 * DDG lite 结果可能是本地跳转 /l/?uddg=<真实URL>，解码出真实地址，
 * 避免 UI 引用指向 duckduckgo.com 的中间跳转页。
 */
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

/**
 * 统一网络搜索入口（注册表驱动 + 熔断 + 逐源诊断）。
 *
 * 与旧版差异：
 * - 源顺序来自 `src/searchProviders.ts`（不写死 if/else）
 * - 每源独立超时、串行尝试、首个有结果即停（不并发打满付费额度）
 * - 额度/权限类错误**熔断到本次进程**（重启即恢复），不再每次白等 40s
 * - 全挂时抛逐源可读错误（`联网搜索全部失败（tavily: ...；ddg: ...）`）
 */
export async function webSearch(
  query: string,
  maxResultsOrOptions: number | WebSearchOptions = 5,
  signalLegacy?: AbortSignal
): Promise<WebSearchResult[]> {
  const options: WebSearchOptions =
    typeof maxResultsOrOptions === 'number'
      ? { maxResults: maxResultsOrOptions, signal: signalLegacy }
      : maxResultsOrOptions

  const maxResults = options.maxResults ?? 5
  const preferred = options.preferred ?? 'auto'
  if (preferred === 'none') return []

  // 旧字段（options.ollama）兜进 configs，保证老调用点不失效
  const configs: SearchProviderConfigs = { ...(options.configs || {}) }
  if (!configs.ollama && options.ollama?.apiKey) {
    configs.ollama = { apiKey: options.ollama.apiKey, baseUrl: options.ollama.baseUrl }
  }

  const providerOptions = options.providerOptions

  const fetchedAt = new Date().toISOString()
  const outcome = await runSearchChain({
    query,
    maxResults,
    preferred,
    configs,
    providerOptions,
    // 自定义渠道：调用方从 settings 组装后传入；缺省为空（老调用点行为不变）
    customChannels: options.customChannels || [],
    signal: options.signal,
    onDiagnostic: options.onDiagnostic,
    send: options.send
  })

  return outcome.results.map((r) => ({
    ...r,
    provider: r.provider || outcome.provider,
    sourceType: r.sourceType || '网页',
    fetchedAt: r.fetchedAt || fetchedAt
  }))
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
