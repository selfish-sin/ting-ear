/**
 * AI 封面的**美术指导简报**：让 aux 读完书之后，像美术指导一样给出封面决策。
 *
 * 为什么需要它：书没有简介字段，直接把书名塞进 prompt，模型只能画一张
 * 「和任何书都无关的通用插画」。这里取章节标题、全书多点抽样与开头版权页，
 * 让 aux 输出：题材 / 概念 / 人物 / 主体 / 辅助元素 / 场景 / 氛围 / 媒介 / 构图 / 光线 / 配色
 * + 书名 / 作者（十三行）。
 * 画面字段由 `buildCoverPrompt` 拼进生图 prompt；书名/作者过安全闸门后再用。
 *
 * 三层保障：
 * 1. 按书缓存 + 内容指纹：同一本书只在书内容变化时重算；
 * 2. aux 未配置/失败 → 规则降级（章节标题拼线索），**不让 AI 封面失败**；
 * 3. 画面字段里禁止出现书名/作者/「封面插画」这类元词，避免模型把字画进画面。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BookData } from '../../../src/global'
import { mergeAiSettings, resolveEngine } from '../../../src/aiSettings'
import { fallbackCoverText, pickCoverAuthor, pickCoverTitle } from '../../../src/coverTitle'
import type { SettingsService } from '../settings-service'
import { LibraryStorage } from '../library-storage'
import { collectStreamText } from './llm-caller'

export interface CoverConceptResult {
  /** 给 UI 展示的一句话视觉概念（可能偏抽象，只做展示，不进 prompt） */
  concept: string
  /** 进生图 prompt 的具体画面（主体/场景），绝不使用隐喻句 */
  imagery: string
  /** 辅助模型判定的题材（一个词）；规则降级时为空 */
  genre: string
  /** 辅助模型给出的两三个主色；规则降级时为空 */
  palette: string
  /** 画面中要出现的历史/文化人物（姓名 + 时代装束或肖像形式）；空表示不画人物 */
  figures: string
  /** 服务于主体的两三个具体辅助意象（物件/符号） */
  motifs: string
  /** 场景：地点 + 年代 + 环境（如「19 世纪海德堡的旧书房，木地板与高窗」） */
  scene: string
  /** 氛围情绪：画面传递的情绪基调（如「沉静、克制、略带孤寂」） */
  mood: string
  /** 媒介/技法：铜版画、木刻、油画、石版等；只在用户未指定画风时叠加 */
  medium: string
  /** 唯一焦点主体（具体人物、物件或场景） */
  subject: string
  /** 构图：主体位置与标题安全区 */
  composition: string
  /** 光线：光源方向与色温 */
  lighting: string
  /** 最终用于封面的书名（规则清洗 + AI 纠错的安全闸门） */
  coverTitle: string
  /** 最终用于封面的作者；空串表示不画作者 */
  coverAuthor: string
  /** cache=复用已生成；aux=辅助模型生成；rules=规则降级 */
  source: 'cache' | 'aux' | 'rules'
}

/**
 * 美术指导简报：不是「一句意象」，而是把专业封面设计的决策拆成可执行的视觉指令。
 *
 * `concept` 是隐喻（指导选择、给用户看），`imagery` 才是进 prompt 的具体画面。
 * 两者必须分开：把隐喻塞进生图 prompt，模型会字面去画「守着被遗忘的店」这种抽象句子。
 */
export interface CoverConceptBrief {
  concept: string
  imagery: string
  genre: string
  palette: string
  subject: string
  /** 画面中要出现的历史/文化人物（姓名 + 时代装束或肖像形式） */
  figures: string
  /** 服务于主体的两三个具体辅助意象（物件/符号） */
  motifs: string
  /** 场景：地点 + 年代 + 环境 */
  scene: string
  /** 氛围情绪基调 */
  mood: string
  /** 媒介/技法（铜版、木刻、油画等） */
  medium: string
  composition: string
  lighting: string
  /** aux 建议的封面书名（空 = 没建议，沿用原标题） */
  suggestedTitle: string
  /** aux 建议的封面作者（空 = 没建议） */
  suggestedAuthor: string
}

export interface CoverClues {
  chapterTitles: string[]
  /** 全书多点抽样（开头 / 四分之一 / 一半 / 四分之三），每段截断后用「…」连接 */
  excerpts: string
  /** 每段抽样的起句下标，测试与排查用 */
  sampledAt: number[]
  /** 书首的版权/介绍页：作者、译者、出版社通常只在这里出现 */
  frontMatter: string
}

/** 「第X章 / Chapter 3」这类无信息量标题，不该当题材线索 */
function isGenericChapterTitle(title: string): boolean {
  return /^(?:第[一二三四五六七八九十百千万零\d]+[章节回卷篇部]|Chapter\s*\d+|Part\s*\d+|Section\s*\d+)/i.test(
    title.trim()
  )
}

/** 均匀取 count 个（首尾都取到），避免只看见开头几章 */
function sampleEvenly<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  const out: T[] = []
  for (let i = 0; i < count; i++) {
    const item = items[Math.round((i * (items.length - 1)) / (count - 1))]
    if (item !== undefined) out.push(item)
  }
  return out
}

/** 抽样窗口：太短的书整段取，不做多点（否则四个窗口全是开头那几句） */
const SAMPLE_RATIOS = [0, 0.25, 0.5, 0.75]
const SAMPLE_SENTENCES = 5
const SAMPLE_CHARS = 140

function sampleSentences(sentences: string[]): { excerpts: string; sampledAt: number[] } {
  if (sentences.length === 0) return { excerpts: '', sampledAt: [] }
  const ratios = sentences.length > SAMPLE_SENTENCES * 2 ? SAMPLE_RATIOS : [0]
  const parts: string[] = []
  const sampledAt: number[] = []
  const seen = new Set<string>()
  for (const ratio of ratios) {
    const start = Math.min(Math.max(0, sentences.length - 1), Math.floor(sentences.length * ratio))
    const text = sentences
      .slice(start, start + SAMPLE_SENTENCES)
      .join('')
      .slice(0, SAMPLE_CHARS)
      .trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    parts.push(text)
    sampledAt.push(start)
  }
  return { excerpts: parts.join(' … '), sampledAt }
}

/**
 * 从章节标题 + **全书多点抽样**取内容线索（纯函数，便于测试）。
 *
 * 只读开头是之前最大的短板：很多书的开头是版权页、序言或致谢，
 * 模型据此判断题材会跑偏。现在开头/四分之一/一半/四分之三各取几段，
 * 章节标题也均匀抽取，让辅助模型看到书的中后段在讲什么。
 */
export function collectCoverClues(book: Partial<BookData> | null | undefined): CoverClues {
  const allTitles = (book?.chapters || [])
    .map((chapter) => String(chapter?.title ?? '').trim())
    .filter(Boolean)
  const meaningful = allTitles.filter((title) => !isGenericChapterTitle(title))
  // 有意义的标题优先；整本都是「第N章」时才退回原样，至少给模型一点线索
  const chapterTitles = sampleEvenly(meaningful.length > 0 ? meaningful : allTitles, 8)

  const sentences = (book?.sentences || [])
    .map((sentence) => String(sentence ?? '').trim())
    .filter(Boolean)
  const { excerpts, sampledAt } = sampleSentences(sentences)
  // 版权页/介绍页在书首：作者、译者、出版社的署名基本只在前面这一段
  const frontMatter = sentences.slice(0, 40).join('').slice(0, 800).trim()
  return { chapterTitles, excerpts, sampledAt, frontMatter }
}

/** 规则降级：没有 aux 时也能从标题里提炼一点题材线索 */
export function buildRuleConcept(clues: CoverClues): string {
  const parts = clues.chapterTitles.slice(0, 4)
  if (parts.length === 0) return ''
  return `围绕「${parts.join('、')}」展开的场景`
}

/** 清洗 aux 输出：只留一句画面描述，去掉元词与包装 */
export function sanitizeCoverConcept(raw: string | undefined | null): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^[「『"'\s\-*•]+|[」』"'\s]+$/g, '')
    .replace(/(?:这是一|这是|画面描述[:：]?|意象描述[:：]?|封面(?:插画|设计)?[:：]?)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

/** 缓存格式版本：改 aux 输出结构、线索抽样方式或解析规则时 +1，旧缓存自动重算 */
const CONCEPT_FORMAT_VERSION = 12

function conceptFingerprint(clues: CoverClues, title: string, author: string): string {
  return createHash('sha1')
    .update(JSON.stringify({ v: CONCEPT_FORMAT_VERSION, title, author, ...clues }))
    .digest('hex')
    .slice(0, 12)
}

/**
 * 让辅助模型当**美术指导**，而不是描述员：
 * 先定一个视觉概念（单一隐喻），再给出可执行的画面指令（主体/构图/光线/配色）。
 * 依据是专业封面设计的方法论：一个想法、一个焦点、封面是问题不是答案、
 * 标题区从一开始就要留出来。
 */
const CONCEPT_SYSTEM_PROMPT =
  '你是资深中文书籍封面美术指导。先读输入的书名、作者、章节标题、版权页与原文抽样，' +
  '判断这本书真正的书名与作者，再给出封面设计决策。严格输出十三行，每行以标签开头，顺序如下：\n' +
  '书名：封面要用的书名。输入可能是文件名「标题_作者_译者_扫描版」或带 (z-library) 后缀，' +
  '只输出真正的书名（副标题可用「：」连上），去掉作者、译者、网站与版本；不超过 16 字，不得编造新书\n' +
  '作者：封面作者行。作者名可能就在书名的下划线分段里，也可能在版权页；可写「黑格尔 著，先刚 译」，' +
  '拿不准就留空，不要编造出版社\n' +
  '题材：一个词（历史、科幻、悬疑、情感、哲学、心理、商业、文学、科普等）\n' +
  '概念：一句话说出视觉隐喻（只指导选择，不会被画出来）；不要用「打开的书」「一盏灯」这类通用隐喻\n' +
  '人物：画面中要出现的历史/思想/文化人物，写「姓名 + 时代装束或肖像形式」，' +
  '如「黑格尔，19世纪学者装束的铜版肖像」「斯大林，军大衣侧影的石版画」；' +
  '只画书中核心的公共领域历史人物或家喻户晓的经典角色，不画当代在世名人，没有就留空\n' +
  '主体：画面唯一主焦点，具体人物、物件或场景，不许抽象概念\n' +
  '辅助元素：两到三个与本书内容强相关的具体意象（如天文的星盘、航海的六分仪、战争的头盔、' +
  '医学的解剖刀、音乐的琴弦），必须是该领域独有的物件，不要用书本、纸张、手稿、烛台凑数\n' +
  '场景：地点 + 年代 + 环境，写具体可画的现场（如「19 世纪海德堡的旧书房，木地板与高窗」' +
  '「雨夜的江南小巷，湿石板与纸灯笼」「天文台圆顶下的黄铜望远镜」）；' +
  '优先写该领域独有的空间（观测台、战壕、手术室、实验室、码头、剧院后台），' +
  '不要默认写书房、书屋、书桌或摊开的书\n' +
  '氛围：画面的情绪基调，两三个词（如「沉静、克制、略带孤寂」）\n' +
  '媒介：建议的绘画媒介与技法（如「铜版画」「木刻版画」「古典油画」「石版画」），' +
  '用于统一质感；不确定就留空\n' +
  '构图：主体位置，并明确哪一块留给标题\n' +
  '光线：光源方向、色温、明暗关系\n' +
  '配色：两到三个颜色词，如「墨黑、旧金与朱砂」\n' +
  '要求：一个主焦点加少量辅助元素，形成有层次的叙事，不要随机拼贴；' +
  '缩到 120px 宽时主体与标题区仍要成立。' +
  '画面禁止把书、纸张、手稿、书房、书屋、书桌、书架、图书馆当作默认意象；' +
  '只有当本书主题确实是书籍史、阅读、出版或印刷时才可用。' +
  '每个物件都要能对应正文抽样里的具体内容，不同书必须落到不同领域的物证上。' +
  '画面相关各行不要出现书名、作者或任何文字，不要写「封面」「插画」「设计」这类词，不要解释。'

/** 清洗单个标签字段：去装饰符号、句末标点，限长 */
function sanitizeBriefField(raw: string, max: number): string {
  return String(raw ?? '')
    .replace(/^[*\-•\s]+/, '')
    .replace(/[「『"']+$/g, '')
    .replace(/[。；;，,、\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/**
 * 解析美术指导简报。兼容上一版三行格式（题材/意象/配色）；
 * 模型完全没按格式时，退化为「取最长一行当概念」——
 * 宁可用一句能画的描述，也不因为格式不对把整张封面判死。
 */
export function parseCoverBrief(raw: string | undefined | null): CoverConceptBrief {
  const text = String(raw ?? '').replace(/\r/g, '')
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const take = (label: RegExp, max: number): string => {
    const line = lines.find((item) => label.test(item))
    return line ? sanitizeBriefField(line.replace(label, ''), max) : ''
  }
  const genre = take(/^题材\s*[:：]\s*/, 12)
  const idea = take(/^概念\s*[:：]\s*/, 60)
  const imageryLine = take(/^意象\s*[:：]\s*/, 80)
  const subject = take(/^主体\s*[:：]\s*/, 40)
  const figures = take(/^人物\s*[:：]\s*/, 60)
  const motifs = take(/^辅助元素\s*[:：]\s*/, 60)
  const scene = take(/^场景\s*[:：]\s*/, 60)
  const mood = take(/^氛围\s*[:：]\s*/, 40)
  const medium = take(/^媒介\s*[:：]\s*/, 30)
  const composition = take(/^构图\s*[:：]\s*/, 60)
  const lighting = take(/^光线\s*[:：]\s*/, 50)
  const palette = take(/^配色\s*[:：]\s*/, 30)
  const suggestedTitle = take(/^书名\s*[:：]\s*/, 30)
  const suggestedAuthor = take(/^作者\s*[:：]\s*/, 40)
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), '')
  const structured =
    genre || palette || subject || composition || lighting || idea || suggestedTitle ||
    figures || motifs || scene || mood || medium
  const fallback = structured ? '' : longest
  const concept = sanitizeCoverConcept(idea || imageryLine || subject || fallback)
  // 进 prompt 用具体画面，绝不回落到隐喻概念句（隐喻会被生图模型字面画出来）
  const imagery = sanitizeCoverConcept(imageryLine || subject || fallback)
  return {
    concept,
    imagery,
    genre,
    palette,
    subject,
    figures,
    motifs,
    scene,
    mood,
    medium,
    composition,
    lighting,
    suggestedTitle,
    suggestedAuthor
  }
}

/** 书籍类默认意象：很多模型给每本书都画书房/摊开的书/纸张，需要识别并清掉 */
const BOOKISH_VISUAL =
  /(?:摊开|翻开|打开|合上|堆叠|一摞)?(?:的)?(?:书页|书本|书籍|书堆|书脊|书桌|书房|书屋|书架|图书馆|阅览室|手稿|文稿|纸张|纸页|书)|阅读/g
const BOOKISH_EXEMPT = /(出版|印刷|书籍|阅读|图书馆|文献|版本|书史|文字)/

/** 这一版简报是不是又落回「书房/摊开的书/纸张」的通用套路 */
export function looksBookishCliché(
  brief: Pick<
    CoverConceptBrief,
    'concept' | 'subject' | 'motifs' | 'scene' | 'genre' | 'suggestedTitle'
  >
): boolean {
  // 书本身就是书籍史/阅读/出版主题时才允许书籍意象
  if (BOOKISH_EXEMPT.test(`${brief.genre || ''}${brief.suggestedTitle || ''}`)) return false
  const text = [brief.concept, brief.subject, brief.motifs, brief.scene]
    .filter(Boolean)
    .join(' ')
  const hits = text.match(BOOKISH_VISUAL)?.length ?? 0
  return hits >= 2 || /(书房|书屋|书桌|图书馆|阅览室|摊开的书|打开的书|翻开的书)/.test(text)
}

function stripBookishField(text: string): string {
  return text
    .replace(BOOKISH_VISUAL, '')
    .replace(/[，、；;,]{2,}/g, '，')
    .replace(/^[，、；;,\s]+|[，、；;,\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * 仍然落回书籍套路时的兜底：清掉会进 prompt 的书籍意象字段，
 * 让方向选择改走主体/人物，避免整张图继续围绕书桌和纸。
 * `concept` 只做展示、不进 prompt，保留原句不动。
 */
export function sanitizeBookishBrief(brief: CoverConceptBrief): CoverConceptBrief {
  if (!looksBookishCliché(brief)) return brief
  const cleanList = (text: string): string =>
    text
      .split(/[、，,；;]/)
      .map((segment) => segment.trim())
      .filter(Boolean)
      .map((segment) => {
        // 整段被书籍意象“吃掉”大半时直接丢段，避免留下「安静的旧」这种残句
        if (!segment.match(BOOKISH_VISUAL)) return segment
        const cleaned = stripBookishField(segment)
        return cleaned.length >= Math.max(6, Math.ceil(segment.length * 0.6)) ? cleaned : ''
      })
      .filter((item) => item.length >= 2)
      .join('、')
  const subject = stripBookishField(brief.subject)
  // 场景按分段清理：整段都在讲书房/书桌就整段丢掉，不做半截拼接
  const scene = cleanList(brief.scene).replace(/、/g, '，')
  return {
    ...brief,
    subject: subject.length >= 2 ? subject : '',
    motifs: cleanList(brief.motifs),
    scene: scene.length >= 4 ? scene : '',
    imagery: stripBookishField(brief.imagery)
  }
}

function writeConceptCache(
  path: string,
  fingerprint: string,
  brief: CoverConceptBrief
): void {
  const dir = dirname(path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${fingerprint}\n${JSON.stringify(brief)}`, 'utf8')
  renameSync(tmp, path)
}

function readBriefField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 读缓存：新格式是 JSON；旧格式（更早的纯文本 / 上一版三行）缺的字段按空处理 */
function parseConceptCache(body: string): CoverConceptBrief | null {
  try {
    const parsed = JSON.parse(body) as Partial<CoverConceptBrief>
    const concept = readBriefField(parsed.concept)
    if (!concept) return null
    return {
      concept,
      // 旧缓存没有 imagery：当时的 concept 本身就是具体意象，可安全回退；
      // 新缓存若 imagery 被去套路清空，则保持空，不能回退到可能是书籍套路的 concept
      imagery:
        typeof parsed.imagery === 'string' ? parsed.imagery.trim() : concept,
      genre: readBriefField(parsed.genre),
      palette: readBriefField(parsed.palette),
      subject: readBriefField(parsed.subject),
      figures: readBriefField(parsed.figures),
      motifs: readBriefField(parsed.motifs),
      scene: readBriefField(parsed.scene),
      mood: readBriefField(parsed.mood),
      medium: readBriefField(parsed.medium),
      composition: readBriefField(parsed.composition),
      lighting: readBriefField(parsed.lighting),
      suggestedTitle: readBriefField(parsed.suggestedTitle),
      suggestedAuthor: readBriefField(parsed.suggestedAuthor)
    }
  } catch {
    return {
      concept: body,
      imagery: body,
      genre: '',
      palette: '',
      subject: '',
      figures: '',
      motifs: '',
      scene: '',
      mood: '',
      medium: '',
      composition: '',
      lighting: '',
      suggestedTitle: '',
      suggestedAuthor: ''
    }
  }
}

/**
 * 取这本书的画面意象（先查缓存，缓存含内容指纹，书内容变了自动重算）。
 */
export async function resolveCoverConcept(
  deps: {
    getDataDir: () => string
    settingsService: SettingsService
    log: (level: 'error' | 'warn' | 'info', message: string) => void
  },
  input: { bookId: string; title: string; author?: string }
): Promise<CoverConceptResult> {
  const book = new LibraryStorage(deps.getDataDir).loadSingleBook(input.bookId)
  const clues = collectCoverClues(book)
  const author = String(input.author ?? book?.author ?? '').trim()
  const fingerprint = conceptFingerprint(clues, input.title, author)
  const cachePath = join(deps.getDataDir(), 'covers', 'ai-concept', `${input.bookId}.txt`)
  // 兜底值只用最简解析（首个下划线前当书名、第二段像人名当作者）；
  // 真正的书名/作者判断交给 aux，规则不做语义猜测。
  const fallbackText = fallbackCoverText(input.title, author)
  const ruleTitle = fallbackText.title || input.title.trim()
  const ruleAuthor = fallbackText.author
  /** 把 AI 建议过一遍安全闸门：允许纠错，不允许换书 */
  const finalize = (
    brief: CoverConceptBrief,
    source: CoverConceptResult['source']
  ): CoverConceptResult => ({
    ...brief,
    coverTitle: pickCoverTitle(ruleTitle, brief.suggestedTitle),
    coverAuthor: pickCoverAuthor(ruleAuthor, brief.suggestedAuthor),
    source
  })

  if (existsSync(cachePath)) {
    try {
      const [cachedHash, ...lines] = readFileSync(cachePath, 'utf8').split('\n')
      const body = lines.join('\n').trim()
      if (cachedHash === fingerprint && body) {
        const cached = parseConceptCache(body)
        if (cached) return finalize(cached, 'cache')
      }
    } catch {
      // 坏缓存当 miss 重算，不让一本坏文件卡住封面
    }
  }

  const fallback = buildRuleConcept(clues)
  const rulesResult = (): CoverConceptResult => ({
    concept: fallback,
    imagery: fallback,
    genre: '',
    palette: '',
    subject: '',
    figures: '',
    motifs: '',
    scene: '',
    mood: '',
    medium: '',
    composition: '',
    lighting: '',
    coverTitle: ruleTitle,
    coverAuthor: ruleAuthor,
    source: 'rules'
  })
  const config = resolveEngine(mergeAiSettings(deps.settingsService.get().ai), 'aux')
  if (!config.baseUrl?.trim() || !config.model?.trim()) {
    return rulesResult()
  }

  const controller = new AbortController()
  // aux 走云端：非思考型 25s 足够；思考型模型要先想几秒到几十秒，放宽到 40s。
  // 超时仍降级规则线索，不阻断封面。
  const timer = setTimeout(() => controller.abort(), 40_000)
  try {
    const baseLines = [
      `书名：${input.title}`,
      author ? `作者：${author}` : '',
      `开头版权/介绍页：${clues.frontMatter || '（无）'}`,
      `章节标题：${clues.chapterTitles.join('、') || '（无）'}`,
      `原文抽样（开头/中段/后段）：${clues.excerpts || '（无）'}`
    ].filter(Boolean)
    // 十三行（画面十一行 + 书名 + 作者）约 520 token；上限 2000 是给思考型模型留预算，
    // 非思考型出完就 stop。能关思考的厂商一律关掉（实测 2.8s vs 9s）。
    const callAux = (extra?: string) =>
      collectStreamText(
        config,
        [
          { role: 'system', content: CONCEPT_SYSTEM_PROMPT },
          { role: 'user', content: [...baseLines, extra || ''].filter(Boolean).join('\n') }
        ],
        controller.signal,
        { maxTokens: 2000, disableThinking: true }
      )
    let brief = parseCoverBrief(await callAux())
    if (brief.concept && looksBookishCliché(brief)) {
      // 通用意象（书房/摊开的书/纸张）换一批重试一次；仍命中就清字段，不让它进 prompt
      deps.log('warn', `AI 封面意象落回书籍套路，换一批重试 book=${input.bookId}`)
      const retry = parseCoverBrief(
        await callAux(
          '上一版又用了书、纸张、手稿或书房。请换成本书所属领域独有的具体物件与场景' +
            '（例如星盘、六分仪、解剖刀、乐器、机械零件），不要再用任何书籍类意象。'
        )
      )
      if (retry.concept) brief = retry
      brief = sanitizeBookishBrief(brief)
    }
    if (!brief.concept) {
      deps.log('warn', `AI 封面意象为空，降级到章节标题线索 book=${input.bookId}`)
      return rulesResult()
    }
    try {
      writeConceptCache(cachePath, fingerprint, brief)
    } catch (error) {
      // 缓存写失败不影响本次生成；下次会重新调 aux，可接受
      deps.log('warn', `AI 封面意象缓存写入失败 book=${input.bookId}：${String(error)}`)
    }
    return finalize(brief, 'aux')
  } catch (error) {
    deps.log('warn', `AI 封面意象生成失败，降级到章节标题线索 book=${input.bookId}：${String(error)}`)
    return rulesResult()
  } finally {
    clearTimeout(timer)
  }
}
