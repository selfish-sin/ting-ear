/**
 * AI 封面的**画面意象**：把书的内容压成一句可画的场景描述。
 *
 * 为什么需要它：书没有简介字段，直接把书名塞进 prompt，模型只能画一张
 * 「和任何书都无关的通用插画」。这里从章节标题与正文开头取线索，用现有
 * aux 引擎（与大纲/章节名同一台、通常很便宜）压成一句 20–45 字的意象，
 * 再由 `buildCoverPrompt` 拼进生图 prompt。
 *
 * 三层保障：
 * 1. 按书缓存 + 内容指纹：同一本书只在书内容变化时重算；
 * 2. aux 未配置/失败 → 规则降级（章节标题拼线索），**不让 AI 封面失败**；
 * 3. 意象里禁止出现书名/作者/「封面插画」这类元词，避免模型把字画进画面。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BookData } from '../../../src/global'
import { mergeAiSettings, resolveEngine } from '../../../src/aiSettings'
import type { SettingsService } from '../settings-service'
import { LibraryStorage } from '../library-storage'
import { collectStreamText } from './llm-caller'

export interface CoverConceptResult {
  concept: string
  /** 辅助模型判定的题材（一个词）；规则降级时为空 */
  genre: string
  /** 辅助模型给出的两三个主色；规则降级时为空 */
  palette: string
  /** cache=复用已生成；aux=辅助模型生成；rules=规则降级 */
  source: 'cache' | 'aux' | 'rules'
}

/** aux 一次输出三行：题材 / 意象 / 配色 */
export interface CoverConceptBrief {
  concept: string
  genre: string
  palette: string
}

export interface CoverClues {
  chapterTitles: string[]
  opening: string
}

/** 「第X章 / Chapter 3」这类无信息量标题，不该当题材线索 */
function isGenericChapterTitle(title: string): boolean {
  return /^(?:第[一二三四五六七八九十百千万零\d]+[章节回卷篇部]|Chapter\s*\d+|Part\s*\d+|Section\s*\d+)/i.test(
    title.trim()
  )
}

/** 从章节标题 + 开头正文取内容线索（纯函数，便于测试） */
export function collectCoverClues(book: Partial<BookData> | null | undefined): CoverClues {
  const allTitles = (book?.chapters || [])
    .map((chapter) => String(chapter?.title ?? '').trim())
    .filter(Boolean)
  const meaningful = allTitles.filter((title) => !isGenericChapterTitle(title))
  // 有意义的标题优先；整本都是「第N章」时才退回原样，至少给模型一点线索
  const chapterTitles = (meaningful.length > 0 ? meaningful : allTitles).slice(0, 8)

  const sentences = book?.sentences || []
  let opening = ''
  for (let i = 0; i < Math.min(sentences.length, 40) && opening.length < 500; i++) {
    const sentence = String(sentences[i] ?? '').trim()
    if (!sentence) continue
    opening += (opening ? ' ' : '') + sentence
  }
  return { chapterTitles, opening: opening.slice(0, 500) }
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

/** 缓存格式版本：改 aux 输出结构或解析规则时 +1，旧缓存自动重算 */
const CONCEPT_FORMAT_VERSION = 2

function conceptFingerprint(clues: CoverClues, title: string, author: string): string {
  return createHash('sha1')
    .update(JSON.stringify({ v: CONCEPT_FORMAT_VERSION, title, author, ...clues }))
    .digest('hex')
    .slice(0, 12)
}

/**
 * 让辅助模型**自己探查书的内容**，而不是用关键词表猜题材：
 * 它读章节标题与正文开头，同时给出题材、画面意象与配色，三者一次请求产出。
 */
const CONCEPT_SYSTEM_PROMPT =
  '你是中文书籍封面的美术指导。根据给出的书名、作者、章节标题与开头片段，用三行给出封面视觉方案，' +
  '每行以标签开头：\n' +
  '题材：一个词概括（如 历史、科幻、悬疑、情感、哲学、心理、商业、文学、科普；拿不准就写「文学」）\n' +
  '意象：20–45 字的画面描述，只写时间、地点、光线、核心物件与氛围\n' +
  '配色：两到三个颜色词，如「墨黑、旧金与朱砂」\n' +
  '三行都不要出现书名、作者或任何文字，不要写「封面」「插画」「设计」这类词，不要解释。'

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
 * 解析 aux 的三行输出。模型没按格式时退化为「取最长的一行当意象」——
 * 宁可用一句能画的描述，也不要因为格式不对把整张封面判死。
 */
export function parseCoverBrief(raw: string | undefined | null): CoverConceptBrief {
  const text = String(raw ?? '').replace(/\r/g, '')
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const labeled = (label: RegExp): string => {
    const line = lines.find((item) => label.test(item))
    return line ? line.replace(label, '') : ''
  }
  const genre = sanitizeBriefField(labeled(/^题材\s*[:：]\s*/), 12)
  const palette = sanitizeBriefField(labeled(/^配色\s*[:：]\s*/), 30)
  const imagery = labeled(/^意象\s*[:：]\s*/)
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), '')
  const concept = sanitizeCoverConcept(imagery || (genre || palette ? '' : longest))
  return { concept, genre, palette }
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

/** 读缓存：新格式是 JSON，升级前写的纯文本仍当「只有意象」的命中 */
function parseConceptCache(body: string): CoverConceptBrief | null {
  try {
    const parsed = JSON.parse(body) as Partial<CoverConceptBrief>
    const concept = typeof parsed.concept === 'string' ? parsed.concept.trim() : ''
    if (!concept) return null
    return {
      concept,
      genre: typeof parsed.genre === 'string' ? parsed.genre : '',
      palette: typeof parsed.palette === 'string' ? parsed.palette : ''
    }
  } catch {
    return { concept: body, genre: '', palette: '' }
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

  if (existsSync(cachePath)) {
    try {
      const [cachedHash, ...lines] = readFileSync(cachePath, 'utf8').split('\n')
      const body = lines.join('\n').trim()
      if (cachedHash === fingerprint && body) {
        const cached = parseConceptCache(body)
        if (cached) return { ...cached, source: 'cache' }
      }
    } catch {
      // 坏缓存当 miss 重算，不让一本坏文件卡住封面
    }
  }

  const fallback = buildRuleConcept(clues)
  const config = resolveEngine(mergeAiSettings(deps.settingsService.get().ai), 'aux')
  if (!config.baseUrl?.trim() || !config.model?.trim()) {
    return { concept: fallback, genre: '', palette: '', source: 'rules' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const user = [
      `书名：${input.title}`,
      author ? `作者：${author}` : '',
      `章节标题：${clues.chapterTitles.join('、') || '（无）'}`,
      `开头片段：${clues.opening || '（无）'}`
    ]
      .filter(Boolean)
      .join('\n')
    const raw = await collectStreamText(
      config,
      [
        { role: 'system', content: CONCEPT_SYSTEM_PROMPT },
        { role: 'user', content: user }
      ],
      controller.signal,
      // 三行方案比一句意象长，给足余量；超了也只是少一行，不影响主流程
      { maxTokens: 220 }
    )
    const brief = parseCoverBrief(raw)
    if (!brief.concept) {
      deps.log('warn', `AI 封面意象为空，降级到章节标题线索 book=${input.bookId}`)
      return { concept: fallback, genre: '', palette: '', source: 'rules' }
    }
    try {
      writeConceptCache(cachePath, fingerprint, brief)
    } catch (error) {
      // 缓存写失败不影响本次生成；下次会重新调 aux，可接受
      deps.log('warn', `AI 封面意象缓存写入失败 book=${input.bookId}：${String(error)}`)
    }
    return { ...brief, source: 'aux' }
  } catch (error) {
    deps.log('warn', `AI 封面意象生成失败，降级到章节标题线索 book=${input.bookId}：${String(error)}`)
    return { concept: fallback, genre: '', palette: '', source: 'rules' }
  } finally {
    clearTimeout(timer)
  }
}
