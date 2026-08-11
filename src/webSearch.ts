/**
 * 独立联网搜索模块：与 LLM provider 解耦。
 * 实际检索在主进程 `web-search-service.ts` 完成（Ollama / 智谱 / DDG）。
 * 本文件仅处理：设置项元数据与后端解析。
 */
import type { AiSettings } from './global'

export type WebSearchBackendId = 'auto' | 'ollama' | 'zhipu' | 'ddg' | 'none'

export interface WebSearchBackendMeta {
  id: WebSearchBackendId
  label: string
  description: string
}

export const WEB_SEARCH_BACKENDS: WebSearchBackendMeta[] = [
  {
    id: 'auto',
    label: '自动切换',
    description: '有 Ollama Key 先 Ollama，再智谱独立搜索，最后 DuckDuckGo'
  },
  {
    id: 'ollama',
    label: 'Ollama Cloud',
    description: 'ollama.com/api/web_search，与对话模型无关'
  },
  {
    id: 'zhipu',
    label: '智谱独立搜索',
    description: '单独调智谱 search-pro，不要求对话模型是智谱'
  },
  {
    id: 'ddg',
    label: 'DuckDuckGo',
    description: '免费无 Key，结果质量一般，作兜底'
  },
  {
    id: 'none',
    label: '关闭真实搜索',
    description: '不发起 HTTP 搜索'
  }
]

/** 解析主进程实际使用的搜索后端 */
export function resolveWebSearchHttpBackend(
  settings: Pick<AiSettings, 'webSearch'>
): 'auto' | 'ollama' | 'zhipu' | 'ddg' | 'none' {
  const configured = settings.webSearch?.backend
  if (configured === 'none') return 'none'
  if (configured === 'ollama') return 'ollama'
  if (configured === 'zhipu') return 'zhipu'
  if (configured === 'ddg') return 'ddg'
  return 'auto'
}


