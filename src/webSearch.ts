/**
 * 独立联网搜索模块：与 LLM provider 解耦。
 * 实际检索在主进程 `web-search-service.ts` 完成（Ollama / 智谱 / DDG）。
 * 本文件仅处理：设置项元数据与后端解析。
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

export interface WebSearchBackendMeta {
  id: WebSearchBackendId
  label: string
  description: string
}

export const WEB_SEARCH_BACKENDS: WebSearchBackendMeta[] = [
  {
    id: 'auto',
    label: '自动切换',
    description: '有智谱 Key 先智谱纯检索，再 Ollama，最后 DuckDuckGo'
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

/** 智谱 Web Search 引擎（对应官方 search_engine 枚举；各引擎是独立额度套餐） */
export type ZhipuSearchEngineId =
  | 'search_pro'
  | 'search_pro_sogou'
  | 'search_pro_quark'
  | 'search_std'

export interface ZhipuSearchEngineMeta {
  id: ZhipuSearchEngineId
  label: string
  description: string
}

export const DEFAULT_ZHIPU_ENGINE: ZhipuSearchEngineId = 'search_pro'

const ZHIPU_ENGINE_ID_SET = new Set<string>([
  'search_pro',
  'search_pro_sogou',
  'search_pro_quark',
  'search_std'
])

/** 非法 / 缺省值一律回落默认引擎，保证设置与轮换两端一致 */
export function normalizeZhipuEngine(value: unknown): ZhipuSearchEngineId {
  const raw = String(value || '')
  return ZHIPU_ENGINE_ID_SET.has(raw) ? (raw as ZhipuSearchEngineId) : DEFAULT_ZHIPU_ENGINE
}

/** 智谱引擎元数据（单点定义：设置页下拉 + 轮换逻辑共用，不跨层重复文案） */
export const ZHIPU_SEARCH_ENGINES: ZhipuSearchEngineMeta[] = [
  {
    id: 'search_pro',
    label: 'search_pro（通用）',
    description: '综合质量最好 · 0.03 元/次'
  },
  {
    id: 'search_pro_sogou',
    label: 'search_pro_sogou（搜狗）',
    description: '腾讯生态 + 知乎，百科/医疗垂直强 · 0.05 元/次'
  },
  {
    id: 'search_pro_quark',
    label: 'search_pro_quark（夸克）',
    description: '约 3000 字长全文，覆盖 95% 网页'
  },
  {
    id: 'search_std',
    label: 'search_std（标准）',
    description: '最省额度 · 0.01 元/次'
  }
]

/**
 * 智谱引擎轮换顺序：主引擎在前，失败 / 0 条时按 sogou → quark → std 续。
 * 目的：主引擎额度耗尽时不直接掉到 Ollama / DDG，而是在已购套餐间轮换。
 */
export function resolveZhipuEngineOrder(primary: ZhipuSearchEngineId): ZhipuSearchEngineId[] {
  const id = normalizeZhipuEngine(primary)
  const rest: ZhipuSearchEngineId[] = ['search_pro_sogou', 'search_pro_quark', 'search_std']
  return [id, ...rest.filter((e) => e !== id)]
}


