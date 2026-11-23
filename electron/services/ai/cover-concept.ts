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
  /** cache=复用已生成；aux=辅助模型生成；rules=规则降级 */
  source: 'cache' | 'aux' | 'rules'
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

function conceptFingerprint(clues: CoverClues, title: string, author: string): string {
  return createHash('sha1')
    .update(JSON.stringify({ title, author, ...clues }))
    .digest('hex')
    .slice(0, 12)
}

const CONCEPT_SYSTEM_PROMPT =
  '你是中文书籍封面的美术指导。根据给出的书名、作者、章节标题与开头片段，' +
  '写一句 20–45 字的画面意象描述，供插画师直接作画：只写时间、地点、光线、核心物件、氛围与色调。' +
  '不要出现书名、作者或任何文字，不要写「封面」「插画」「设计」「画面描述」这类词，不要解释。只输出这一句话。'

function writeConceptCache(path: string, fingerprint: string, concept: string): void {
  const dir = dirname(path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${fingerprint}\n${concept}`, 'utf8')
  renameSync(tmp, path)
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
      const concept = lines.join('\n').trim()
      if (cachedHash === fingerprint && concept) return { concept, source: 'cache' }
    } catch {
      // 坏缓存当 miss 重算，不让一本坏文件卡住封面
    }
  }

  const fallback = buildRuleConcept(clues)
  const config = resolveEngine(mergeAiSettings(deps.settingsService.get().ai), 'aux')
  if (!config.baseUrl?.trim() || !config.model?.trim()) {
    return { concept: fallback, source: 'rules' }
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
      { maxTokens: 160 }
    )
    const concept = sanitizeCoverConcept(raw)
    if (!concept) {
      deps.log('warn', `AI 封面意象为空，降级到章节标题线索 book=${input.bookId}`)
      return { concept: fallback, source: 'rules' }
    }
    try {
      writeConceptCache(cachePath, fingerprint, concept)
    } catch (error) {
      // 缓存写失败不影响本次生成；下次会重新调 aux，可接受
      deps.log('warn', `AI 封面意象缓存写入失败 book=${input.bookId}：${String(error)}`)
    }
    return { concept, source: 'aux' }
  } catch (error) {
    deps.log('warn', `AI 封面意象生成失败，降级到章节标题线索 book=${input.bookId}：${String(error)}`)
    return { concept: fallback, source: 'rules' }
  } finally {
    clearTimeout(timer)
  }
}
