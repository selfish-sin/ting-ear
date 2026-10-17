/**
 * 联网搜索「渠道配置」导出/导入的**纯函数层**（渲染层与主进程共用）。
 *
 * 与系统设置整包导出（`settings:export`）的区别：这里**只搬渠道**，
 * 换机/备份渠道凭据与顺序时不必带走全部设置，也不会顺手覆盖无关配置。
 *
 * 三条硬约束（导出/导入最容易做错的地方）：
 * 1. **导入一律走白名单**：外部 JSON 是不可信输入，未知源 id / 未知字段直接丢弃，
 *    绝不 `Object.assign` 整块合并（会把任意字段写进 settings.json）。
 * 2. **导入不落盘**：主进程只负责读文件并校验，合并交给渲染层放进当前表单，
 *    沿用设置页「未点保存不写盘」的既有语义，避免覆盖用户正在编辑的内容。
 * 3. **导出必然含明文 Key**：这是设计使然（备份的意义就在这），所以导出前必须有
 *    显式确认——提示由 UI 负责，这里只保证不会再把 Key 混进不相关的字段。
 */
import {
  isSearchProviderId,
  normalizeCustomChannels,
  type CustomSearchChannel,
  type SearchProviderConfigs,
  type SearchProviderId
} from './searchProviders'

/** bundle 标识：导入时据此拒绝「拿错文件」（比如整包设置文件） */
export const WEB_SEARCH_BUNDLE_KIND = 'ting-ear-web-search-channels'
export const WEB_SEARCH_BUNDLE_VERSION = 1

/** 可导出的渠道字段（**白名单**：新增要导出的字段必须在这里显式加一行） */
export interface WebSearchChannelBundle {
  kind: typeof WEB_SEARCH_BUNDLE_KIND
  version: number
  exportedAt: string
  backend?: string
  providers: SearchProviderConfigs
  firecrawlScrape?: boolean
  doubaoModel?: string
  doubaoMode?: 'fast' | 'deep'
  /** 用户自定义渠道（归一化后的白名单字段） */
  customChannels?: CustomSearchChannel[]
}

/** 从当前设置里摘出渠道相关字段（其余设置一律不带走） */
export function buildWebSearchChannelBundle(
  webSearch: Record<string, unknown> | undefined
): WebSearchChannelBundle {
  const bag = webSearch || {}
  const providers: SearchProviderConfigs = {}
  const rawProviders = (bag.providers || {}) as Record<string, unknown>
  for (const [id, value] of Object.entries(rawProviders)) {
    if (!isSearchProviderId(id) || !value || typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    const picked: SearchProviderConfigs[SearchProviderId] = {}
    if (typeof entry.apiKey === 'string') picked.apiKey = entry.apiKey
    if (typeof entry.baseUrl === 'string') picked.baseUrl = entry.baseUrl
    if (typeof entry.enabled === 'boolean') picked.enabled = entry.enabled
    if (typeof entry.priority === 'number' && Number.isFinite(entry.priority)) {
      picked.priority = entry.priority
    }
    providers[id] = picked
  }

  const out: WebSearchChannelBundle = {
    kind: WEB_SEARCH_BUNDLE_KIND,
    version: WEB_SEARCH_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    providers
  }
  if (typeof bag.backend === 'string') out.backend = bag.backend
  if (typeof bag.firecrawlScrape === 'boolean') out.firecrawlScrape = bag.firecrawlScrape
  if (typeof bag.doubaoModel === 'string') out.doubaoModel = bag.doubaoModel
  if (bag.doubaoMode === 'deep' || bag.doubaoMode === 'fast') out.doubaoMode = bag.doubaoMode
  const custom = normalizeCustomChannels(bag.customChannels)
  if (custom.length > 0) out.customChannels = custom
  return out
}

export interface ParsedWebSearchChannels {
  ok: boolean
  channels?: WebSearchChannelBundle
  error?: string
}

/**
 * 校验并提取外部 JSON 里的渠道配置。
 * 任何不合规都**整体拒绝**并给出人话原因——半吞半吐的导入最难排查。
 */
export function parseWebSearchChannels(raw: unknown): ParsedWebSearchChannels {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '文件内容不是有效的 JSON 对象' }
  }
  const bag = raw as Record<string, unknown>
  if (bag.kind !== WEB_SEARCH_BUNDLE_KIND) {
    return {
      ok: false,
      error: '不是渠道配置文件（缺少渠道标识），如需整包迁移请用系统设置的「导出设置」'
    }
  }
  if (typeof bag.version === 'number' && bag.version > WEB_SEARCH_BUNDLE_VERSION) {
    return { ok: false, error: `文件版本 ${bag.version} 高于当前支持的 ${WEB_SEARCH_BUNDLE_VERSION}` }
  }

  const providersRaw = (bag.providers || {}) as Record<string, unknown>
  if (!providersRaw || typeof providersRaw !== 'object' || Array.isArray(providersRaw)) {
    return { ok: false, error: '渠道清单格式不正确' }
  }
  const providers: SearchProviderConfigs = {}
  for (const [id, value] of Object.entries(providersRaw)) {
    // 未知源 id：可能是新版本应用导出的源，丢弃它比写进配置里变成脏数据安全
    if (!isSearchProviderId(id)) continue
    if (!value || typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    const picked: SearchProviderConfigs[SearchProviderId] = {}
    if (typeof entry.apiKey === 'string') picked.apiKey = entry.apiKey
    if (typeof entry.baseUrl === 'string') picked.baseUrl = entry.baseUrl
    if (typeof entry.enabled === 'boolean') picked.enabled = entry.enabled
    if (typeof entry.priority === 'number' && Number.isFinite(entry.priority)) {
      picked.priority = entry.priority
    }
    providers[id] = picked
  }

  const out: WebSearchChannelBundle = {
    kind: WEB_SEARCH_BUNDLE_KIND,
    version: WEB_SEARCH_BUNDLE_VERSION,
    exportedAt: typeof bag.exportedAt === 'string' ? bag.exportedAt : '',
    providers
  }
  if (typeof bag.backend === 'string') out.backend = bag.backend
  if (typeof bag.firecrawlScrape === 'boolean') out.firecrawlScrape = bag.firecrawlScrape
  if (typeof bag.doubaoModel === 'string') out.doubaoModel = bag.doubaoModel
  if (bag.doubaoMode === 'deep' || bag.doubaoMode === 'fast') out.doubaoMode = bag.doubaoMode
  return { ok: true, channels: out }
}
