import type {
  MemoryClaim,
  MemoryEvidence,
  MemoryFile,
  TranscriptSegment,
  TranscriptSession
} from '../../../src/global'
import { bigramCoverage, foldInline, normalizeQuote } from '../../utils/quoteText'

/** 单次注入预算（设计 §2.6.2） */
const MAX_BOOK_ITEMS = 12
const MAX_GLOBAL_ITEMS = 3
const MAX_ITEMS_PER_CHAPTER = 4
const MAX_TOTAL_CHARS = 5_000
const MAX_CLAIM_TEXT = 160
const MAX_EXTRAS_PER_ITEM = 3
const MIN_SECTION_CHARS = 60
const RELATED_COVERAGE = 0.2
const MERGE_COVERAGE = 0.6

export interface MemoryInjectionInput {
  bookId: string
  session: TranscriptSession
  bookMemory: MemoryFile
  globalMemory: MemoryFile
}

export interface MemoryInjectionResult {
  section: string
  bookItems: number
  globalItems: number
  truncated: boolean
  injected: boolean
}

interface MergedClaim {
  primary: MemoryClaim
  extras: MemoryClaim[]
  global: boolean
}

function voiceSegments(session: TranscriptSession): TranscriptSegment[] {
  return session.segments.filter(
    (segment) =>
      (segment.intent === 'comment' || segment.intent === 'question') &&
      (segment.rawText.trim() || (segment.correctedText || '').trim())
  )
}

function chapterKeysOf(session: TranscriptSession): Set<string> {
  const keys = new Set<string>()
  for (const segment of voiceSegments(session)) {
    if (segment.chapterRef) keys.add(segment.chapterRef)
  }
  for (const nav of session.navLog || []) {
    if (nav.chapterKey) keys.add(nav.chapterKey)
  }
  return keys
}

function queryTextOf(session: TranscriptSession): string {
  return voiceSegments(session)
    .map((segment) => segment.correctedText || segment.rawText)
    .join('\n')
}

function clipText(text: string): string {
  const folded = foldInline(text)
  return folded.length > MAX_CLAIM_TEXT ? `${folded.slice(0, MAX_CLAIM_TEXT - 1)}…` : folded
}

function evidenceStale(evidence: MemoryEvidence[]): boolean {
  return evidence.some((item) => item.possiblyStale === true)
}

/** 同话题合并：同 kind、同章键，且文本高度重合（包含或 bigram 覆盖率 ≥0.6） */
function canMerge(left: MemoryClaim, right: MemoryClaim): boolean {
  if (left.kind !== right.kind) return false
  if ((left.chapterKey || '') !== (right.chapterKey || '')) return false
  const a = normalizeQuote(left.text)
  const b = normalizeQuote(right.text)
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  return bigramCoverage(left.text, right.text) >= MERGE_COVERAGE
}

function selectRanked(
  claims: MemoryClaim[],
  ctx: { chapterKeys: Set<string>; queryText: string; global: boolean }
): MemoryClaim[] {
  const scored = claims
    .filter((claim) => claim.status === 'active' || claim.status === 'needs_review')
    .map((claim) => {
      const coverage = ctx.queryText ? bigramCoverage(claim.text, ctx.queryText) : 0
      const inChapter = !!claim.chapterKey && ctx.chapterKeys.has(claim.chapterKey)
      const bucket = ctx.global ? 0 : inChapter ? 3 : !claim.chapterKey ? 2 : coverage >= RELATED_COVERAGE ? 1 : 0
      return { claim, bucket, coverage }
    })
  scored.sort((left, right) => {
    if (right.bucket !== left.bucket) return right.bucket - left.bucket
    if (right.coverage !== left.coverage) return right.coverage - left.coverage
    return right.claim.updatedAt.localeCompare(left.claim.updatedAt)
  })
  return scored.map((item) => item.claim)
}

function mergeClaims(claims: MemoryClaim[], global: boolean): MergedClaim[] {
  const merged: MergedClaim[] = []
  for (const claim of claims) {
    const existing = merged.find((item) => canMerge(item.primary, claim))
    if (existing) {
      if (existing.extras.length < MAX_EXTRAS_PER_ITEM) existing.extras.push(claim)
      continue
    }
    merged.push({ primary: claim, extras: [], global })
  }
  return merged
}

function itemLine(item: MergedClaim): string {
  const claim = item.primary
  const tags: string[] = [claim.id, claim.status === 'needs_review' ? 'needs_review' : 'active']
  tags.push(claim.kind === 'understanding' ? '理解' : claim.kind === 'confusion' ? '困惑' : claim.kind === 'stance' ? '立场' : '问题')
  if (item.global) tags.unshift('跨书')
  else if (claim.chapterKey) tags.push(claim.chapterKey)
  tags.push(claim.updatedAt.slice(0, 10))
  if (evidenceStale(claim.evidence)) tags.push('证据可能已过期')
  const head = `[${tags.join('][')}]`
  const lines = [`${head} ${clipText(claim.text)}`]
  for (const extra of item.extras) {
    const note = evidenceStale(extra.evidence) ? '，证据可能已过期' : ''
    lines.push(`  另一次记录（${extra.chapterKey || '跨书'}${note}）：${clipText(extra.text)}`)
  }
  return lines.join('\n')
}

/**
 * 记忆注入（设计 §2.6）：
 * - 只取 active/needs_review，按本章 > 未分章 > 相关 > 新近排序；
 * - 同话题合并，正文用首条原文，其余另起一行；
 * - 失效证据不阻断注入，按条注记；
 * - 只有书本没有强相关条目时才补最多 3 条全局；
 * - 预算 12 条 / 5000 字，过短不注入。
 */
export function buildMemoryInjectionSection(input: MemoryInjectionInput): MemoryInjectionResult {
  const chapterKeys = chapterKeysOf(input.session)
  const queryText = queryTextOf(input.session)
  // 书级文件理论上只含本书 claim；仍按 bookId 过滤，防脏数据跨书注入
  const bookClaims = input.bookMemory.claims.filter(
    (claim) => claim.bookId === null || claim.bookId === input.bookId
  )
  const bookRanked = selectRanked(bookClaims, {
    chapterKeys,
    queryText,
    global: false
  })
  const hasStrongBook = bookRanked.some(
    (claim) =>
      (!!claim.chapterKey && chapterKeys.has(claim.chapterKey)) ||
      (!!queryText && bigramCoverage(claim.text, queryText) >= RELATED_COVERAGE)
  )
  const allBook = mergeClaims(bookRanked, false)
  const allGlobal = hasStrongBook
    ? []
    : mergeClaims(
        selectRanked(input.globalMemory.claims, { chapterKeys, queryText, global: true }),
        true
      )
  // 每章最多 4 条，避免单章挤占其它章的对照信息
  const perChapter = new Map<string, number>()
  const chapterLimited: MergedClaim[] = []
  let itemTruncated = allBook.length > MAX_BOOK_ITEMS || allGlobal.length > MAX_GLOBAL_ITEMS
  for (const item of allBook) {
    const key = item.primary.chapterKey || ''
    const count = perChapter.get(key) || 0
    if (key && count >= MAX_ITEMS_PER_CHAPTER) {
      itemTruncated = true
      continue
    }
    perChapter.set(key, count + 1)
    chapterLimited.push(item)
  }
  const bookItems = chapterLimited.slice(0, MAX_BOOK_ITEMS)
  const globalItems = allGlobal.slice(0, MAX_GLOBAL_ITEMS)

  if (bookItems.length === 0 && globalItems.length === 0) {
    return { section: '', bookItems: 0, globalItems: 0, truncated: false, injected: false }
  }

  const header =
    '【用户此前在本书/其它书留下的相关认知（来自既往录音，可能已过时，仅作对照；不要当成本轮发言，也不要替用户下结论）】'
  const lines: string[] = [header]
  let chars = header.length
  let truncated = false
  let bookCount = 0
  let globalCount = 0
  for (const item of [...bookItems, ...globalItems]) {
    const line = itemLine(item)
    if (chars + line.length + 1 > MAX_TOTAL_CHARS) {
      truncated = true
      break
    }
    chars += line.length + 1
    lines.push(line)
    if (item.global) globalCount += 1
    else bookCount += 1
  }
  const section = lines.join('\n')
  const injected = section.length >= MIN_SECTION_CHARS && bookCount + globalCount > 0
  return {
    section: injected ? section : '',
    bookItems: bookCount,
    globalItems: globalCount,
    truncated: truncated || itemTruncated,
    injected
  }
}
