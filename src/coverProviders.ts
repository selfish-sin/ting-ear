/**
 * 书籍封面 AI 生图源注册表（**单点定义**，渲染层与主进程共用）。
 *
 * 为什么不是一个 baseUrl + 一个 model：
 * 各家端点虽然都叫 `/images/generations`，但请求字段与响应结构并不统一——
 * - 硅基流动：尺寸字段是 `image_size`，响应 `{ images: [{ url }] }`（url 仅 1 小时有效）
 * - 智谱 / SenseNova / OpenAI：尺寸字段 `size`，响应 `{ data: [{ url | b64_json }] }`
 * 用一张注册表驱动「默认地址 / 默认模型 / 尺寸字段 / 是否支持 b64」，新增源 = 加一条元数据，
 * **不改请求主循环、不改设置页结构、不改 IPC 契约**。
 *
 * ⚠️ 纯数据模块：禁止 import axios 或任何主进程模块（会污染渲染层 bundle）。
 */

/** 生图源 id。**新增源 = 这里加成员 + 下面注册表加一条** */
export type CoverProviderId = 'sensenova' | 'siliconflow' | 'zhipu' | 'custom'

export interface CoverProviderMeta {
  id: CoverProviderId
  name: string
  /** 设置卡副标题：说明这个源是什么、适不适合当封面 */
  description: string
  defaultBaseUrl: string
  defaultModel: string
  /**
   * 尺寸参数的字段名。硅基流动是 `image_size`，其余是 `size`。
   * 写错不会报错、只会被服务端忽略并使用默认方图 → 封面比例错、裁切难看。
   */
  sizeField: 'size' | 'image_size'
  /**
   * 是否接受 `response_format: 'b64_json'`。
   * 不支持的源带上它会 400，所以按源声明而不是一律带。
   */
  supportsB64: boolean
  /**
   * 该源**默认模型**的中文文字渲染能力。
   * - `strong`：官方明确支持画面内文字生成（如智谱 CogView-4 宣称首个可生成汉字），
   *   可用「AI 直接出含书名封面」模式；
   * - `basic`：无文字渲染保证，画中文极易糊字/错字，建议只用背景 + 程序叠字。
   * 用户手填更强模型（如硅基 Qwen-Image）时可无视该建议，UI 只作提示不拦截。
   */
  textRendering: 'strong' | 'basic'
  /** 文字能力的一句话说明（UI 提示用，写清默认模型与可换模型） */
  textRenderingNote: string
  /** 设置页尺寸下拉候选（第一个为默认） */
  sizePresets: string[]
  /** 额度/价格说明（写「以服务商价格页为准」，别把易变价格写成硬承诺） */
  pricing: string
  /** 申请 Key 的入口 */
  applyUrl: string
  /** 额外提示（水印、并发限制等） */
  note?: string
}

export const COVER_PROVIDERS: Record<CoverProviderId, CoverProviderMeta> = {
  sensenova: {
    id: 'sensenova',
    name: '商汤日日新（SenseNova）',
    description: '免费档额度大，原生支持 2:3 竖版与 b64 返回，书封首选',
    defaultBaseUrl: 'https://token.sensenova.cn/v1',
    defaultModel: 'sensenova-u1.5-lite',
    sizeField: 'size',
    supportsB64: true,
    textRendering: 'basic',
    textRenderingNote: 'u1.5-lite 无中文文字渲染保证，建议用「背景 + 程序叠字」',
    sizePresets: ['1024x1536', '1024x1024', '768x1344'],
    pricing: 'u1.5-lite 免费档有较高频次额度，以服务商价格页为准',
    applyUrl: 'https://platform.sensenova.cn/',
    note: '免费档右下角带厂商水印；本应用用底部实色信息带覆盖，介意可换付费源'
  },
  siliconflow: {
    id: 'siliconflow',
    name: '硅基流动（SiliconFlow）',
    description: 'Kolors 免费、其余按张计费，只返回 1 小时有效的图片 URL',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Kwai-Kolors/Kolors',
    sizeField: 'image_size',
    supportsB64: false,
    textRendering: 'basic',
    textRenderingNote: '默认 Kolors 无文字渲染保证；手填 Qwen/Qwen-Image 可显著提升中文文字准确度',
    sizePresets: ['960x1280', '1024x1024', '1056x1584'],
    pricing: 'Kwai-Kolors/Kolors 免费；Z-Image-Turbo 等按张计费，以价格页为准',
    applyUrl: 'https://cloud.siliconflow.cn/account/ak',
    note: '默认带「AI 生成」显式水印，可用 X-Enable-Watermark: 0 关闭'
  },
  zhipu: {
    id: 'zhipu',
    name: '智谱 BigModel（CogView）',
    description: '中文提示词理解好，单张约几分钱，另有免费 Flash 模型',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'cogview-4-250304',
    sizeField: 'size',
    supportsB64: false,
    textRendering: 'strong',
    textRenderingNote: 'CogView-4 官方支持画面内汉字生成，适合「AI 直接出含书名封面」',
    sizePresets: ['864x1152', '1024x1024', '768x1344'],
    pricing: 'cogview-4 约 0.06 元/张；cogview-3-flash 为免费模型，以价格页为准',
    applyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    note: '模型名可手填 cogview-3-flash 走免费档'
  },
  custom: {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    description: '任意兼容 /images/generations 的端点或中转站，地址与模型自填',
    defaultBaseUrl: '',
    defaultModel: '',
    sizeField: 'size',
    supportsB64: true,
    textRendering: 'basic',
    textRenderingNote: '无法预知所接模型能力：文字模式请先「测试生成」确认书名没糊',
    sizePresets: ['1024x1536', '1024x1024', '768x1344'],
    pricing: '按所用服务计费',
    applyUrl: '',
    note: '响应需含 data[0].b64_json 或 data[0].url（images[0].url 也兼容）'
  }
}

/**
 * 默认风格提示词：只描述**想要什么画面**，不堆禁令。
 *
 * 「不含文字/水印」这类机械约束由 `buildCoverPrompt` 在代码里统一追加，
 * 用户看到的输入框因此是一句能改、能懂的创作描述，而不是一串检查清单。
 * 画面主题由内容意象（章节标题 + 正文开头）补入，不写死在这里。
 */
export const DEFAULT_COVER_STYLE_PROMPT =
  '中文书籍封面插画，以这本书的题材与气质为画面主题；' +
  '有叙事感的场景与自然光影，克制的配色，留白与主体互相呼应，' +
  '竖版构图，画面铺满边缘'

/**
 * native 模式的风格模板：此时**要求**模型把书名画进画面，所以这里写排版与气质；
 * 「不得错字/缺笔」的硬约束同样由代码追加，不占用户输入框。
 * 能力弱的模型会在这一步暴露（糊字、错字、多字），UI 只提示不拦截。
 */
export const DEFAULT_COVER_NATIVE_STYLE =
  '专业中文书籍封面设计，竖版构图；书名竖排居中偏上，作者署名置于其下且字号更小；' +
  '字形清晰完整，配色克制有质感，画面意象与书的题材呼应，四周无边框'

/** 封面文字策略：背景 + 程序叠字（稳） / AI 直接出完整封面（可能错字） */
export type CoverTextMode = 'overlay' | 'native'

export const COVER_TEXT_MODES: Array<{
  id: CoverTextMode
  name: string
  description: string
}> = [
  {
    id: 'overlay',
    name: '背景 + 程序叠字',
    description: 'AI 只画插画，书名/作者由程序排版：文字 100% 正确，所有模型都适用'
  },
  {
    id: 'native',
    name: 'AI 直接出完整封面',
    description: '书名交给模型画进画面，视觉更一体；需文字能力强的模型，可能出现错字'
  }
]

export function normalizeCoverTextMode(value: unknown): CoverTextMode {
  return value === 'native' ? 'native' : 'overlay'
}

export const COVER_PROVIDER_IDS: CoverProviderId[] = ['sensenova', 'siliconflow', 'zhipu', 'custom']

export function isCoverProviderId(value: unknown): value is CoverProviderId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(COVER_PROVIDERS, value)
}

/** 注册表元数据（非法 id 回落到首个源，UI 不因此空白） */
export function coverProviderMeta(id: unknown): CoverProviderMeta {
  return isCoverProviderId(id) ? COVER_PROVIDERS[id] : COVER_PROVIDERS.sensenova
}

/**
 * 引擎/源是否具备发起生图请求的最小条件。
 * 判定单点：设置页「测试生成」按钮、单本/批量入口、主进程请求前共用这一份，
 * 避免 UI 说可用而主进程直接抛。
 */
export function describeCoverReadiness(
  input: { provider?: unknown; baseUrl?: string; model?: string; apiKey?: string } | null | undefined
): { ready: boolean; reason: string } {
  const meta = coverProviderMeta(input?.provider)
  const baseUrl = (input?.baseUrl || '').trim()
  const model = (input?.model || '').trim()
  const apiKey = (input?.apiKey || '').trim()
  if (!apiKey) return { ready: false, reason: '未填写 API Key' }
  if (!baseUrl) return { ready: false, reason: '未填写 API 地址' }
  if (!/^https?:\/\//i.test(baseUrl)) return { ready: false, reason: 'API 地址需以 http(s):// 开头' }
  if (!model) return { ready: false, reason: `未填写模型名（${meta.name} 默认 ${meta.defaultModel || '自填'}）` }
  return { ready: true, reason: '' }
}
