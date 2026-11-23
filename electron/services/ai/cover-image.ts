/**
 * AI 书籍封面：**只生成背景插画**，文字由渲染层 canvas 叠加。
 *
 * 设计依据（`D:/projects/batch_ocr/core/generation/cover.py` 实测结论）：
 * 1. prompt 不把书名当正文文字，明确要求「纯背景、无任何文字」——模型见到书名字符
 *    容易把字画进画面（中文尤甚），而文字必须由程序排才可控；
 * 2. 背景按书名/作者/模型/风格哈希缓存，重跑只重新叠字，不重复烧额度；
 * 3. 免费档有长读超时，超过 90s 视为不可用。
 *
 * 与参考实现的**刻意差异**：失败不静默退回程序化模板。这里的触发点是用户主动点击，
 * 静默换成程序化封面等于骗人，必须把失败原因返回给界面。
 *
 * 请求走 `llm-caller` 的传输自动路由（代理↔直连），与嵌入请求同一套规则：
 * 用户开着失效代理时，生图请求也要能落到直连，否则整条链路直接死。
 */
import axios from 'axios'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AiCoverImageSettings } from '../../../src/global'
import type { CoverArtDirection, CoverFraming } from '../../../src/coverArtDirections'
import {
  COVER_NEGATIVE_PROMPT,
  COVER_POSITIVE_SURFACE_HINT,
  COVER_PROMPT_VERSION,
  DEFAULT_COVER_NATIVE_STYLE,
  DEFAULT_COVER_STYLE_PROMPT,
  coverProviderMeta,
  type CoverTextMode
} from '../../../src/coverProviders'
import {
  preprocessCoverAuthor,
  preprocessCoverTitle,
  shouldSplitCoverTitle
} from '../../../src/coverTitle'
import {
  AiServiceError,
  axiosDirectOption,
  axiosProxyOption,
  errorCodeForStatus,
  normalizeBaseUrl,
  resolveTransportOrder,
  runWithTransportFallback,
  type ModelTransport
} from './llm-caller'

/** 免费档偶发长读超时（batch_ocr demo 遇过 180s×2），超过这个等待就该报错 */
export const COVER_IMAGE_TIMEOUT_MS = 90_000
/** 下载服务商返回的临时图片 URL 的超时 */
const COVER_DOWNLOAD_TIMEOUT_MS = 30_000

export interface CoverBackgroundResult {
  blob: Buffer
  cached: boolean
  /** 背景缓存文件名（不含目录），排查与日志用 */
  cacheFile: string
}

/** 生图相关的可展示错误（message 直接给用户看，不包内部堆栈） */
export class CoverImageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CoverImageError'
  }
}

/** 书名/作者进 prompt 前的清洗：去换行、模板噪音、控制长度（防 prompt 注入与超长） */
export function sanitizeCoverSubject(raw: string | undefined, max = 80): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[`${}<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** 轻量哈希：给环境轮换用，保证同一本书每次选到同一环境 */
function hashText(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0
  return Math.abs(hash)
}

/** 辅助模型当美术指导给出的设计决策（`resolveCoverConcept` 的产物） */
export interface CoverPromptBrief {
  genre?: string
  palette?: string
  subject?: string
  /** 画面中要出现的历史/文化人物（姓名 + 时代装束或肖像形式） */
  figures?: string
  /** 服务于主体的两三个具体辅助意象（物件/符号） */
  motifs?: string
  /** 场景：地点 + 年代 + 环境 */
  scene?: string
  /** 氛围情绪基调 */
  mood?: string
  /** 媒介/技法（铜版、木刻、油画等） */
  medium?: string
  /** 艺术方向：决定表现物（人物/静物/场景/符号）与取景气质 */
  artDirection?: CoverArtDirection
  /** 取景：与方向正交，避免所有封面把主体放在同一位置 */
  framing?: CoverFraming
  composition?: string
  lighting?: string
}

/**
 * 拼生图 prompt。两种文字策略：
 *
 * - `overlay`（默认）：书名/作者 + **内容意象**组成创作主题，并要求画面只有图形与光影——
 *   文字一律由渲染层 canvas 叠加，模型只负责画；
 * - `native`：书名/作者用「」显式标注并限定「只出现这两处文字」，靠模型自身的
 *   中文渲染能力排版（CogView-4 / Qwen-Image 这类）。错字风险由用户验收。
 *
 * 切题：`brief` 是辅助模型读完本书后的美术指导简报（题材/主体/构图/光线/配色），
 * 拼进 prompt 让画面落在正确的视觉语境里。用户自填画风时完全不叠加，
 * 免得「水墨山水」和「科幻冷调金属」互相打架。
 */
export function buildCoverPrompt(
  title: string,
  author: string | undefined,
  stylePrompt: string | undefined,
  textMode: CoverTextMode = 'overlay',
  concept?: string,
  brief?: CoverPromptBrief
): string {
  const subject = sanitizeCoverSubject(preprocessCoverTitle(title)) || '一本中文书'
  const by = sanitizeCoverSubject(preprocessCoverAuthor(author), 40)
  const imagery = sanitizeCoverSubject(concept, 100)
  const custom = (stylePrompt || '').trim()
  // 艺术方向只在不填画风时生效：用户自填画风 = 以用户为准
  const direction = custom ? undefined : brief?.artDirection
  const genre = custom ? '' : sanitizeCoverSubject(brief?.genre, 12)
  const palette =
    (custom ? '' : sanitizeCoverSubject(brief?.palette, 30)) || direction?.palette || ''
  const focus = custom ? '' : sanitizeCoverSubject(brief?.subject, 40)
  const figures = custom ? '' : sanitizeCoverSubject(brief?.figures, 60)
  const motifs = custom ? '' : sanitizeCoverSubject(brief?.motifs, 60)
  const scene = custom ? '' : sanitizeCoverSubject(brief?.scene, 60)
  const mood = custom ? '' : sanitizeCoverSubject(brief?.mood, 40)
  // 方向自带媒介/光线/结构：优先于简报，避免每本书都落在同一种画法与明暗里
  const medium = direction ? direction.medium : custom ? '' : sanitizeCoverSubject(brief?.medium, 30)
  const composition = direction
    ? [brief?.framing?.phrase, direction.composition].filter(Boolean).join('；')
    : custom
      ? ''
      : sanitizeCoverSubject(brief?.composition, 60)
  const lighting = direction ? direction.lighting : custom ? '' : sanitizeCoverSubject(brief?.lighting, 50)
  const directionHint = direction ? sanitizeCoverSubject(direction.promptHint, 80) : ''
  // 表现物必须跟着方向走：非人物方向不再把人物写进 prompt，也不拿人物当意象
  const sourceText =
    direction?.source === 'figures'
      ? figures
      : direction?.source === 'motifs'
        ? motifs
        : direction?.source === 'scene'
          ? scene
          : direction?.source === 'subject'
            ? focus
            : ''
  const renderImagery = direction ? sourceText || focus || imagery : imagery
  // 环境轮换：非场景方向不再照搬 aux 的「旧书房」，改用方向自带的环境库；
  // 场景方向才以书里的现场为主，环境库只做兜底。
  const environment = direction
    ? direction.source === 'scene'
      ? scene || direction.environments[hashText(`${title}|${author || ''}`) % direction.environments.length]
      : direction.environments[
          hashText(`${title}|${author || ''}|${direction.id}`) % direction.environments.length
        ]
    : ''
  const commonParts: string[] = []
  if (genre) commonParts.push(`题材气质（${genre}）`)
  if (directionHint) commonParts.push(directionHint)
  if (direction) {
    if (direction.source === 'figures' && figures) commonParts.push(`画面人物：${figures}`)
    if (direction.source === 'motifs' && (motifs || focus)) {
      commonParts.push(`画面主体：${motifs || focus}`)
    }
    if (direction.source === 'scene' && (scene || focus)) {
      commonParts.push(`场景主体：${scene || focus}`)
    }
    if (direction.source === 'subject' && (focus || motifs)) {
      commonParts.push(`唯一焦点是${focus || motifs}`)
    }
    // 辅助意象只在人物/场景方向补一层，避免符号/局部方向被塞满
    if ((direction.source === 'figures' || direction.source === 'scene') && motifs) {
      commonParts.push(`辅助意象：${motifs}`)
    }
    if (direction.source !== 'scene' && environment) commonParts.push(`环境：${environment}`)
  } else {
    if (figures) commonParts.push(`画面人物：${figures}`)
    // 意象句与主体相同时不重复描述一遍
    if (focus && focus !== imagery) commonParts.push(`唯一焦点是${focus}`)
    if (motifs) commonParts.push(`辅助意象：${motifs}`)
    if (scene) commonParts.push(`场景：${scene}`)
  }
  if (mood) commonParts.push(`氛围：${mood}`)
  if (medium) commonParts.push(`绘画媒介：${medium}`)
  if (lighting) commonParts.push(`光线：${lighting}`)
  if (palette) commonParts.push(`配色以${palette}为主`)
  const commonLine = commonParts.length > 0 ? `${commonParts.join('；')}。` : ''
  // native 的书名位置由模板决定（居中偏上）；再塞「标题区留下方」的构图会和它打架
  const compositionLine =
    textMode === 'native' || !composition ? '' : `构图：${composition}。`

  if (textMode === 'native') {
    const style = custom || DEFAULT_COVER_NATIVE_STYLE
    return (
      `${style}。${commonLine}书名：「${subject}」${by ? `；作者：「${by}」` : ''}。` +
      `${renderImagery ? `画面意象：${renderImagery}。` : ''}` +
      `${shouldSplitCoverTitle(subject) ? '书名超过八个字时按语义断成两行，不要截断。' : ''}` +
      '画面中只出现书名与作者行这两处文字（作者行可能带译者），不得出现错字、缺笔、乱码、副标题、出版社、印章或任何其他文字。'
    )
  }

  const style = custom || DEFAULT_COVER_STYLE_PROMPT
  // 否定词不进正向 prompt：Runway 明说写了负向描述可能反着来，Google / xAI 也建议
  // 用正向描述替代 avoid 清单。支持 negative_prompt 字段的源由 buildRequestBody 单独发送，
  // 其余源（单 prompt 模型）只能靠这条纯正向描述把画面引向「图形/光影/材质」。
  return (
    `${style}。${commonLine}${compositionLine}为「${subject}」${by ? `（${by}）` : ''}创作封面背景：` +
    `${renderImagery || '以这本书的题材与气质为画面主题'}。` +
    COVER_POSITIVE_SURFACE_HINT
  )
}

/**
 * 背景缓存键（内容寻址）：模型/尺寸/风格/书名/作者任一变化即视为不同封面。
 * 换风格提示词后旧缓存自然失效，不需要手动清目录。
 */
export function coverBackgroundCacheKey(
  cfg: Pick<AiCoverImageSettings, 'model' | 'size' | 'stylePrompt' | 'textMode'>,
  title: string,
  author: string,
  concept = '',
  briefKey = ''
): string {
  // textMode 与 concept 都必须参与：同一本书的两种策略、以及书内容变化后重算的意象，
  // 都对应完全不同的图；不参与会让旧图一直命中、用户以为「内容意象没生效」。
  // 版本号也参与：改了提示词模板/拼装方式后，旧缓存必须自然失效。
  // briefKey 让美术指导的主体/构图/光线变化时也换图（换 aux 模型会重写简报）。
  const seed = [
    COVER_PROMPT_VERSION,
    cfg.model,
    cfg.size,
    cfg.stylePrompt,
    cfg.textMode,
    title,
    author,
    sanitizeCoverSubject(concept, 100),
    briefKey
  ].join('|')
  return createHash('sha1').update(seed, 'utf8').digest('hex').slice(0, 16)
}

/** 只认真正的图片字节：防把 JSON 错误体当 png 写进缓存 */
function isImageBuffer(buf: Buffer): boolean {
  if (buf.length < 12) return false
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  const webp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  return png || jpg || webp
}

function writeFileAtomic(path: string, blob: Buffer): void {
  const dir = dirname(path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, blob)
  renameSync(tmp, path)
}

/** 从各家响应里取出图片：b64 优先，其次 url（硅基流动是 `images[].url`） */
export function extractCoverImagePayload(data: unknown): { b64?: string; url?: string } {
  const root = data as
    | {
        data?: Array<{ b64_json?: string; b64?: string; url?: string }>
        images?: Array<{ b64_json?: string; b64?: string; url?: string }>
      }
    | undefined
  const first = root?.data?.[0] ?? root?.images?.[0]
  if (!first) return {}
  const b64 =
    typeof first.b64_json === 'string' ? first.b64_json : typeof first.b64 === 'string' ? first.b64 : ''
  const url = typeof first.url === 'string' ? first.url : ''
  return { ...(b64 ? { b64 } : {}), ...(url ? { url } : {}) }
}

/** HTTP 失败 → 可读中文（Key/额度/地址三类最常见，单独给建议） */
function describeHttpFailure(status: number, body: unknown): string {
  let detail = ''
  if (typeof body === 'string') detail = body.slice(0, 200)
  else if (body && typeof body === 'object') {
    try {
      detail = JSON.stringify(body).slice(0, 200)
    } catch {
      detail = ''
    }
  }
  if (status === 401 || status === 403) {
    return `生图服务鉴权失败（HTTP ${status}）：API Key 无效或无该模型权限${detail ? `｜${detail}` : ''}`
  }
  if (status === 429) return '生图服务额度或频率受限（HTTP 429），稍后再试或换一个生图源'
  if (status === 404) {
    return `生图端点不存在（HTTP 404）：检查 API 地址是否需要带 /v1 或 /v4${detail ? `｜${detail}` : ''}`
  }
  return `生图服务返回 HTTP ${status}${detail ? `：${detail}` : ''}`
}

function toCoverError(error: unknown): CoverImageError {
  if (error instanceof CoverImageError) return error
  if (error instanceof AiServiceError) {
    if (error.code === 'network_error') {
      return new CoverImageError('生图服务网络不可达（已尝试本机代理与直连）')
    }
    if (error.code === 'auth_failed') {
      return new CoverImageError('生图服务鉴权失败：API Key 无效或无权限')
    }
    if (error.code === 'rate_limited') {
      return new CoverImageError('生图服务额度或频率受限，稍后再试')
    }
    return new CoverImageError(error.message)
  }
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED' || /timeout/i.test(error.message)) {
      return new CoverImageError(
        `生图请求超时（>${Math.round(COVER_IMAGE_TIMEOUT_MS / 1000)}s），免费档偶发长读超时，可重试或换源`
      )
    }
    if (error.response) {
      return new CoverImageError(describeHttpFailure(error.response.status, error.response.data))
    }
    const reason = error.cause ? String((error.cause as { message?: string }).message || '') : ''
    return new CoverImageError(`生图服务网络不可达（已尝试本机代理与直连）${reason ? `：${reason}` : ''}`)
  }
  if (error instanceof Error) return new CoverImageError(error.message)
  return new CoverImageError(String(error))
}

/** 一次 POST（按传输通道分派；axios 隐式读 env 代理被显式关掉） */
async function postImagesOnce(
  transport: ModelTransport,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>
): Promise<unknown> {
  try {
    const resp = await axios.post(url, body, {
      headers,
      timeout: COVER_IMAGE_TIMEOUT_MS,
      ...(transport === 'proxy' ? axiosProxyOption() : axiosDirectOption())
    })
    return resp.data
  } catch (error) {
    if (axios.isAxiosError(error) && error.response) {
      throw new AiServiceError(
        errorCodeForStatus(error.response.status),
        describeHttpFailure(error.response.status, error.response.data),
        error.response.status
      )
    }
    // 网络层失败归一成 AiServiceError，传输编排才会换另一条通道重试
    if (error instanceof AiServiceError) throw error
    throw new AiServiceError('network_error', toCoverError(error).message)
  }
}

/** 下载服务商返回的临时 URL（硅基流动 url 只有 1 小时有效，必须立刻转存） */
async function downloadImageOnce(transport: ModelTransport, url: string): Promise<Buffer> {
  try {
    const resp = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: COVER_DOWNLOAD_TIMEOUT_MS,
      maxRedirects: 3,
      ...(transport === 'proxy' ? axiosProxyOption() : axiosDirectOption())
    })
    return Buffer.from(resp.data as ArrayBuffer)
  } catch (error) {
    throw new AiServiceError('network_error', `下载生成的图片失败：${toCoverError(error).message}`)
  }
}

function validateConfig(cfg: AiCoverImageSettings): void {
  if (!cfg.apiKey?.trim()) throw new CoverImageError('未填写生图 API Key（设置 → 模型 → 封面插画）')
  if (!cfg.baseUrl?.trim()) throw new CoverImageError('未填写生图 API 地址')
  if (!cfg.model?.trim()) throw new CoverImageError('未填写生图模型名')
}

/** 组装 /images/generations 请求体（导出供测试验证按源分流） */
export function buildRequestBody(
  cfg: AiCoverImageSettings,
  prompt: string
): Record<string, unknown> {
  const meta = coverProviderMeta(cfg.provider)
  const body: Record<string, unknown> = {
    model: cfg.model,
    prompt,
    // 尺寸字段名按源区分（硅基流动是 image_size）——写错不报错，只会拿到方图
    [meta.sizeField]: cfg.size
  }
  // GPT Image 2.x：response_format 是退役参数（模型总是返回 b64），发了可能 400；
  // quality 默认 auto 会按模型自动降档，封面要显式要 high 才有细节。
  const isGptImage = /^gpt-image/i.test(cfg.model)
  // 不支持的源带上 response_format 会 400，按源声明而不是一律带
  if (meta.supportsB64 && !isGptImage) body.response_format = 'b64_json'
  if (isGptImage) {
    body.quality = 'high'
    body.output_format = 'png'
  }
  // 负向约束只发给官方声明支持 negative_prompt 字段的源；单 prompt 模型把否定词
  // 写进去可能 400，或者干脆出反效果（Runway 文档明确警告过）。
  if (meta.supportsNegativePrompt) body.negative_prompt = COVER_NEGATIVE_PROMPT
  return body
}

/** 发一次生图请求并拿到图片字节（不含缓存逻辑） */
async function requestCoverImage(cfg: AiCoverImageSettings, prompt: string): Promise<Buffer> {
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/images/generations`
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    'Content-Type': 'application/json'
  }
  // 硅基流动默认给图打显式「AI 生成」水印；传 0 关闭（本应用会自行叠字，属下游加工）
  if (cfg.provider === 'siliconflow') headers['X-Enable-Watermark'] = '0'

  try {
    const order = resolveTransportOrder(cfg.baseUrl)
    const payload = await runWithTransportFallback(
      order,
      cfg.baseUrl,
      new AbortController().signal,
      (kind) => postImagesOnce(kind, url, buildRequestBody(cfg, prompt), headers)
    )

    const { b64, url: imageUrl } = extractCoverImagePayload(payload)
    let blob: Buffer
    if (b64) {
      blob = Buffer.from(b64, 'base64')
    } else if (imageUrl) {
      // 临时 URL 可能在另一个 host 上，按它自己的传输记忆选通道
      blob = await runWithTransportFallback(
        resolveTransportOrder(imageUrl),
        imageUrl,
        new AbortController().signal,
        (kind) => downloadImageOnce(kind, imageUrl)
      )
    } else {
      throw new CoverImageError('生图服务返回里没有图片（既无 b64_json 也无 url），检查模型是否为生图模型')
    }

    if (!isImageBuffer(blob)) {
      throw new CoverImageError('生图服务返回的内容不是图片，已丢弃（未写入缓存）')
    }
    return blob
  } catch (error) {
    throw toCoverError(error)
  }
}

/** 同一份缓存键的并发请求只发一次（批量里同一本书被连点两次不重复烧额度） */
const inflight = new Map<string, Promise<CoverBackgroundResult>>()

/**
 * 取 AI 背景图（先查缓存）。失败抛 `CoverImageError`，由 IPC 层转成 `{ok:false, error}`。
 *
 * `cacheDir` = 数据目录下的 `covers/`：背景落 `covers/ai-bg/<key>.png`，
 * 与最终封面 `<bookId>.png` 分开，换书/换书名不会互相覆盖。
 */
export async function generateCoverBackground(
  cfg: AiCoverImageSettings,
  subject: { title: string; author?: string; concept?: string; brief?: CoverPromptBrief },
  options: { cacheDir: string; ignoreCache?: boolean }
): Promise<CoverBackgroundResult> {
  validateConfig(cfg)
  const title = sanitizeCoverSubject(preprocessCoverTitle(subject.title)) || '未命名'
  const author = sanitizeCoverSubject(preprocessCoverAuthor(subject.author), 40)
  const concept = sanitizeCoverSubject(subject.concept, 100)
  const brief = subject.brief
  const briefKey = brief
    ? [
        brief.genre,
        brief.subject,
        brief.figures,
        brief.motifs,
        brief.scene,
        brief.mood,
        brief.medium,
        brief.artDirection?.id,
        brief.framing?.id,
        brief.composition,
        brief.lighting,
        brief.palette
      ].join('|')
    : ''
  const key = coverBackgroundCacheKey(cfg, title, author, concept, briefKey)
  const cacheFile = `${key}.png`
  const cachePath = join(options.cacheDir, 'ai-bg', cacheFile)

  if (!options.ignoreCache && existsSync(cachePath)) {
    const blob = readFileSync(cachePath)
    // 半截/损坏缓存当 miss 重生成，不让坏文件永久卡住这本书
    if (blob.length > 0 && isImageBuffer(blob)) return { blob, cached: true, cacheFile }
  }

  const running = inflight.get(cachePath)
  if (running) {
    const shared = await running
    return { ...shared, cached: true }
  }

  const task = (async (): Promise<CoverBackgroundResult> => {
    const blob = await requestCoverImage(
      cfg,
      buildCoverPrompt(title, author, cfg.stylePrompt, cfg.textMode, concept, brief)
    )
    writeFileAtomic(cachePath, blob)
    return { blob, cached: false, cacheFile }
  })()

  inflight.set(cachePath, task)
  try {
    return await task
  } finally {
    inflight.delete(cachePath)
  }
}

/** 设置页「测试生成」：不写缓存、用固定示例书名 */
export async function testCoverBackground(cfg: AiCoverImageSettings): Promise<Buffer> {
  validateConfig(cfg)
  return requestCoverImage(
    cfg,
    buildCoverPrompt('示例书名', '', cfg.stylePrompt, cfg.textMode, '雨夜旧书店里一盏未熄的灯')
  )
}
