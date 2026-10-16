/**
 * 独立联网搜索模块：与 LLM provider 解耦。
 * 实际检索在主进程 `web-search-service.ts` 完成（Ollama / DDG 等兜底源）。
 * 本文件仅处理：设置项元数据与后端解析。
 *
 * 注：原「智谱 Web Search」整套（四引擎元数据 + 轮换）已于 2026-10-16 完全移除，
 * 新的多源回退链统一走 `src/searchProviders.ts` 注册表，引擎轮换由各源适配器自己实现。
 */
import type { AiSettings } from './global'
import type { SearchProviderId } from './searchProviders'

export type WebSearchBackendId = 'auto' | 'none' | SearchProviderId

/**
 * 「测试连接」可探测的对象（对应 IPC `ai:websearch:test` 的 backend 入参）。
 *
 * = 任意注册表源 id（`SearchProviderId`，新增源自动可测）
 * + `'all'`（一次测全部，设置页「全部测试」）
 * + 两个论文源（独立链路，不在搜索源注册表内）。
 *
 * 源清单单点定义在 `src/searchProviders.ts`；这里只做类型别名收敛，
 * 避免「探测渠道列表」与「搜索源注册表」两处各维护一份。
 */
export type WebSearchProbeBackend =
  | SearchProviderId
  | 'all'
  | 'semantic-scholar'
  | 'sciverse'

/** 解析主进程实际使用的搜索后端 */
export function resolveWebSearchHttpBackend(
  settings: Pick<AiSettings, 'webSearch'>
): 'auto' | 'ollama' | 'ddg' | 'none' {
  const configured = settings.webSearch?.backend
  if (configured === 'none') return 'none'
  if (configured === 'ollama') return 'ollama'
  if (configured === 'ddg') return 'ddg'
  return 'auto'
}
