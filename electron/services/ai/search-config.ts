/**
 * 智谱 / Ollama 搜索配置查找器（共享）。
 * 从 aiSettings.engines 与 webSearch 设置中解析搜索所需的 API 凭据。
 */
import type { AiSettings } from '../../../src/global'
import { detectProvider } from '../../../src/aiProvider'

/** 智谱独立搜索配置（与对话模型解耦）：优先 webSearch.zhipuApiKey，否则回退引擎列表 */
export function findZhipuConfig(settings: AiSettings): { apiKey: string; baseUrl?: string } | null {
  const dedicated = settings.webSearch?.zhipuApiKey?.trim()
  if (dedicated) {
    return {
      apiKey: dedicated,
      baseUrl: settings.webSearch?.zhipuBaseUrl?.trim() || 'https://open.bigmodel.cn/api/paas/v4'
    }
  }
  const engine = settings.engines?.find(
    (e) => (e.provider || detectProvider(e.baseUrl)) === 'zhipu' && e.apiKey
  )
  if (engine) return { apiKey: engine.apiKey, baseUrl: engine.baseUrl }
  return null
}

/** Ollama Cloud 搜索配置 */
export function findOllamaConfig(settings: AiSettings): { apiKey: string; baseUrl?: string } | null {
  const key = settings.webSearch?.ollamaApiKey?.trim()
  if (!key) return null
  return {
    apiKey: key,
    baseUrl: settings.webSearch?.ollamaBaseUrl?.trim() || 'https://ollama.com'
  }
}
