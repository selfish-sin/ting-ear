/**
 * 统一章节构建层（前后端共用）。
 *
 * 产品约定（分章只在预选页最终确认写库）：
 *  - original（原始，默认）：按书签/目录边界分章；无边界则每 400 句伪分章；
 *    超长章（>400）切开，标题用「原名（第N部分）」；不做「过碎合并」。
 *  - merged（合并）：固定 400 句硬切，不管书签边界，纯按句数均分。
 *    超长章一律按 400 切，标题用「第N部分」。
 *  - smart（智能，v2）：在原始边界基础上，以目标章数上限驱动合并小章。
 *    若原始章数 > 上限（默认 50），按平均句数逐步合并直到 ≤ 上限。
 *    合并后标题保留「首章 · 次章 · …」，超长章在段落停顿处切分。
 *  - custom（自定义）：在任意基础模式上手动勾选相邻章节合并，可保存多套方案。
 *
 * 解析器只负责提取分界点（sourceBoundaries）；导入时默认用 original 切一版入库展示，
 * 用户在预选页可切换 merged/smart/custom 并在「开始阅读」时永久写库。
 */

import type { Block, StructuredChapter } from '../global'

export interface Boundary {
  title: string
  /** 该分界点对应的句子下标（新章节从此句开始） */
  sentenceIndex: number
  /** 目录层级，1=顶级（预留） */
  depth?: number
}

export interface BuiltChapter {
  title: string
  startIndex: number
  sentenceCount: number
}

export type ChapterMode = 'original' | 'merged' | 'smart' | 'custom'

export interface ChapterBuildOptions {
  /** 一章最少句数，不够则向下合并。默认 35 */
  minSentences?: number
  /** 一章最多句数，超出切成子章。默认 400 */
  maxSentences?: number
  /** 无分界点时按尺寸伪分章的每章句数。默认 400 */
  pseudoChunkSize?: number
  /**
   * 跳过超长章切分（splitOversized）。
   * true = 仅合并过小章，不切超长章。
   */
  skipOversizedSplit?: boolean
  /** smart 模式：合并时保留小章标题 */
  keepMergedTitles?: boolean
  /** 全文句子数组（smart 模式用于段落停顿切分） */
  sentences?: string[]
  /** smart 模式：目标章数上限（默认 50） */
  targetMaxChapters?: number
}

/** smart 模式默认目标章数上限 */
export const DEFAULT_TARGET_MAX_CHAPTERS = 50

/** 全局默认：与产品约定一致 */
export const CHAPTER_MIN_SENTENCES = 35
export const CHAPTER_MAX_SENTENCES = 400
export const CHAPTER_PSEUDO_CHUNK = 400

const DEFAULT_MIN = CHAPTER_MIN_SENTENCES
const DEFAULT_MAX = CHAPTER_MAX_SENTENCES
const DEFAULT_PSEUDO = CHAPTER_PSEUDO_CHUNK

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']

/** 把正整数转为简体中文数字（用于兜底章节标题；支持到 9999）。 */
export function toChineseNumber(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return String(n)
  const num = Math.floor(n)
  if (num < 10) return CN_DIGITS[num]
  if (num === 10) return '十'
  if (num < 20) return `十${CN_DIGITS[num - 10]}`
  if (num < 100) {
    const tens = Math.floor(num / 10)
    const ones = num % 10
    return `${CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ''}`
  }
  if (num < 1000) {
    const hundreds = Math.floor(num / 100)
    const rest = num % 100
    if (rest === 0) return `${CN_DIGITS[hundreds]}百`
    if (rest < 10) return `${CN_DIGITS[hundreds]}百零${CN_DIGITS[rest]}`
    // 百位后的 10~19 要带「一」：五百一十二（不是五百十二）
    if (rest < 20) {
      return rest === 10
        ? `${CN_DIGITS[hundreds]}百一十`
        : `${CN_DIGITS[hundreds]}百一十${CN_DIGITS[rest - 10]}`
    }
    return `${CN_DIGITS[hundreds]}百${toChineseNumber(rest)}`
  }
  if (num < 10000) {
    const thousands = Math.floor(num / 1000)
    const rest = num % 1000
    if (rest === 0) return `${CN_DIGITS[thousands]}千`
    if (rest < 100) return `${CN_DIGITS[thousands]}千零${toChineseNumber(rest)}`
    return `${CN_DIGITS[thousands]}千${toChineseNumber(rest)}`
  }
  return String(num)
}

/** 无结构信号时的兜底章节标题：第一部分、第二部分… */
export function buildPseudoChapterTitle(index: number): string {
  return `第${toChineseNumber(index)}部分`
}

/** 超长章切段后缀：第一章标题（第一部分） */
export function buildPartSuffix(partIndex: number): string {
  return `（第${toChineseNumber(partIndex)}部分）`
}

/** 无结构信号时按尺寸伪分章 */
function buildSizeChapters(total: number, chunkSize: number): BuiltChapter[] {
  const chapters: BuiltChapter[] = []
  for (let i = 0; i < total; i += chunkSize) {
    const count = Math.min(chunkSize, total - i)
    chapters.push({
      title: buildPseudoChapterTitle(chapters.length + 1),
      startIndex: i,
      sentenceCount: count
    })
  }
  return chapters
}

/**
 * 把超长章节切成子章（严格 ≤ max）。
 * 若切成多段，每段标题为「原名（第N部分）」；单段保持原名。
 * 若末段 < min 且 min>1，则与上一段均分，避免碎尾。
 */
function splitOversized(
  chapters: BuiltChapter[],
  maxSentences: number,
  minSentences: number
): BuiltChapter[] {
  const out: BuiltChapter[] = []
  for (const ch of chapters) {
    if (ch.sentenceCount <= maxSentences) {
      out.push({ ...ch })
      continue
    }

    // 先算出每段句数，再统一命名
    const sizes: number[] = []
    let remaining = ch.sentenceCount
    while (remaining > 0) {
      if (remaining <= maxSentences) {
        if (remaining < minSentences && sizes.length > 0 && minSentences > 1) {
          const prev = sizes[sizes.length - 1]
          const total = prev + remaining
          const left = Math.floor(total / 2)
          sizes[sizes.length - 1] = left
          sizes.push(total - left)
        } else {
          sizes.push(remaining)
        }
        break
      }
      sizes.push(maxSentences)
      remaining -= maxSentences
    }

    let offset = 0
    const multi = sizes.length > 1
    for (let i = 0; i < sizes.length; i++) {
      const size = sizes[i]
      out.push({
        title: multi ? `${ch.title}${buildPartSuffix(i + 1)}` : ch.title,
        startIndex: ch.startIndex + offset,
        sentenceCount: size
      })
      offset += size
    }
  }
  return out
}

/**
 * 不足 min 的章向下合并（并入下一章）。
 * 末章不足则并入上一章。全书仅一章时保留（即使 < min）。
 *
 * @param keepTitles 合并时是否保留小章标题（smart 模式=true）。
 *                   true → 合并后标题「小章标题 · 下一章标题」
 *                   false → 只保留下一章标题（旧行为）
 */
export function mergeUndersizedDownward(
  chapters: BuiltChapter[],
  minSentences: number,
  keepTitles = false
): BuiltChapter[] {
  if (chapters.length <= 1) return chapters.map((c) => ({ ...c }))
  if (minSentences <= 1) return chapters.map((c) => ({ ...c }))

  const list = chapters.map((c) => ({ ...c }))
  let i = 0
  while (i < list.length) {
    if (list.length === 1) break
    if (list[i].sentenceCount >= minSentences) {
      i++
      continue
    }
    if (i + 1 < list.length) {
      const cur = list[i]
      const next = list[i + 1]
      // smart 模式：保留小章标题，用「·」连接
      const mergedTitle = keepTitles && cur.title && cur.title !== '未命名'
        ? `${cur.title} · ${next.title}`
        : next.title
      list[i + 1] = {
        title: mergedTitle,
        startIndex: cur.startIndex,
        sentenceCount: cur.sentenceCount + next.sentenceCount
      }
      list.splice(i, 1)
      continue
    }
    // 末章不足 → 并入上一章
    const prev = list[i - 1]
    const cur = list[i]
    const mergedTitle = keepTitles && cur.title && cur.title !== '未命名'
      ? `${prev.title} · ${cur.title}`
      : prev.title
    list[i - 1] = {
      title: mergedTitle,
      startIndex: prev.startIndex,
      sentenceCount: prev.sentenceCount + cur.sentenceCount
    }
    list.pop()
    break
  }
  return list
}

// ── 目标章数驱动合并 ─────────────────────────────────────

/**
 * 按目标章数上限合并小章（smart 模式核心算法）。
 *
 * 算法：
 * 1. 若原始章数 ≤ 上限 → 直接返回
 * 2. 计算平均句数 = 总句数 / 上限
 * 3. 按顺序遍历，累加句数：
 *    - 当前组 + 待并入章 < 平均 → 合并到当前组
 *    - 达到平均 → 结束当前组，开新组
 * 4. 合并后标题保留「首章 · 次章 · …」
 * 5. 合并后仍超长(>400)的再切段
 */
export function mergeByTargetCount(
  chapters: BuiltChapter[],
  targetMaxChapters: number,
  keepTitles = true
): BuiltChapter[] {
  if (chapters.length <= targetMaxChapters || chapters.length <= 1) {
    return chapters.map((c) => ({ ...c }))
  }

  const totalSentences = chapters.reduce((sum, c) => sum + c.sentenceCount, 0)
  const avgSize = Math.ceil(totalSentences / targetMaxChapters)

  const result: BuiltChapter[] = []
  let currentGroup: BuiltChapter[] = []
  let currentSize = 0

  for (const ch of chapters) {
    if (currentGroup.length === 0) {
      // 开始新组
      currentGroup = [{ ...ch }]
      currentSize = ch.sentenceCount
      continue
    }

    // 判断是否应该并入当前组
    if (currentSize + ch.sentenceCount <= avgSize || currentGroup.length === 0) {
      // 并入当前组
      currentGroup.push({ ...ch })
      currentSize += ch.sentenceCount
    } else {
      // 结束当前组，开始新组
      result.push(mergeGroup(currentGroup, keepTitles))
      currentGroup = [{ ...ch }]
      currentSize = ch.sentenceCount
    }
  }

  // 最后一组
  if (currentGroup.length > 0) {
    // 如果最后一组太小且已有结果，并入前一组
    if (result.length > 0 && currentSize < avgSize * 0.5) {
      const last = result[result.length - 1]
      const mergedGroup = [last, ...currentGroup]
      result[result.length - 1] = mergeGroup(
        mergedGroup.map((c, i) => ({ ...c, startIndex: i === 0 ? last.startIndex : c.startIndex })),
        keepTitles
      )
    } else {
      result.push(mergeGroup(currentGroup, keepTitles))
    }
  }

  return result
}

/** 把一组章节合并为一章，标题用「·」连接 */
function mergeGroup(group: BuiltChapter[], keepTitles: boolean): BuiltChapter {
  if (group.length === 1) return { ...group[0] }

  const first = group[0]
  const totalSize = group.reduce((sum, c) => sum + c.sentenceCount, 0)

  let title: string
  if (keepTitles) {
    // 保留所有非空标题，用「·」连接
    const titles = group
      .map((c) => c.title)
      .filter((t) => t && t !== '未命名')
    title = titles.length > 0 ? titles.join(' · ') : first.title
  } else {
    title = first.title
  }

  return {
    title,
    startIndex: first.startIndex,
    sentenceCount: totalSize
  }
}

// ── 自适应阈值 ─────────────────────────────────────────────

/**
 * 根据全书章节句数分布计算自适应合并阈值。
 * 取 P25（下四分位），但不低于 10 句、不高于 35 句。
 * - 章节普遍较长（如学术书每章 100+ 句）→ 阈值高（最多 35），只合并极碎的
 * - 章节普遍较短（如诗集、短文集）→ 阈值低（最少 10），避免过度合并
 * - 章节数 ≤ 3 时不合并（太少了）
 */
export function adaptiveMinSentences(chapters: BuiltChapter[]): number {
  if (chapters.length <= 3) return 1
  const sizes = chapters.map((c) => c.sentenceCount).sort((a, b) => a - b)
  // P25 = 第 ceil(0.25 * n) - 1 位（0-indexed）
  const p25Idx = Math.max(0, Math.ceil(sizes.length * 0.25) - 1)
  const p25 = sizes[p25Idx]
  return Math.max(10, Math.min(35, p25))
}

// ── 段落停顿切分 ───────────────────────────────────────────

/** 判断句子是否以自然段落结束标点结尾 */
function isParagraphEnd(sentence: string): boolean {
  const s = sentence.trimEnd()
  return /[。！？…」』)）】】]$/.test(s)
}

/**
 * 在目标切分位置附近找最近的自然段落停顿点。
 * 搜索范围：[target - range, target + range]，找离 target 最近的段落结束位置。
 * 找不到就返回 target 本身（兜底）。
 *
 * @param sentences 全文句子数组
 * @param chapterStart 该章在全句数组中的起始 index
 * @param targetOffset 目标切分位置（相对章节起始的句数偏移）
 * @param range 搜索范围（句数）
 */
function findParagraphBreak(
  sentences: string[],
  chapterStart: number,
  targetOffset: number,
  range = 40
): number {
  const absTarget = chapterStart + targetOffset
  // 从 target 向两侧搜索最近的段落停顿点
  for (let d = 0; d <= range; d++) {
    // 先看 target + d（向后偏移优先，让前段更长）
    if (absTarget + d < sentences.length && isParagraphEnd(sentences[absTarget + d - 1])) {
      return targetOffset + d
    }
    // 再看 target - d
    if (d > 0 && absTarget - d >= chapterStart && isParagraphEnd(sentences[absTarget - d - 1])) {
      return targetOffset - d
    }
  }
  return targetOffset
}

/**
 * 把超长章节按段落停顿切成子章。
 * 与旧 splitOversized 的区别：切分点在自然段落边界，不在段落中间硬切。
 * 若切成多段，每段标题为「原名（第N部分）」；单段保持原名。
 * 若末段 < min 且 min>1，则与上一段均分，避免碎尾。
 */
function splitOversizedSmart(
  chapters: BuiltChapter[],
  maxSentences: number,
  minSentences: number,
  sentences?: string[]
): BuiltChapter[] {
  const out: BuiltChapter[] = []
  for (const ch of chapters) {
    if (ch.sentenceCount <= maxSentences) {
      out.push({ ...ch })
      continue
    }

    // 先算出每段句数（目标 max，但调整为段落停顿位置）
    const sizes: number[] = []
    let remaining = ch.sentenceCount
    let consumed = 0
    while (remaining > 0) {
      if (remaining <= maxSentences) {
        if (remaining < minSentences && sizes.length > 0 && minSentences > 1) {
          const prev = sizes[sizes.length - 1]
          const total = prev + remaining
          const left = Math.floor(total / 2)
          sizes[sizes.length - 1] = left
          sizes.push(total - left)
        } else {
          sizes.push(remaining)
        }
        break
      }
      // 目标切分点：已消费 + maxSentences
      const targetOffset = consumed + maxSentences
      // 如果有句子数组，在段落停顿处切；否则按 max 切（兜底旧逻辑）
      const splitOffset = sentences
        ? findParagraphBreak(sentences, ch.startIndex, targetOffset, Math.min(40, Math.floor(maxSentences * 0.2)))
        : maxSentences
      const chunkSize = splitOffset - consumed
      if (chunkSize < minSentences && sizes.length > 0) {
        // 切分点太靠前，并入上一段
        sizes[sizes.length - 1] += chunkSize
      } else {
        sizes.push(chunkSize)
      }
      consumed = splitOffset
      remaining = ch.sentenceCount - consumed
    }

    let offset = 0
    const multi = sizes.length > 1
    for (let i = 0; i < sizes.length; i++) {
      const size = sizes[i]
      out.push({
        title: multi ? `${ch.title}${buildPartSuffix(i + 1)}` : ch.title,
        startIndex: ch.startIndex + offset,
        sentenceCount: size
      })
      offset += size
    }
  }
  return out
}

/**
 * 由分界点构建章节。
 * @param totalSentences 全文句子总数
 * @param boundaries     分界点列表（任意顺序，内部会排序去重）；空 = 尺寸伪分章
 */
export function buildChapters(
  totalSentences: number,
  boundaries: Boundary[],
  options: ChapterBuildOptions = {}
): BuiltChapter[] {
  const total = totalSentences
  if (total <= 0) return []

  const minSentences = options.minSentences ?? DEFAULT_MIN
  const maxSentences = options.maxSentences ?? DEFAULT_MAX
  const pseudoChunkSize = options.pseudoChunkSize ?? DEFAULT_PSEUDO
  const skipOversizedSplit = options.skipOversizedSplit ?? false
  const keepMergedTitles = options.keepMergedTitles ?? false
  const sentences = options.sentences

  let chapters: BuiltChapter[]

  if (!boundaries || boundaries.length === 0) {
    chapters = buildSizeChapters(total, pseudoChunkSize)
  } else {
    const pts = boundaries
      .map((b) => ({
        title: (b.title || '').trim() || '未命名',
        idx: Math.max(0, Math.min(total - 1, Math.floor(b.sentenceIndex)))
      }))
      .sort((a, b) => a.idx - b.idx)

    const deduped: Array<{ title: string; idx: number }> = []
    for (const p of pts) {
      if (deduped.length === 0 || deduped[deduped.length - 1].idx !== p.idx) {
        deduped.push(p)
      }
    }

    // 间距过滤：original(min=1) 保留几乎全部分界；merged/smart(自适应) 防碎
    const kept: Array<{ title: string; idx: number }> = [deduped[0]]
    for (let i = 1; i < deduped.length; i++) {
      if (deduped[i].idx - kept[kept.length - 1].idx >= minSentences) {
        kept.push(deduped[i])
      }
    }

    chapters = []
    for (let j = 0; j < kept.length; j++) {
      const start = j === 0 ? 0 : kept[j].idx
      const end = j + 1 < kept.length ? kept[j + 1].idx : total
      if (end > start) {
        chapters.push({ title: kept[j].title, startIndex: start, sentenceCount: end - start })
      }
    }
  }

  chapters = mergeUndersizedDownward(chapters, minSentences, keepMergedTitles)
  if (!skipOversizedSplit) {
    // smart 模式有 sentences 数组时用段落停顿切分；否则用旧逻辑
    if (sentences && sentences.length > 0) {
      chapters = splitOversizedSmart(chapters, maxSentences, minSentences, sentences)
    } else {
      chapters = splitOversized(chapters, maxSentences, minSentences)
    }
    chapters = mergeUndersizedDownward(chapters, minSentences, keepMergedTitles)
  }

  return chapters
}

/**
 * 产品四种切法：
 *  - original：保留书签粒度，仅切开 >400 的超长章
 *  - merged：固定 400 句硬切（不管书签边界，纯按句数均分）
 *  - smart：原始边界 + 目标章数上限驱动合并小章 + 段落停顿切分 + 保留小章标题
 *  - custom：在任意基础模式上手动勾选合并（UI 层处理，此处仅透传）
 */
export function buildChaptersByMode(
  totalSentences: number,
  boundaries: Boundary[],
  mode: ChapterMode,
  sentences?: string[],
  options?: { targetMaxChapters?: number; customMerges?: Array<number[]> }
): BuiltChapter[] {
  if (mode === 'original') {
    return buildChapters(totalSentences, boundaries, {
      minSentences: 1,
      maxSentences: CHAPTER_MAX_SENTENCES,
      pseudoChunkSize: CHAPTER_PSEUDO_CHUNK,
      skipOversizedSplit: false
    })
  }

  if (mode === 'merged') {
    // 合并模式：固定 400 句硬切，不管书签边界
    // 先用原始边界拿到章节，然后全部按 400 句重新均分
    return buildChapters(totalSentences, [], {
      minSentences: 1,
      maxSentences: CHAPTER_MAX_SENTENCES,
      pseudoChunkSize: CHAPTER_PSEUDO_CHUNK,
      skipOversizedSplit: false
    })
  }

  if (mode === 'smart') {
    // smart 模式：原始边界 → 目标章数上限驱动合并 → 段落停顿切分
    const targetMax = options?.targetMaxChapters ?? DEFAULT_TARGET_MAX_CHAPTERS

    // 1. 先用原始边界算一版章节（不合并不切超长）
    const rawChapters = buildChapters(totalSentences, boundaries, {
      minSentences: 1,
      maxSentences: Infinity,
      pseudoChunkSize: CHAPTER_PSEUDO_CHUNK,
      skipOversizedSplit: true
    })

    // 2. 目标章数上限驱动合并
    const merged = mergeByTargetCount(rawChapters, targetMax, true)

    // 3. 切超长章（段落停顿切分）
    if (sentences && sentences.length > 0) {
      return splitOversizedSmart(merged, CHAPTER_MAX_SENTENCES, 10, sentences)
    }
    return splitOversized(merged, CHAPTER_MAX_SENTENCES, 10)
  }

  // custom 模式：在基础模式上应用手动合并
  // 基础模式默认用 original，也可基于 smart
  const baseMode: ChapterMode = 'original'
  const baseChapters = buildChaptersByMode(totalSentences, boundaries, baseMode, sentences, options)

  if (options?.customMerges && options.customMerges.length > 0) {
    return applyCustomMerges(baseChapters, options.customMerges)
  }

  return baseChapters
}

/** 应用自定义合并方案：merges 是要合并的章节下标组 */
export function applyCustomMerges(
  chapters: BuiltChapter[],
  merges: Array<number[]>
): BuiltChapter[] {
  if (!merges || merges.length === 0) return chapters.map((c) => ({ ...c }))

  // 构建合并映射：哪些下标被合并到哪一组
  const mergeSet = new Map<number, number[]>() // groupIndex → indices
  const indexToGroup = new Map<number, number>()
  merges.forEach((group, gi) => {
    mergeSet.set(gi, group)
    group.forEach((idx) => indexToGroup.set(idx, gi))
  })

  const result: BuiltChapter[] = []
  let i = 0
  while (i < chapters.length) {
    if (indexToGroup.has(i)) {
      const gi = indexToGroup.get(i)!
      const group = mergeSet.get(gi)!
      // 确保这组的所有成员都还没被消费
      const groupChapters = group
        .filter((idx) => idx >= i)
        .map((idx) => chapters[idx])
        .filter(Boolean)
      if (groupChapters.length > 0) {
        result.push(mergeGroup(groupChapters, true))
        // 跳过这组所有成员
        const maxIdx = Math.max(...group)
        i = maxIdx + 1
        continue
      }
    }
    // 不在合并组中，原样保留
    result.push({ ...chapters[i] })
    i++
  }

  return result
}

/** 章节表 → 分界点（用于旧书迁移 / 从已有章节恢复原料） */
export function chaptersToBoundaries(
  chapters: Array<{ title: string; startIndex: number; sentenceCount?: number }>
): Boundary[] {
  if (!chapters?.length) return []
  return chapters
    .filter((c) => Number.isFinite(c.startIndex) && c.startIndex >= 0)
    .map((c) => ({
      title: (c.title || '').trim() || '未命名',
      sentenceIndex: Math.floor(c.startIndex)
    }))
}

/**
 * 把解析器已产出的原始章节列表再过一遍归一化。
 * 默认只合并过小章节（min=35），不切超长章。
 * 新逻辑请优先用 buildChaptersByMode。
 */
export function refineChapters(
  totalSentences: number,
  rawChapters: Array<{ title: string; startIndex: number; sentenceCount: number }>,
  options: ChapterBuildOptions = {}
): BuiltChapter[] {
  if (!rawChapters.length) {
    return buildChapters(totalSentences, [], options)
  }
  const boundaries: Boundary[] = rawChapters.map((c) => ({
    title: c.title,
    sentenceIndex: c.startIndex
  }))
  const skipOversizedSplit = options.skipOversizedSplit ?? true
  return buildChapters(totalSentences, boundaries, { ...options, skipOversizedSplit })
}

/**
 * 对已有句子列表重建章节：
 * 1. 若有 rawChapters → 按 mode（默认 original）重建
 * 2. 否则尝试正文标题启发式
 * 3. 再没有 → 400 句伪分章
 */
export function rebuildChaptersForSentences(
  sentences: string[],
  rawChapters?: Array<{ title: string; startIndex: number; sentenceCount: number }>,
  options: ChapterBuildOptions & { mode?: ChapterMode } = {}
): BuiltChapter[] {
  const total = sentences.length
  if (total <= 0) return []
  const mode = options.mode ?? 'original'

  if (rawChapters && rawChapters.length > 0) {
    const looksLikeSingleBlob =
      rawChapters.length === 1 &&
      (rawChapters[0].sentenceCount >= total ||
        /^(正文|全文|全书|未命名)/.test(rawChapters[0].title.trim()))
    if (!looksLikeSingleBlob) {
      return buildChaptersByMode(total, chaptersToBoundaries(rawChapters), mode, sentences)
    }
  }

  const headingBounds = detectHeadingBoundaries(sentences)
  return buildChaptersByMode(total, headingBounds, mode, sentences)
}

// ── 标题启发式识别 ──────────────────────────────────────────

const HEADING_PATTERNS: RegExp[] = [
  /^第[0-9一二三四五六七八九十百千零两]+[章回节部卷篇集]/,
  /^chapter\s+[0-9ivxlc]+/i,
  /^part\s+[0-9ivxlc]+/i,
  /^section\s+[0-9.]+/i,
  /^(楔子|序[言章]?|前言|引[子言]|尾声|后记|跋|卷首语|附录|番外)/
]

/**
 * 把已有 structure 的 blocks 按句子范围分配进新的章节划分（重切/失步时用）。
 *
 * 为什么要它：章节被重新切分时直接 `buildSkeletonStructure` 会把全书结构拍平
 * （标题层级、列表、表格全丢且不可恢复）。这里保住块，只换章节壳。
 *
 * 规则：
 * - 跨章节边界的块在两侧都保留（切开会造成句子与文本错位）
 * - 零长度块（heading）归属它所在位置之后的那一章，含章首
 * - 只有真正畸形的巨书才该退回骨架（由调用方按 block 总量判断）
 */
export function reassignBlocksToChapters(
  structure: StructuredChapter[],
  chapters: Array<{ title: string; startIndex: number; sentenceCount: number }>
): StructuredChapter[] {
  const allBlocks = structure.flatMap((chapter) => chapter.blocks || [])
  allBlocks.sort(
    (a, b) => a.sentenceRange[0] - b.sentenceRange[0] || a.sentenceRange[1] - b.sentenceRange[1]
  )

  let cursorBlock = 0
  return chapters.map((chapter, chapterIndex) => {
    const start = chapter.startIndex
    const end = start + chapter.sentenceCount
    const isLast = chapterIndex === chapters.length - 1

    // 跳过已完全落在前面章节的块；章首的零长度块（heading）留在本章
    while (cursorBlock < allBlocks.length) {
      const [blockStart, blockEnd] = allBlocks[cursorBlock].sentenceRange
      if (blockEnd > start) break
      if (blockEnd === start && blockStart === blockEnd) break
      cursorBlock += 1
    }

    const blocks: Block[] = []
    let index = cursorBlock
    while (index < allBlocks.length) {
      const block = allBlocks[index]
      const [blockStart, blockEnd] = block.sentenceRange
      const isPoint = blockStart === blockEnd
      if (blockStart > end) break
      // 从下一章起点开始的块留给下一章（最后一章保留贴边的零长度块）
      if (!isLast && blockStart >= end) break
      if (blockEnd > start) blocks.push(block)
      else if (isPoint && blockStart >= start) blocks.push(block)
      index += 1
    }

    return {
      title: chapter.title,
      level: 1,
      blocks,
      sentenceRange: [start, end] as [number, number]
    }
  })
}

/**
 * 从句子序列里识别章节标题（短句且匹配章节模式），返回分界点。
 */
export function detectHeadingBoundaries(sentences: string[]): Boundary[] {
  const boundaries: Boundary[] = []
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i].trim()
    if (s.length === 0 || s.length > 48) continue
    if (HEADING_PATTERNS.some((re) => re.test(s))) {
      boundaries.push({ title: s, sentenceIndex: i })
    }
  }
  return boundaries
}

// ── 章节标题形态分类（AI 章节名生成用） ─────────────────────

export type ChapterTitleKind =
  | 'original' // 原章：原文自带标题（永不 AI 改名）
  | 'pseudo' // 纯编号伪分章：第一部分/第二部分…（永不 AI 改名）
  | 'part-suffix' // 硬切后缀：原名（第N部分）
  | 'merged-join' // 合并拼接：首章 · 次章 · …
  | 'placeholder' // 占位名：未命名/全文/正文/全书

const PLACEHOLDER_TITLES = new Set(['未命名', '全文', '正文', '全书'])
const PSEUDO_TITLE_RE = /^第[0-9一二三四五六七八九十百千零两]+部分$/
const PART_SUFFIX_RE = /（第[0-9一二三四五六七八九十百千零两]+部分）$/

/**
 * 判定章节标题形态。判定顺序：占位 → 纯编号 → 硬切后缀 → 合并拼接 → 原章。
 * 注意「 · 」（空格+间隔号+空格）是 mergeGroup 的拼接分隔符；
 * 原文人名/书名间隔号（U+00B7）两侧无空格，不会误判。
 */
export function classifyChapterTitle(rawTitle: string): ChapterTitleKind {
  const t = (rawTitle || '').trim()
  if (!t || PLACEHOLDER_TITLES.has(t)) return 'placeholder'
  if (PSEUDO_TITLE_RE.test(t)) return 'pseudo'
  if (PART_SUFFIX_RE.test(t)) return 'part-suffix'
  if (t.split(' · ').filter((seg) => seg.trim().length > 0).length >= 2) return 'merged-join'
  return 'original'
}

/**
 * AI 章节名生成的目标形态：程序拼出来/占位的标题。
 * 原章（original）与纯编号伪分章（pseudo）一律不动。
 */
export function isAiRenamableTitle(rawTitle: string): boolean {
  const kind = classifyChapterTitle(rawTitle)
  return kind === 'part-suffix' || kind === 'merged-join' || kind === 'placeholder'
}

// ── 自定义合并方案 ─────────────────────────────────────────

/** 自定义合并方案：用户在预选页手动勾选合并相邻章节后保存的方案 */
export interface CustomMergePlan {
  /** 方案名称 */
  name: string
  /** 基础模式：在此模式生成的章节上做手动合并 */
  baseMode: ChapterMode
  /** 合并组：每组是要合并的章节下标列表（按顺序相邻） */
  merges: Array<number[]>
  /** 创建时间 */
  createdAt: string
}
