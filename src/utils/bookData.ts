import type {
  AiChapterTitleItem,
  Block,
  BookData,
  Chapter,
  ChapterMode,
  EditRecord,
  StructuredChapter,
  StructureMeta
} from '../global'
import { hashSentences } from './contentHash'
import {
  type Boundary,
  CHAPTER_MAX_SENTENCES,
  buildChaptersByMode,
  chaptersToBoundaries,
  isAiRenamableTitle,
  reassignBlocksToChapters,
  rebuildChaptersForSentences,
  type CustomMergePlan
} from './chapterBuilder'

/** 打开/入库时：单章超过此句数视为「巨章」，必须切开 */
export const OVERSIZED_CHAPTER_SENTENCES = CHAPTER_MAX_SENTENCES
/**
 * 全书 structure blocks 超过此数 → 改为骨架，按章懒建。
 * 实测：2.4 万 block / 4.9MB 书 read+parse+normalize ≈ 60ms，600 页级结构书完全扛得住；
 * 旧值 2500 会把绝大多数结构化书（md/epub）在打开时静默降级成骨架 → 标题层级/表格全丢，
 * 所以阈值只用来兜真正畸形的巨书（19 万 block / 38MB ≈ 400ms）。
 */
export const MAX_STRUCTURE_BLOCKS_IN_MEMORY = 60000
/** 单章 blocks 超过此数 → 该章改懒建（渲染是虚拟列表，单章几千块没问题） */
export const MAX_BLOCKS_PER_CHAPTER = 30000

export const BOOK_TITLE_MAX_LENGTH = 120
export const MIN_READABLE_SENTENCE_LENGTH = 20

const HIDDEN_CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\x80-\x9F\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u2028-\u202F\u2060-\u2064\uFEFF\u00AD]/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finiteInteger(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
}

export function sanitizeReadableText(text: string): string {
  return text.replace(HIDDEN_CONTROL_CHARS, '')
}

/**
 * @param light 信任库内已清洗数据：只剔除非字符串/空串，不做控制符清洗与正则（大书打开快一个数量级）
 */
export function normalizeSentences(value: unknown, light = false): string[] {
  if (!Array.isArray(value)) return []
  if (light) {
    // 库内 JSON 已是规范句；只去掉明显无效项
    const out: string[] = []
    for (let i = 0; i < value.length; i++) {
      const s = value[i]
      if (typeof s === 'string' && s.length > 0) out.push(s)
    }
    return out
  }
  return value
    .filter((sentence): sentence is string => typeof sentence === 'string')
    .map((sentence) => sanitizeReadableText(sentence).trim())
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence))
}

const SENTENCE_CLOSING_CHARS = new Set(['”', '’', '"', "'", ')', '）', ']', '】', '》', '」', '』'])
const ENGLISH_ABBREVIATION_END =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|No|Fig|Inc|Ltd|Co|e\.g|i\.e)\.$/i
const sentenceSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'sentence' })

function readableCharacterCount(text: string): number {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0
}

function splitAtSoftBoundaries(text: string): string[] {
  const chars = Array.from(text)
  const fragments: string[] = []
  let current = ''

  const flush = (): void => {
    if (current.trim()) fragments.push(current)
    current = ''
  }

  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]
    if (char === '\n') {
      flush()
      continue
    }

    current += char
    let isBoundary = char === '；' || char === ';'

    if (char === '…') {
      while (chars[index + 1] === '…') current += chars[++index]
      isBoundary = true
    } else if (char === '.' && chars[index + 1] === '.' && chars[index + 2] === '.') {
      while (chars[index + 1] === '.') current += chars[++index]
      isBoundary = true
    }

    if (!isBoundary) continue
    while (SENTENCE_CLOSING_CHARS.has(chars[index + 1])) current += chars[++index]
    flush()
  }

  flush()
  return fragments
}

function fallbackSentenceSegments(text: string): string[] {
  const chars = Array.from(text)
  const fragments: string[] = []
  let current = ''

  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]
    current += char
    const isDecimalPoint =
      char === '.' && /\d/.test(chars[index - 1] || '') && /\d/.test(chars[index + 1] || '')
    if (!'。！？!?'.includes(char) && !(char === '.' && !isDecimalPoint)) continue
    while (SENTENCE_CLOSING_CHARS.has(chars[index + 1])) current += chars[++index]
    fragments.push(current)
    current = ''
  }

  if (current.trim()) fragments.push(current)
  return fragments
}

function naturalSentenceFragments(text: string): string[] {
  return splitAtSoftBoundaries(text).flatMap((fragment) => {
    let segments: string[]
    try {
      segments = Array.from(sentenceSegmenter.segment(fragment), (item) => item.segment)
    } catch {
      segments = fallbackSentenceSegments(fragment)
    }

    const joined: string[] = []
    for (let index = 0; index < segments.length; index++) {
      let current = segments[index]
      while (index + 1 < segments.length && ENGLISH_ABBREVIATION_END.test(current.trimEnd())) {
        current = appendSentenceFragment(current, segments[++index])
      }
      joined.push(current)
    }
    return joined
  })
}

function appendSentenceFragment(current: string, fragment: string): string {
  const left = current.trimEnd()
  const right = fragment.trimStart()
  if (!left) return right
  if (!right) return left

  const last = Array.from(left).at(-1) || ''
  const first = Array.from(right)[0] || ''
  const needsEnglishSpace =
    /[A-Za-z0-9.!?;,:)'"\]’”]/.test(last) && /[A-Za-z0-9('"\x5B‘“]/.test(first)
  return `${left}${needsEnglishSpace ? ' ' : ''}${right}`
}

export function splitReadableSentences(text: string): string[] {
  const normalized = sanitizeReadableText(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!normalized.trim()) return []

  const sentences: string[] = []
  let current = ''
  for (const fragment of naturalSentenceFragments(normalized)) {
    if (!/[\p{L}\p{N}]/u.test(fragment)) continue
    current = appendSentenceFragment(current, fragment)
    if (readableCharacterCount(current) >= MIN_READABLE_SENTENCE_LENGTH) {
      sentences.push(current)
      current = ''
    }
  }
  if (current.trim()) sentences.push(current)
  return normalizeSentences(sentences)
}

export function normalizeChapters(value: unknown, sentenceCount: number): Chapter[] {
  if (sentenceCount <= 0) return []

  const starts = new Map<number, string>()
  const titleMetadata = new Map<number, { originalTitle: string; customTitle?: string }>()
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item)) continue
      const startIndex = finiteInteger(item.startIndex, -1)
      if (startIndex < 0 || startIndex >= sentenceCount || starts.has(startIndex)) continue
      const title =
        typeof item.title === 'string' && item.title.trim()
          ? sanitizeReadableText(item.title).trim()
          : `第${starts.size + 1}部分`
      const originalTitle =
        typeof item.originalTitle === 'string' && item.originalTitle.trim()
          ? sanitizeReadableText(item.originalTitle).trim()
          : title
      const customTitle =
        typeof item.customTitle === 'string' && item.customTitle.trim()
          ? sanitizeReadableText(item.customTitle).trim()
          : undefined
      starts.set(startIndex, customTitle || title)
      if (typeof item.originalTitle === 'string' || typeof item.customTitle === 'string') {
        titleMetadata.set(startIndex, { originalTitle, customTitle })
      }
    }
  }

  if (!starts.has(0)) starts.set(0, starts.size === 0 ? '全文' : '正文')
  const ordered = [...starts.entries()].sort(([a], [b]) => a - b)
  return ordered.map(([startIndex, title], index) => {
    const metadata = titleMetadata.get(startIndex)
    return {
      title,
      startIndex,
      sentenceCount: (ordered[index + 1]?.[0] ?? sentenceCount) - startIndex,
      ...(metadata?.originalTitle ? { originalTitle: metadata.originalTitle } : {}),
      ...(metadata?.customTitle ? { customTitle: metadata.customTitle } : {})
    }
  })
}

export function chapterDisplayTitle(chapter: Chapter, fallback = '正文'): string {
  return chapter.customTitle?.trim() || chapter.title?.trim() || chapter.originalTitle?.trim() || fallback
}

export function chapterKey(chapter: Chapter, index: number): string {
  return `${index}:${chapter.startIndex}:${chapter.sentenceCount}`
}

/** AI 章节名样本预算：每章开头拼到约 400 字（主进程侧还有一次硬截） */
const AI_TITLE_SAMPLE_BUDGET = 400

/**
 * 收集全书需要 AI 命名的章节（`isAiRenamableTitle` 形态过滤 + 每章开头样本）。
 * 单点实现：阅读页顶栏与书架右键两个入口共用，禁止各写一套收集逻辑。
 * 临时书（ephemeral）不入书架也无落库意义，返回空。
 */
export function collectAiChapterTitleTargets(book: BookData): AiChapterTitleItem[] {
  if (!book || book.ephemeral) return []
  const bookSentences = book.sentences ?? []
  if (bookSentences.length === 0) return []
  const items: AiChapterTitleItem[] = []
  book.chapters.forEach((ch, index) => {
    const display = chapterDisplayTitle(ch, '')
    if (!isAiRenamableTitle(display)) return
    const parts: string[] = []
    let len = 0
    const end = Math.min(ch.startIndex + ch.sentenceCount, bookSentences.length)
    for (let i = ch.startIndex; i < end && len < AI_TITLE_SAMPLE_BUDGET; i++) {
      const s = bookSentences[i]
      if (!s) continue
      parts.push(s)
      len += s.length
    }
    items.push({
      index,
      title: display,
      sampleText: parts.join(''),
      sentenceCount: ch.sentenceCount
    })
  })
  return items
}

export function buildPseudoChapters(sentences: string[]): Chapter[] {
  // 编辑记录版本无书签：与统一算法 original/伪分章一致
  return buildChaptersByMode(
    normalizeSentences(sentences).length,
    [],
    'original'
  ).map((c) => ({ title: c.title, startIndex: c.startIndex, sentenceCount: c.sentenceCount }))
}

/**
 * @deprecated 请用 buildDisplayChapters / buildChaptersByMode。
 * 保留导出以免旧测试/调用瞬间断裂；实现已转发到统一 merged 算法。
 */
export function mergeSmallChapters(
  chapters: Chapter[],
  _options?: { minSentences?: number; maxSentences?: number }
): Chapter[] {
  const total =
    chapters.length > 0
      ? chapters[chapters.length - 1].startIndex + chapters[chapters.length - 1].sentenceCount
      : 0
  return buildDisplayChapters(total, chaptersToBoundaries(chapters), 'merged')
}

/** 从书签边界（或旧章节表）按模式生成展示/入库用章节表 */
export function buildDisplayChapters(
  totalSentences: number,
  boundaries: Boundary[],
  mode: ChapterMode,
  sentences?: string[],
  options?: { targetMaxChapters?: number; customMerges?: Array<number[]> }
): Chapter[] {
  return buildChaptersByMode(totalSentences, boundaries, mode, sentences, options).map((c) => ({
    title: c.title,
    startIndex: c.startIndex,
    sentenceCount: c.sentenceCount,
    originalTitle: c.title
  }))
}

/** 解析本书应用的原料边界：优先 sourceBoundaries，否则从 chapters 反推 */
export function resolveSourceBoundaries(book: {
  sourceBoundaries?: Array<{ title: string; sentenceIndex: number; depth?: number }>
  chapters?: Chapter[]
}): Boundary[] {
  if (book.sourceBoundaries && book.sourceBoundaries.length > 0) {
    return book.sourceBoundaries.map((b) => ({
      title: b.title,
      sentenceIndex: b.sentenceIndex,
      ...(b.depth !== undefined ? { depth: b.depth } : {})
    }))
  }
  return chaptersToBoundaries(book.chapters || [])
}

// ===== 预选页偏好缓存（按书持久化到 localStorage）=====
export interface PlayPref {
  /** 「合并小章节」开关（旧字段，向后兼容） */
  merged?: boolean
  /** 分章模式（v2：original/merged/smart/custom） */
  chapterMode?: ChapterMode
  /** 上次阅读选择的版本：null = 当前正文，__original__ = 原文，undefined = 无缓存 */
  recordId?: string | null
  /** 上次确认的句子范围 */
  range?: { start: number; end: number }
  /** 所选版本的句数快照，用于校验内容变化（清洗后句数变了就作废缓存） */
  ver?: number
  /** 自定义合并方案列表 */
  customPlans?: CustomMergePlan[]
  /** 当前激活的自定义方案名称 */
  activeCustomPlan?: string
}

const PLAY_PREF_KEY = (id: string): string => `ting-ear-playpref-${id}`

export function loadPlayPref(bookId?: string): PlayPref {
  if (!bookId) return {}
  try {
    const raw = localStorage.getItem(PLAY_PREF_KEY(bookId))
    return raw ? (JSON.parse(raw) as PlayPref) : {}
  } catch {
    return {}
  }
}

export function savePlayPref(bookId: string | undefined, pref: PlayPref): void {
  if (!bookId) return
  try {
    localStorage.setItem(PLAY_PREF_KEY(bookId), JSON.stringify(pref))
  } catch {
    // ignore
  }
}

/**
 * 计算某个版本当前的句数：
 * - `'__original__'` = 首次导入的原文锚点（版本菜单显式选择）
 * - 其他 recordId = 编辑历史记录（external/清洗/手动）
 * - `null`/`undefined`/`'__current__'` = 当前正文 book.sentences
 *   （导入校对稿后 sentences 与 originalSentences 会不同，不能再把「未选择」当原文，
 *    否则重开书永远显示旧文本）
 */
export function versionSentenceCount(
  recordId: string | null | undefined,
  book: { editHistory?: EditRecord[]; originalSentences?: string[]; sentences: string[] }
): number {
  if (recordId && recordId !== '__current__') {
    if (recordId === '__original__') {
      return book.originalSentences?.length || book.sentences.length
    }
    const rec = book.editHistory?.find((r) => r.id === recordId)
    return rec?.sentences.length ?? 0
  }
  // 当前正文：直接读 .length——RangeSelector 的 prefBook 是 {length} 假对象
  // （只做轻量校验，绝不 new Array(sentenceCount)），normalizeSentences 对非数组会返回 [] 得 0
  return book.sentences.length || 0
}

/**
 * 校验缓存的预选是否仍适用于当前书内容。
 * 有效 → 原样返回；版本不存在 / 句数变化（如刚清洗过）/ 范围越界 → 返回 null。
 */
export function validatePlayPref(
  pref: PlayPref,
  book: { editHistory?: EditRecord[]; originalSentences?: string[]; sentences: string[] }
): PlayPref | null {
  if (!pref.range || typeof pref.ver !== 'number') return null
  const count = versionSentenceCount(pref.recordId ?? null, book)
  if (count === 0 || count !== pref.ver) return null
  if (pref.range.start < 0 || pref.range.end > count || pref.range.start >= pref.range.end)
    return null
  return pref
}

/** 按句子范围反查与其重叠的章节下标（用于把缓存的 range 恢复成勾选状态） */
export function chaptersInRange(chapters: Chapter[], range: { start: number; end: number }): Set<number> {
  const set = new Set<number>()
  chapters.forEach((ch, idx) => {
    if (ch.startIndex + ch.sentenceCount > range.start && ch.startIndex < range.end) set.add(idx)
  })
  return set
}

export function normalizeSentenceRange(
  range: { start: number; end: number } | null | undefined,
  sentenceCount: number
): { start: number; end: number } | null {
  if (!range || sentenceCount <= 0) return null
  const start = Math.max(0, Math.min(finiteInteger(range.start), sentenceCount - 1))
  const end = Math.max(start + 1, Math.min(finiteInteger(range.end, sentenceCount), sentenceCount))
  if (start === 0 && end === sentenceCount) return null
  return { start, end }
}

export function clampSentenceIndex(
  index: unknown,
  sentenceCount: number,
  range?: { start: number; end: number } | null
): number {
  if (sentenceCount <= 0) return 0
  const normalizedRange = normalizeSentenceRange(range, sentenceCount)
  const min = normalizedRange?.start ?? 0
  const max = (normalizedRange?.end ?? sentenceCount) - 1
  return Math.max(min, Math.min(finiteInteger(index, min), max))
}

export function findChapterIndex(chapters: Chapter[], sentenceIndex: number): number {
  const index = chapters.findIndex(
    (chapter) =>
      sentenceIndex >= chapter.startIndex &&
      sentenceIndex < chapter.startIndex + chapter.sentenceCount
  )
  return index >= 0 ? index : 0
}

/**
 * 文本被替换/重分句后重建章节：优先用每章首句在新区间做 20 字前缀匹配，
 * 匹配失败退化为按比例映射。供「切除空格」「导入校对稿」等原地改文本的路径使用。
 */
export function mapChaptersToNewSentences(
  oldChapters: Chapter[],
  oldSentences: string[],
  newSentences: string[]
): Chapter[] {
  const chapterList: Chapter[] = []
  for (let ci = 0; ci < oldChapters.length; ci++) {
    const ch = oldChapters[ci]
    const oldFirstSentence = oldSentences[ch.startIndex] || ''
    const needle = oldFirstSentence.length >= 20 ? oldFirstSentence.substring(0, 20) : oldFirstSentence
    let foundIdx = -1
    if (needle) {
      for (let si = 0; si < newSentences.length; si++) {
        if (newSentences[si].startsWith(needle)) {
          foundIdx = si
          break
        }
      }
    }
    if (foundIdx >= 0) {
      // 下一章首句也匹配到，则本章到此为止
      let nextStart = newSentences.length
      const nextCh = oldChapters[ci + 1]
      if (nextCh) {
        const nextFirst = oldSentences[nextCh.startIndex] || ''
        const nNeedle = nextFirst.length >= 20 ? nextFirst.substring(0, 20) : nextFirst
        if (nNeedle) {
          for (let si = foundIdx + 1; si < newSentences.length; si++) {
            if (newSentences[si].startsWith(nNeedle)) {
              nextStart = si
              break
            }
          }
        }
      }
      chapterList.push({
        title: ch.title,
        startIndex: foundIdx,
        sentenceCount: Math.max(1, nextStart - foundIdx)
      })
    } else {
      // 匹配失败：按句数比例映射
      const oldTotal = oldSentences.length || 1
      const newTotal = newSentences.length || 1
      const newStart = Math.round((ch.startIndex / oldTotal) * newTotal)
      const oldEnd = ch.startIndex + ch.sentenceCount
      const newEnd = Math.round((oldEnd / oldTotal) * newTotal)
      chapterList.push({
        title: ch.title,
        startIndex: Math.min(newStart, newSentences.length - 1),
        sentenceCount: Math.max(1, Math.min(newEnd - newStart, newSentences.length - newStart))
      })
    }
  }
  return chapterList
}

export function normalizeBookTitle(value: string): string | null {
  const title = sanitizeReadableText(value).trim()
  if (!title || title.length > BOOK_TITLE_MAX_LENGTH) return null
  return title
}

function normalizeEditHistory(value: unknown, light = false): EditRecord[] | undefined {
  if (!Array.isArray(value)) return undefined
  const records = value.flatMap((item): EditRecord[] => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.type !== 'string') return []
    if (!['trim-spaces', 'ai-clean', 'manual', 'external'].includes(item.type)) return []
    const sentences = normalizeSentences(item.sentences, light)
    if (sentences.length === 0) return []
    return [
      {
        id: item.id,
        type: item.type as EditRecord['type'],
        label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : '文本版本',
        timestamp: typeof item.timestamp === 'string' ? item.timestamp : new Date(0).toISOString(),
        sentenceCount: sentences.length,
        sentences
      }
    ]
  })
  return records.length > 0 ? records.slice(-20) : undefined
}

/** 旧书或失效结构 fallback：每章标题 + 每 5 句一个正文块。 */
let pseudoBlockCounter = 0
/** 轻量 blockId 生成：避免大量 uuidv4() crypto 开销 */
function nextPseudoBlockId(): string {
  return `pb-${Date.now().toString(36)}-${(pseudoBlockCounter++).toString(36)}`
}

/** 仅章骨架（blocks 空）：阅读器按当前章懒填充，避免巨章一次生成数万 DOM 数据 */
export function buildSkeletonStructure(chapters: Chapter[]): StructuredChapter[] {
  return chapters.map((chapter) => {
    const end = chapter.startIndex + chapter.sentenceCount
    return {
      title: chapter.title,
      level: 1,
      blocks: [],
      sentenceRange: [chapter.startIndex, end] as [number, number]
    }
  })
}

export function generatePseudoStructure(
  sentences: string[],
  chapters: Chapter[],
  /** 全书级「原始换行」句末下标（升序），用于给伪段落补 <br/> */
  lineBreaks?: number[]
): { structure: StructuredChapter[]; structureMeta: StructureMeta } {
  const totalSentences = sentences.length
  const totalBlocksEstimate = chapters.reduce(
    (n, ch) => n + 1 + Math.ceil(Math.max(0, ch.sentenceCount) / 5),
    0
  )
  // 巨书：只建骨架，打开后按章 ensureChapterBlocks，避免入库/打开瞬间生成几十万 block
  if (
    totalSentences > OVERSIZED_CHAPTER_SENTENCES * 4 ||
    totalBlocksEstimate > MAX_STRUCTURE_BLOCKS_IN_MEMORY ||
    chapters.some((ch) => ch.sentenceCount > OVERSIZED_CHAPTER_SENTENCES * 2)
  ) {
    return {
      structure: buildSkeletonStructure(chapters),
      structureMeta: {
        schemaVersion: 1,
        contentHash: hashSentences(sentences),
        sourceFormat: 'pseudo-skeleton'
      }
    }
  }

  const blockSize = 5
  const structure: StructuredChapter[] = chapters.map((chapter) => {
    const end = chapter.startIndex + chapter.sentenceCount
    const blocks: Block[] = [
      {
        blockId: nextPseudoBlockId(),
        type: 'heading',
        level: 1,
        text: chapter.title,
        ttsSkip: false,
        sentenceRange: [chapter.startIndex, chapter.startIndex]
      }
    ]
    let breakCursor = 0
    for (let index = chapter.startIndex; index < end; index += blockSize) {
      const blockEnd = Math.min(index + blockSize, end)
      // 只保留块内句间换行（块末的换行由块边界天然体现）
      const localBreaks: number[] = []
      if (lineBreaks) {
        while (breakCursor < lineBreaks.length && lineBreaks[breakCursor] < index) breakCursor += 1
        let scan = breakCursor
        while (scan < lineBreaks.length && lineBreaks[scan] < blockEnd - 1) {
          localBreaks.push(lineBreaks[scan] - index)
          scan += 1
        }
      }
      blocks.push({
        blockId: nextPseudoBlockId(),
        type: 'paragraph',
        text: sentences.slice(index, blockEnd).join(' '),
        ttsSkip: false,
        ...(localBreaks.length > 0 ? { meta: { lineBreaks: localBreaks.join(',') } } : {}),
        sentenceRange: [index, blockEnd]
      })
    }
    return {
      title: chapter.title,
      level: 1,
      blocks,
      sentenceRange: [chapter.startIndex, end]
    }
  })

  return {
    structure,
    structureMeta: {
      schemaVersion: 1,
      contentHash: hashSentences(sentences),
      sourceFormat: 'pseudo'
    }
  }
}

/** 布局是否病态（超长章 / 巨量 block）——各关口统一判断，禁止「修完又沿用旧坏数据」 */
export function isUnhealthyBookLayout(book: Pick<BookData, 'chapters' | 'structure' | 'sentences'>): boolean {
  const chapters = book.chapters || []
  const total = book.sentences?.length || 0
  if (total > 0 && chapters.length === 0) return true
  if (chapters.some((c) => c.sentenceCount > OVERSIZED_CHAPTER_SENTENCES)) return true
  if (
    chapters.length <= 1 &&
    total > OVERSIZED_CHAPTER_SENTENCES
  ) {
    return true
  }
  const structure = book.structure
  if (!structure) return false
  let totalBlocks = 0
  let maxChapterBlocks = 0
  for (const ch of structure) {
    const n = ch.blocks?.length || 0
    totalBlocks += n
    if (n > maxChapterBlocks) maxChapterBlocks = n
  }
  if (totalBlocks > MAX_STRUCTURE_BLOCKS_IN_MEMORY || maxChapterBlocks > MAX_BLOCKS_PER_CHAPTER) {
    return true
  }
  if (structure.length !== chapters.length) return true
  return structure.some((ch, i) => {
    const expectedStart = chapters[i].startIndex
    const expectedEnd = chapters[i].startIndex + chapters[i].sentenceCount
    return (
      !ch.sentenceRange ||
      ch.sentenceRange[0] !== expectedStart ||
      ch.sentenceRange[1] !== expectedEnd
    )
  })
}

/**
 * 磁盘/IPC 出入口统一：trusted normalize + 布局治愈。
 * 所有「书从磁盘进内存 / 从主进程进渲染」应走这里，避免关口各自为政。
 */
export function normalizeAndHealBook(
  value: unknown,
  opts?: NormalizeBookOptions
): { book: BookData | null; changed: boolean } {
  const normalized = normalizeBookData(value, {
    trusted: opts?.trusted !== false,
    contentHash: opts?.contentHash
  })
  if (!normalized) return { book: null, changed: false }
  return healBookLayoutForReading(normalized)
}

/**
 * 打开阅读前治愈病态布局（不依赖重新导入）：
 * 1) 单章/超长章 → 按 original/merged 规则重切（≤400 句）
 * 2) structure 块过多或与 chapters 错位 → 改章骨架，当前章懒建 blocks
 *
 * 返回的 book 可直接进阅读器；changed=true 时建议后台 persist 瘦身。
 */
export function healBookLayoutForReading(book: BookData): { book: BookData; changed: boolean } {
  const sentences = book.sentences || []
  const total = sentences.length
  if (total === 0) return { book, changed: false }

  let chapters = book.chapters?.length
    ? book.chapters
    : [{ title: '正文', startIndex: 0, sentenceCount: total }]
  let changed = false

  // 任一章超长、或全书只有 1 章却远超上限 → 必须重切（标题叫什么都算）
  const hasOversized = chapters.some((c) => c.sentenceCount > OVERSIZED_CHAPTER_SENTENCES)
  const looksLikeBlob = chapters.length <= 1 && total > OVERSIZED_CHAPTER_SENTENCES

  if (hasOversized || looksLikeBlob || chapters.length === 0) {
    const mode = book.chapterMode === 'merged' ? 'merged' : book.chapterMode === 'smart' ? 'smart' : book.chapterMode === 'custom' ? 'original' : 'original'
    const rebuilt = rebuildChaptersForSentences(sentences, chapters, { mode })
    chapters = rebuilt.map((c) => ({
      title: c.title,
      startIndex: c.startIndex,
      sentenceCount: c.sentenceCount,
      originalTitle: c.title
    }))
    changed = true
  }

  const structure = book.structure
  let totalBlocks = 0
  let maxChapterBlocks = 0
  if (structure) {
    for (const ch of structure) {
      const n = ch.blocks?.length || 0
      totalBlocks += n
      if (n > maxChapterBlocks) maxChapterBlocks = n
    }
  }

  const structureOutOfSync =
    !structure ||
    structure.length !== chapters.length ||
    structure.some((ch, i) => {
      const expectedStart = chapters[i].startIndex
      const expectedEnd = chapters[i].startIndex + chapters[i].sentenceCount
      return (
        !ch.sentenceRange ||
        ch.sentenceRange[0] !== expectedStart ||
        ch.sentenceRange[1] !== expectedEnd
      )
    })

  // 只有真正畸形的巨书才降级骨架（19 万 block 级别）；正常结构化书保留块
  const blocksOverflow =
    totalBlocks > MAX_STRUCTURE_BLOCKS_IN_MEMORY || maxChapterBlocks > MAX_BLOCKS_PER_CHAPTER

  let nextStructure = structure
  let nextMeta = book.structureMeta
  if (structureOutOfSync || changed || blocksOverflow) {
    if (structure && totalBlocks > 0 && !blocksOverflow) {
      // 章节被重切/失步：按句范围把旧块搬进新章，保留标题层级、列表、表格
      const reassigned = reassignBlocksToChapters(structure, chapters)
      const kept = reassigned.reduce((sum, chapter) => sum + chapter.blocks.length, 0)
      if (kept > 0) {
        nextStructure = reassigned
      } else {
        nextStructure = buildSkeletonStructure(chapters)
      }
    } else {
      nextStructure = buildSkeletonStructure(chapters)
    }

    if (nextStructure === structure) {
      nextMeta = book.structureMeta
    } else if (nextStructure.some((chapter) => (chapter.blocks?.length || 0) > 0)) {
      // 块保留：内容没变，meta 原样沿用
      nextMeta = book.structureMeta
    } else {
      nextMeta = book.structureMeta
        ? { ...book.structureMeta, schemaVersion: 1 }
        : {
            schemaVersion: 1 as const,
            contentHash: '',
            sourceFormat: 'healed-skeleton'
          }
      // contentHash 空时不编造（打开路径不扫全文）；有则保留
      if (!nextMeta.contentHash && book.structureMeta?.contentHash) {
        nextMeta = { ...nextMeta, contentHash: book.structureMeta.contentHash }
      }
    }
    changed = true
  }

  if (!changed) return { book, changed: false }

  return {
    book: {
      ...book,
      chapters,
      structure: nextStructure,
      structureMeta: nextMeta,
      currentChapterIndex: findChapterIndex(
        chapters,
        clampSentenceIndex(book.currentSentenceIndex, total)
      )
    },
    changed: true
  }
}

const STRUCTURED_BLOCK_TYPES = new Set<Block['type']>([
  'heading',
  'paragraph',
  'footnote',
  'endnote',
  'quote',
  'list',
  'table',
  'code',
  'page_break',
  'toc_entry'
])

function isIntegerRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1])
  )
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string')
}

function isValidStructureMeta(value: unknown, contentHash: string): value is StructureMeta {
  if (!isRecord(value)) return false
  return (
    value.schemaVersion === 1 &&
    value.contentHash === contentHash &&
    typeof value.sourceFormat === 'string' &&
    value.sourceFormat.trim().length > 0
  )
}

function isValidStructure(value: unknown, sentenceCount: number): value is StructuredChapter[] {
  if (!Array.isArray(value)) return false

  const blockIds = new Set<string>()
  let chapterCursor = 0
  for (const chapter of value) {
    if (
      !isRecord(chapter) ||
      typeof chapter.title !== 'string' ||
      !chapter.title.trim() ||
      !Number.isInteger(chapter.level) ||
      (chapter.level as number) < 1 ||
      !Array.isArray(chapter.blocks) ||
      !isIntegerRange(chapter.sentenceRange)
    ) {
      return false
    }

    const [chapterStart, chapterEnd] = chapter.sentenceRange
    if (
      chapterStart !== chapterCursor ||
      chapterEnd < chapterStart ||
      chapterEnd > sentenceCount
    ) {
      return false
    }

    let blockCursor = chapterStart
    for (const block of chapter.blocks) {
      if (
        !isRecord(block) ||
        typeof block.blockId !== 'string' ||
        !block.blockId.trim() ||
        blockIds.has(block.blockId) ||
        typeof block.type !== 'string' ||
        !STRUCTURED_BLOCK_TYPES.has(block.type as Block['type']) ||
        typeof block.text !== 'string' ||
        typeof block.ttsSkip !== 'boolean' ||
        !isIntegerRange(block.sentenceRange) ||
        (block.level !== undefined &&
          (!Number.isInteger(block.level) || (block.level as number) < 1 || (block.level as number) > 6)) ||
        (block.meta !== undefined && !isStringRecord(block.meta))
      ) {
        return false
      }

      const [blockStart, blockEnd] = block.sentenceRange
      if (blockStart !== blockCursor || blockEnd < blockStart || blockEnd > chapterEnd) return false
      blockIds.add(block.blockId)
      blockCursor = blockEnd
    }

    if (blockCursor !== chapterEnd) return false
    chapterCursor = chapterEnd
  }

  return chapterCursor === sentenceCount
}

/**
 * normalizeBookData 结果缓存（按输入对象引用）。
 * 打开书链路会对同一份数据连续 normalize 3 次（loadFullBook → handleChapterConfirm →
 * activateReadingBook），每次都要全书 join + SHA-256 + timeMap 重建，大书打开时明显卡顿。
 * 同一对象引用直接复用结果，消除重复全量计算。WeakMap 不防碍 GC。
 */
const normalizeCache = new WeakMap<object, BookData | null>()

export interface NormalizeBookOptions {
  /** 调用方已算好的 contentHash，避免大书重复 SHA-256 */
  contentHash?: string
  /**
   * 信任库内已规范化数据（打开/按需加载主路径）。
   * - 句子轻量校验，不做控制符清洗
   * - 结构形状合法时复用 structureMeta，不重算全文 hash
   * - 结构损坏时不强制 rebuild pseudo（避免大书卡顿），留给需要时再修
   */
  trusted?: boolean
}

export function normalizeBookData(
  value: unknown,
  opts?: NormalizeBookOptions
): BookData | null {
  // 已规范化对象再次传入：直接命中
  if (isRecord(value)) {
    const cached = normalizeCache.get(value as object)
    if (cached !== undefined) return cached
  }
  const result = normalizeBookDataUncached(value, opts)
  if (isRecord(value) && !opts?.contentHash && !opts?.trusted) {
    normalizeCache.set(value as object, result)
  }
  // 输出对象映射到自身：activateReadingBook 等后续 normalize 零成本
  if (result) normalizeCache.set(result as object, result)
  return result
}

function isLooseStructureMeta(value: unknown): value is StructureMeta {
  if (!isRecord(value)) return false
  return (
    value.schemaVersion === 1 &&
    typeof value.contentHash === 'string' &&
    value.contentHash.length > 0 &&
    typeof value.sourceFormat === 'string' &&
    value.sourceFormat.trim().length > 0
  )
}

/** trusted 打开：只验章级骨架，不扫每个 block（避免巨 structure 卡顿） */
function isLooseStructureShape(value: unknown, sentenceCount: number): value is StructuredChapter[] {
  if (!Array.isArray(value) || value.length === 0) return false
  let cursor = 0
  for (const chapter of value) {
    if (
      !isRecord(chapter) ||
      typeof chapter.title !== 'string' ||
      !Array.isArray(chapter.blocks) ||
      !isIntegerRange(chapter.sentenceRange)
    ) {
      return false
    }
    const [start, end] = chapter.sentenceRange
    if (start !== cursor || end < start || end > sentenceCount) return false
    cursor = end
  }
  return cursor === sentenceCount
}

function normalizeBookDataUncached(
  value: unknown,
  opts?: NormalizeBookOptions
): BookData | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) return null
  const trusted = opts?.trusted === true
  const sentences = normalizeSentences(value.sentences, trusted)
  if (sentences.length === 0) return null

  const rawTitle = typeof value.title === 'string' ? sanitizeReadableText(value.title).trim() : ''
  const title = rawTitle.slice(0, BOOK_TITLE_MAX_LENGTH) || '未命名文章'
  const currentSentenceIndex = clampSentenceIndex(value.currentSentenceIndex, sentences.length)
  let chapters = normalizeChapters(value.chapters, sentences.length)

  // originalSentences：同源引用或等长库数据时避免二次全量清洗
  let originalSentences: string[]
  if (value.originalSentences === value.sentences) {
    originalSentences = sentences
  } else if (
    trusted &&
    Array.isArray(value.originalSentences) &&
    value.originalSentences.length === sentences.length
  ) {
    originalSentences = normalizeSentences(value.originalSentences, true)
  } else {
    originalSentences = normalizeSentences(value.originalSentences, trusted)
  }
  if (originalSentences.length === 0) originalSentences = sentences

  const editHistory = normalizeEditHistory(value.editHistory, trusted)
  const progress = typeof value.progressPercent === 'number' ? value.progressPercent : 0
  const rawTimeMap = Array.isArray(value.timeMap) ? value.timeMap : null

  let structure: StructuredChapter[] | undefined
  let structureMeta: StructureMeta | undefined
  const rawStructure = (value as Record<string, unknown>).structure
  const rawMeta = (value as Record<string, unknown>).structureMeta
  const hasStructureData = rawStructure !== undefined || rawMeta !== undefined

  // trusted 打开路径：只做轻量形状检查，跳过全量 block 遍历（19 万 block 可达 100ms+）
  const structureShapeOk = trusted
    ? isLooseStructureShape(rawStructure, sentences.length)
    : isValidStructure(rawStructure, sentences.length)

  // hash：优先调用方 / 库内 meta；仅非 trusted 校验 meta 时才全文哈希
  const contentHashForMeta =
    opts?.contentHash ||
    (trusted && isLooseStructureMeta(rawMeta) ? rawMeta.contentHash : undefined)

  if (structureShapeOk) {
    const metaOk = trusted
      ? isLooseStructureMeta(rawMeta)
      : isValidStructureMeta(rawMeta, contentHashForMeta || hashSentences(sentences))
    if (metaOk) {
      structure = (rawStructure as StructuredChapter[]).map((chapter, index) => ({
        ...chapter,
        title: chapters[index]?.customTitle || chapter.title
      }))
      structureMeta = rawMeta as StructureMeta
      // 仅当 structure 章粒度健康时才用它覆盖 chapters。
      // 否则保留已 normalize 的 chapters（finalize 可能已切成 ≤400），
      // 避免「1 章 × 全书」的 structure 把分章结果盖掉（潘绥铭文集级灾难）。
      const derived = structure.map((chapter, index) => {
        const metadata = chapters[index]
        return {
          title: metadata?.customTitle || chapter.title,
          startIndex: chapter.sentenceRange[0],
          sentenceCount: chapter.sentenceRange[1] - chapter.sentenceRange[0],
          ...(metadata?.originalTitle ? { originalTitle: metadata.originalTitle } : {}),
          ...(metadata?.customTitle ? { customTitle: metadata.customTitle } : {})
        }
      })
      const structureOversized = derived.some(
        (c) => c.sentenceCount > OVERSIZED_CHAPTER_SENTENCES
      )
      if (!structureOversized) {
        chapters = derived
      }
    } else if (hasStructureData && !trusted) {
      const pseudo = generatePseudoStructure(sentences, chapters)
      structure = pseudo.structure
      structureMeta = pseudo.structureMeta
    }
    // trusted 且 meta 对不上：丢弃坏结构，不重建 pseudo（打开路径不卡）
  } else if (hasStructureData && !trusted) {
    const pseudo = generatePseudoStructure(sentences, chapters)
    structure = pseudo.structure
    structureMeta = pseudo.structureMeta
  }

  // 无结构时补 contentHash 到 meta 仅在非 trusted 已生成 pseudo 时发生

  const rawBoundaries = (value as Record<string, unknown>).sourceBoundaries
  let sourceBoundaries: BookData['sourceBoundaries']
  if (Array.isArray(rawBoundaries)) {
    const list: NonNullable<BookData['sourceBoundaries']> = []
    for (const item of rawBoundaries) {
      if (!isRecord(item)) continue
      const sentenceIndex = finiteInteger(item.sentenceIndex, -1)
      if (sentenceIndex < 0 || sentenceIndex >= sentences.length) continue
      const bTitle =
        typeof item.title === 'string' && item.title.trim()
          ? trusted
            ? item.title.trim()
            : sanitizeReadableText(item.title).trim()
          : '未命名'
      const depth =
        typeof item.depth === 'number' && Number.isFinite(item.depth)
          ? Math.trunc(item.depth)
          : undefined
      list.push({ title: bTitle, sentenceIndex, ...(depth !== undefined ? { depth } : {}) })
    }
    if (list.length > 0) sourceBoundaries = list
  }

  const rawMode = (value as Record<string, unknown>).chapterMode
  const chapterMode: ChapterMode | undefined =
    rawMode === 'original' || rawMode === 'merged' || rawMode === 'smart' || rawMode === 'custom' ? rawMode : undefined

  // timeMap：长度匹配且全是有限数字时直接复用，避免大书再 map 一遍
  let timeMap: number[] | undefined
  if (rawTimeMap) {
    if (rawTimeMap.length === sentences.length) {
      let reusable = true
      for (let i = 0; i < rawTimeMap.length; i++) {
        const entry = rawTimeMap[i]
        if (typeof entry !== 'number' || !Number.isFinite(entry)) {
          reusable = false
          break
        }
      }
      timeMap = reusable
        ? (rawTimeMap as number[])
        : sentences.map((_, index) => {
            const entry = rawTimeMap[index]
            return typeof entry === 'number' && Number.isFinite(entry) ? entry : -1
          })
    } else {
      timeMap = sentences.map((_, index) => {
        const entry = rawTimeMap[index]
        return typeof entry === 'number' && Number.isFinite(entry) ? entry : -1
      })
    }
  }

  return {
    ...(value as unknown as BookData),
    id: value.id.trim(),
    title,
    author:
      typeof value.author === 'string' && value.author.trim()
        ? sanitizeReadableText(value.author).trim()
        : '未知作者',
    filePath: typeof value.filePath === 'string' ? value.filePath : '',
    format: typeof value.format === 'string' ? value.format.toLowerCase() : 'txt',
    sentences,
    chapters,
    ...(sourceBoundaries ? { sourceBoundaries } : {}),
    ...(chapterMode ? { chapterMode } : {}),
    currentSentenceIndex,
    currentChapterIndex: findChapterIndex(chapters, currentSentenceIndex),
    progressPercent: Math.max(0, Math.min(Number.isFinite(progress) ? progress : 0, 100)),
    isCompleted: value.isCompleted === true,
    addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date(0).toISOString(),
    lastReadAt: typeof value.lastReadAt === 'string' ? value.lastReadAt : new Date(0).toISOString(),
    originalSentences,
    editHistory,
    timeMap,
    structure,
    structureMeta
  }
}

export function normalizeBookCollection(value: unknown): BookData[] {
  if (!Array.isArray(value)) return []
  const books = new Map<string, BookData>()
  for (const item of value) {
    const book = normalizeBookData(item)
    if (book) books.set(book.id, book)
  }
  return [...books.values()]
}
