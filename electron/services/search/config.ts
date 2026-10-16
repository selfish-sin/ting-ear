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
  const out: Partial<Record<SearchProviderId, Record<string, unknown>>> = {}
  // Firecrawl 抓正文：按页额外计费，默认关
  if (settings.webSearch?.firecrawlScrape === true) {
    out.firecrawl = { scrape: true }
  }
  // 豆包：模型 + 档位（fast=联网插件+禁思考；deep=豆包搜索 Custom 版，不可带 thinking）
  const model = String(settings.webSearch?.doubaoModel || '').trim()
  if (model) out.doubao = { model, deep: settings.webSearch?.doubaoMode === 'deep' }
  return Object.keys(out).length > 0 ? out : undefined
}

