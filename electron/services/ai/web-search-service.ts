import axios from 'axios'

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  /** 搜索提供方 */
  provider?: 'ollama' | 'zhipu' | 'ddg' | 'semantic-scholar' | 'sciverse'
  /** 结果类型标签，用于 UI 展示 */
  sourceType?: string
  /** 检索时间 ISO */
  fetchedAt?: string
}

export interface WebSearchOptions {
  maxResults?: number
  signal?: AbortSignal
  /** Ollama Cloud web_search */
  ollama?: { apiKey: string; baseUrl?: string } | null
  /** 智谱 search-pro（需智谱 key；与对话模型解耦） */
  zhipu?: { apiKey: string; baseUrl?: string } | null
  /**
   * 首选后端：
   * - ollama / zhipu / ddg：强制指定（失败可回退 ddg，除 none）
   * - auto：有 Key 的依次试 Ollama → 智谱 → DDG
   * - none：不搜索
   */
  preferred?: 'auto' | 'ollama' | 'zhipu' | 'ddg' | 'none'
}

/**
 * 统一网络搜索（与对话模型厂商解耦）。
 * 默认优先 Ollama Cloud `POST /api/web_search`，失败再尝试智谱 / DuckDuckGo。
 */
export async function webSearch(
  query: string,
  maxResultsOrOptions: number | WebSearchOptions = 5,
  signalLegacy?: AbortSignal,
  zhipuLegacy?: { apiKey: string; baseUrl?: string } | null
): Promise<WebSearchResult[]> {
  // 兼容旧签名：webSearch(query, maxResults, signal, zhipu)
  const options: WebSearchOptions =
    typeof maxResultsOrOptions === 'number'
      ? {
          maxResults: maxResultsOrOptions,
          signal: signalLegacy,
          zhipu: zhipuLegacy
        }
      : maxResultsOrOptions

  const maxResults = options.maxResults ?? 5
  const signal = options.signal
  const preferred = options.preferred ?? 'auto'

  if (preferred === 'none') return []

  const fetchedAt = new Date().toISOString()
  const order = resolveProviderOrder(preferred, options)
  const errors: string[] = []

  for (const provider of order) {
    try {
      let results: WebSearchResult[] = []
      if (provider === 'ollama' && options.ollama?.apiKey) {
        results = await ollamaSearch(query, maxResults, options.ollama, signal)
      } else if (provider === 'zhipu' && options.zhipu?.apiKey) {
        results = await zhipuSearch(query, options.zhipu, signal)
      } else if (provider === 'ddg') {
        results = await ddgSearch(query, maxResults, signal)
      } else if (provider === 'ollama' && !options.ollama?.apiKey) {
        errors.push('ollama: 未配置 API Key')
        continue
      } else if (provider === 'zhipu' && !options.zhipu?.apiKey) {
        errors.push('zhipu: 未配置 API Key')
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

function resolveProviderOrder(
  preferred: NonNullable<WebSearchOptions['preferred']>,
  options: WebSearchOptions
): Array<'ollama' | 'zhipu' | 'ddg'> {
  if (preferred === 'ollama') return ['ollama', 'ddg']
  if (preferred === 'zhipu') return ['zhipu', 'ddg']
  if (preferred === 'ddg') return ['ddg']
  // auto：有哪个 Key 用哪个，最后 DDG 兜底
  const order: Array<'ollama' | 'zhipu' | 'ddg'> = []
  if (options.ollama?.apiKey) order.push('ollama')
  if (options.zhipu?.apiKey) order.push('zhipu')
  order.push('ddg')
  return order
}

function defaultSourceType(provider: string, url: string): string {
  if (provider === 'ollama') return classifyUrlType(url) || '网页'
  if (provider === 'zhipu') return '智谱搜索'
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
async function ollamaSearch(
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
 * 智谱搜索：调 glm-4-flash + web_search tool (search-pro)。
 * 注意：这是独立搜索调用，不依赖对话引擎是否为智谱模型。
 * 响应 message.citations 提供 [citation:N] 对应的真实链接，
 * 按引用切块构建多条「标题 + URL + 该引用附近文本」的结果，
 * 避免之前「整段 content 无 URL、UI 引用点不开」的问题。
 */
async function zhipuSearch(
  query: string,
  config: { apiKey: string; baseUrl?: string },
  signal?: AbortSignal
): Promise<WebSearchResult[]> {
  const baseUrl = (config.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '')
  const resp = await axios.post(
    `${baseUrl}/chat/completions`,
    {
      model: 'glm-4-flash',
      messages: [{ role: 'user', content: query }],
      tools: [{ type: 'web_search', web_search: { search_engine: 'search-pro' } }],
      stream: false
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

  const message = resp.data?.choices?.[0]?.message
  const content: string = typeof message?.content === 'string' ? message.content : ''
  if (!content) return []
  const fetchedAt = new Date().toISOString()

  const citations = Array.isArray(message?.citations)
    ? (message.citations as Array<{ id?: unknown; url?: unknown; title?: unknown }>)
    : []
  const cleanText = content.replace(/\[citation:\s*\d+\]/gi, '').replace(/\s+/g, ' ').trim()

  // 有 citations：按引用 id 切块，每条一个可点开的结果
  if (citations.length > 0) {
    const blocksByCitation = splitZhipuBlocks(content)
    const results: WebSearchResult[] = []
    for (const c of citations) {
      const id = Number(c.id)
      const url = typeof c.url === 'string' && c.url.trim() ? c.url.trim() : ''
      const title =
        (typeof c.title === 'string' && c.title.trim() ? c.title.trim() : '') ||
        safeUrlHost(url) ||
        '智谱搜索来源'
      const snippet = (blocksByCitation.get(id) || cleanText).slice(0, 2000)
      if (!title && !url && !snippet) continue
      results.push({ title, url, snippet, provider: 'zhipu', sourceType: '智谱搜索', fetchedAt })
    }
    if (results.length > 0) return results
  }

  // 兜底：无 citations（旧响应）保持单条，标题带搜索词便于区分
  return [
    {
      title: `智谱搜索：${query.slice(0, 20)}`,
      url: '',
      snippet: cleanText.slice(0, 3000),
      provider: 'zhipu',
      sourceType: '智谱搜索',
      fetchedAt
    }
  ]
}

/**
 * 把 content 按 [citation:N] 标记切成段，归属到对应引用 id。
 * 返回 Map<id, 该引用附近文本>；无标记或无法归属时为空。
 */
function splitZhipuBlocks(content: string): Map<number, string> {
  const tokens = content.split(/\[citation:\s*(\d+)\]/gi)
  const byId = new Map<number, string>()
  // tokens: [前文, id1, 段1, id2, 段2, ...]
  for (let i = 1; i < tokens.length; i += 2) {
    const id = Number(tokens[i])
    const text = (tokens[i + 1] || '').trim()
    if (Number.isFinite(id) && id > 0 && text) {
      byId.set(id, text)
    }
  }
  return byId
}

/**
 * DuckDuckGo HTML 轻量搜索（免费、无 key）。
 * 注意：lite.duckduckgo.com 部分网络不可达；超时 8s 快速失败，
 * auto 链里留给后续提供方（或直接给用户明确错误）。
 */
async function ddgSearch(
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

function safeUrlHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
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
