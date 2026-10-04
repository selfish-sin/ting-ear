/**
 * 主进程侧的搜索配置桥。
 *
 * 单点：把 `AiSettings`（渲染层形状）翻译成编排层要的 `SearchProviderConfigs`。
 * 探测与日常调用都走这里——避免两处各读一遍配置、规则漂移。
 */
import type { AiSettings } from '../../../src/global'
import { normalizeSearchProviders } from '../../../src/aiSettings'
import type { SearchProviderConfigs, SearchProviderId } from '../../../src/searchProviders'

/** 各源凭据（含旧平铺字段懒迁移，幂等） */
export function webSearchConfigs(settings: AiSettings): SearchProviderConfigs {
  return normalizeSearchProviders(settings.webSearch)
}

/**
 * 源级运行选项（成本相关开关）。
 * 目前只有 Firecrawl「抓正文」——按页额外计费，默认关。
 */
export function webSearchProviderOptions(
  settings: AiSettings
): Partial<Record<SearchProviderId, Record<string, unknown>>> | undefined {
  if (settings.webSearch?.firecrawlScrape !== true) return undefined
  return { firecrawl: { scrape: true } }
}

