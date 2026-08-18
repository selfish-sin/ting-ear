import type { AiLlmSettings, AiProvider } from './global'

/** 根据 baseUrl 自动推断提供商 */
export function detectProvider(baseUrl: string): AiProvider {
  const url = baseUrl.toLowerCase()
  if (url.includes('bigmodel.cn') || url.includes('zhipuai')) return 'zhipu'
  if (url.includes('volces.com') || url.includes('volcengine')) return 'volcengine'
  if (url.includes('deepseek')) return 'deepseek'
  if (url.includes('siliconflow')) return 'siliconflow'
  if (url.includes('dashscope') || url.includes('aliyuncs')) return 'dashscope'
  if (url.includes('moonshot')) return 'moonshot'
  if (url.includes('xf-yun') || url.includes('iflytek')) return 'spark'
  if (url.includes('openai.com') || url.includes('api.openai')) return 'openai'
  return 'other'
}

export interface ProviderPreset {
  provider: AiProvider
  label: string
  baseUrl: string
  defaultModel: string
  defaultFallback: string
}

/** 各厂常用嵌入模型：选提供商时填这个，不要填对话模型名 */
export const EMBEDDING_MODEL_PRESETS: Record<
  AiProvider,
  { model: string; suggestions: string[] }
> = {
  openai: {
    model: 'text-embedding-3-small',
    suggestions: ['text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002']
  },
  zhipu: {
    model: 'embedding-3',
    suggestions: ['embedding-3', 'embedding-2']
  },
  dashscope: {
    model: 'text-embedding-v3',
    suggestions: ['text-embedding-v3', 'text-embedding-v2']
  },
  siliconflow: {
    model: 'BAAI/bge-m3',
    suggestions: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'netease-youdao/bce-embedding-base_v1']
  },
  volcengine: {
    model: 'doubao-embedding',
    suggestions: ['doubao-embedding', 'doubao-embedding-large']
  },
  deepseek: { model: '', suggestions: [] },
  moonshot: { model: '', suggestions: [] },
  spark: { model: '', suggestions: [] },
  other: { model: '', suggestions: [] }
}

/** 名称像不像嵌入模型（对话模型建向量库会得到垃圾向量） */
export function looksLikeEmbeddingModel(id: string): boolean {
  return /embed|bge|e5|gte|m3|vector|bce-embedding/i.test(id)
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    provider: 'zhipu',
    label: '智谱 AI',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    defaultFallback: 'glm-4-flash'
  },
  {
    provider: 'volcengine',
    label: '火山方舟（豆包）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-pro-32k',
    defaultFallback: 'doubao-1-5-lite-32k'
  },
  {
    provider: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultFallback: ''
  },
  {
    provider: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    defaultFallback: 'Qwen/Qwen2.5-72B-Instruct'
  },
  {
    provider: 'dashscope',
    label: '通义千问（百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    defaultFallback: 'qwen-turbo'
  },
  {
    provider: 'moonshot',
    label: 'Moonshot（Kimi）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    defaultFallback: ''
  },
  {
    provider: 'spark',
    label: '讯飞星火',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    defaultModel: 'generalv3.5',
    defaultFallback: ''
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultFallback: ''
  },
  {
    provider: 'other',
    label: '其他（OpenAI 兼容）',
    baseUrl: '',
    defaultModel: '',
    defaultFallback: ''
  }
]

