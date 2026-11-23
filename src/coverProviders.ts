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
   * 是否接受独立的 `negative_prompt` 字段。
   *
   * 有据可查：CFG 类模型（SD / Kolors / Qwen-Image / FLUX）的负向条件有效，
   * 硅基流动文档明确列出 `negative_prompt`；而 DALL·E / GPT-Image / Gemini 这类
   * 单 prompt 模型没有该字段，且官方明说负向描述可能出反效果
   * （Runway：「Including a negative prompt may result in the opposite happening」）。
   * 所以「不要文字/水印」必须按源分流：能走字段就走字段，不能就改成**正面描述**，
   * 绝不把否定词写进正向 prompt。
   */
  supportsNegativePrompt: boolean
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
    supportsNegativePrompt: false,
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
    supportsNegativePrompt: true,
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
    supportsNegativePrompt: false,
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
    // 自定义端点能力未知：保守不发 negative_prompt（多数服务会忽略，但严格的会 400）
    supportsNegativePrompt: false,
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
  '画面只有一个明确的主体，辅以少量呼应主题的辅助元素；主体位于画面上部，' +
  '下方三分之一留出安静的低对比空面；电影感侧逆光与柔和空气透视，主体有可辨的材质层次' +
  '（布纹、木纹、石刻或油画笔触），两三个主色的克制配色与细腻色阶，' +
  '有叙事感但不繁复；竖版 2:3 构图，满版无边框，缩略图仍能一眼看清主体'

/**
 * native 模式的风格模板：此时**要求**模型把书名画进画面，所以这里写排版与气质。
 * 依据来源：书籍封面设计的缩略图测试（100–160px 下标题仍可读）、单一焦点、
 * 标题负空间要一开始就留、标题是最大视觉块且与背景高对比；
 * 「不得错字/缺笔」的硬约束由代码追加。
 */
export const DEFAULT_COVER_NATIVE_STYLE =
  '专业中文书籍封面设计，竖版 2:3；书名横排居中偏上、是画面上最大的视觉块，' +
  '与背景保持明度对比；作者署名置于书名下方且字号明显更小；' +
  '画面只有一个焦点，辅以少量与内容呼应的元素，留出三成以上的安静空间；' +
  '电影感侧光与可辨的材质层次，字形清晰完整、笔画饱满，' +
  '两三个主色的克制配色，缩略图仍能读清书名'

/**
 * 历史版本的默认风格提示词。老配置把这些值存进了 settings.json，
 * normalize 时若原样命中就升级成当前默认——否则改多少次默认模板，
 * 老用户手里永远是旧禁令串（2026-11-23 实际踩到：native 模式配「不含任何文字」）。
 */
export const LEGACY_COVER_STYLE_PROMPTS: string[] = [
  '极简书籍封面背景插画，纯背景，不含任何文字、字母、数字、水印、印章、logo，低饱和古典配色，大量留白，竖版构图，画面满铺到边缘，四周无留白边框'
]

/**
 * 负向词：**只在源支持 `negative_prompt` 字段时发送**。
 *
 * 依据（都来自官方文档，不是经验之谈）：
 * - Runway Gen-4：「Negative prompts... are not supported... Including a negative prompt
 *   may result in the opposite happening.」❌"a man with no hair" → ✅"a bald man"
 * - Google：「Instead of saying 'no cars,' describe the desired scene positively」
 * - xAI：「A long avoid list is easy to ignore, and it spends the prompt on objects
 *   that then show up anyway.」
 * - Diffusers 官方示例负向词只有三个：`blurry, low quality, distorted`（保持简短）
 *
 * 因此这里只列最必要的几项，且绝不成段堆砌。
 */
export const COVER_NEGATIVE_PROMPT =
  'text, letters, numbers, typography, watermark, stamp, logo, signature'

/**
 * 不支持负向字段的源用**正面描述**占位：只描述画面里有什么，完全不提「文字」——
 * 提到就会被画出来（"no softbox" 出两个柔光箱是官方文档里的实例）。
 */
export const COVER_POSITIVE_SURFACE_HINT = '画面中只有图形、光影与材质。'

/**
 * 提示词版本：改动默认提示词或拼装逻辑时 +1，让 `covers/ai-bg/` 的旧图自然失效。
 * 不加这一步，老用户手里缓存过的封面会一直命中旧提示词的产物，
 * 改了模板也看不到变化（bookId/书名/意象都没变，哈希不变）。
 */
export const COVER_PROMPT_VERSION = 6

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

/** 封面标题排法：自动（短中文书名竖排）/ 横排 / 竖排 */
export type AiCoverTitleLayout = 'auto' | 'horizontal' | 'vertical'

export const COVER_TITLE_LAYOUTS: Array<{
  id: AiCoverTitleLayout
  name: string
  description: string
}> = [
  {
    id: 'auto',
    name: '自动',
    description: '无副标题的 2–6 字中文书名竖排，其余横排'
  },
  {
    id: 'horizontal',
    name: '横排',
    description: '书名始终横排，副标题分级放在主标题下方'
  },
  {
    id: 'vertical',
    name: '竖排',
    description: '书名逐字竖排在右侧；标题过长时自动回落横排'
  }
]

export function normalizeCoverTitleLayout(value: unknown): AiCoverTitleLayout {
  return value === 'horizontal' || value === 'vertical' ? value : 'auto'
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
