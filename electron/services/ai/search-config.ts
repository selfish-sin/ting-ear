/**
 * Ollama 搜索配置查找器（共享）。
 * 从 aiSettings.webSearch 设置中解析搜索所需的 API 凭据。
 *
 * 注：原 `findZhipuConfig` 已于 2026-10-16 随智谱搜索源一并移除
 * （套餐过期且不再续费，遗留的「回退到引擎列表找同厂 Key」逻辑也没了消费者）。
 */
import type { AiSettings } from '../../../src/global'

/** Ollama Cloud 搜索配置 */
export function findOllamaConfig(settings: AiSettings): { apiKey: string; baseUrl?: string } | null {
  const key = settings.webSearch?.ollamaApiKey?.trim()
  if (!key) return null
  return {
    apiKey: key,
    baseUrl: settings.webSearch?.ollamaBaseUrl?.trim() || 'https://ollama.com'
  }
}
