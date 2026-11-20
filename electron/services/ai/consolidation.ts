import { createHash, randomUUID } from 'node:crypto'
import type {
  MemoryClaim,
  MemoryClaimKind,
  MemoryClaimOrigin,
  MemoryConsolidationReceipt,
  MemoryEvidence,
  MemoryFile,
  TranscriptSegment,
  TranscriptSession
} from '../../../src/global'
import {
  isUserEdited,
  resolveSegmentText,
  segmentHasText,
  type ResolvedTextSource
} from '../../../src/utils/transcriptText'
import { bigramCoverage, foldInline, normalizeQuote } from '../../utils/quoteText'
import type { MemoryDroppedAction, MemoryMutationOutcome } from './memory-store'
import { computeConfidence, dedupeEvidence } from './memory-store'
import { clipTextHeadTail } from './text-budget'

export type ConsolidationOp = 'EXP' | 'REV' | 'CON' | 'RES' | 'DUP'

export interface ConsolidationMessage {
  role: 'system' | 'user'
  content: string
}

export type ConsolidationLog = (
  level: 'info' | 'warn' | 'error',
  message: string,
  context?: Record<string, unknown>
) => void

export interface ConsolidationInput {
  bookId: string
  /** 主分析已落盘、带回填 intent/correctedText 的 session */
  session: TranscriptSession
  bookMemory: MemoryFile
  globalMemory: MemoryFile
  callText: (messages: ConsolidationMessage[], signal: AbortSignal) => Promise<string>
  signal?: AbortSignal
  log?: ConsolidationLog
}

export interface RawConsolidationAction {
  op: ConsolidationOp
  /** 原始数组下标，用于日志与冲突记录 */
  index: number
  targetId?: string
  claim?: Record<string, unknown>
  evidence?: unknown
}

export interface ConsolidationCandidateSnapshot {
  text: string
  status: string
  kind: string
  userEdited: boolean
}

export interface ConsolidationPlan {
  /** 写入的目标文件 */
  scope: 'book' | 'global'
  bookId: string | null
  /** 证据来源书（全局动作也需要） */
  sourceBookId: string
  actions: RawConsolidationAction[]
  /** 模型本轮看到的候选快照：执行端据此拒绝迟到/陈旧动作 */
  snapshot: Record<string, ConsolidationCandidateSnapshot>
  receipt: { sessionId: string; inputFingerprint: string; at: string }
}

export interface ConsolidationPrepared {
  sessionId: string
  inputFingerprint: string
  plans: ConsolidationPlan[]
  bookCandidates: number
  globalCandidates: number
  truncated: boolean
  dropped: MemoryDroppedAction[]
  promptChars: number
}

export interface ConsolidationRunResult {
  ok: boolean
  skipped?: boolean
  error?: string
  code?: 'model_error' | 'parse_error' | 'aborted' | 'invalid_response'
  prepared?: ConsolidationPrepared
  rawPreview?: string
}

const MAX_ACTIONS = 12
const DISCOVERY_CHAR_LIMIT = 8_000
const MEMORY_CHAR_LIMIT = 12_000
const MEMORY_MAX_ITEMS = 80
const BOOK_ITEM_QUOTA = 60
const GLOBAL_ITEM_QUOTA = 20
const CANDIDATE_TEXT_MAX = 160
const CLAIM_TEXT_MAX = 200
const QUOTE_MAX = 500
const NOTE_MAX = 200
const RECALL_MARKERS = ['之前', '上次', '以前', '原来', '我以为', '判断不对', '说错', '收回', '改口']

const OP_PRIORITY: Record<ConsolidationOp, number> = {
  REV: 4,
  CON: 3,
  RES: 2,
  DUP: 1,
  EXP: 0
}

const CLAIM_KINDS: MemoryClaimKind[] = ['understanding', 'confusion', 'stance', 'question']
const CLAIM_ORIGINS: MemoryClaimOrigin[] = ['user_stated', 'model_inferred']

function nowIso(): string {
  return new Date().toISOString()
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 幂等指纹：只取 saved session 的稳定业务字段（排除 finding id/时间戳/revision） */
export function computeConsolidationFingerprint(session: TranscriptSession): string {
  const findings = (session.analysis?.findings || []).map((finding) => ({
    kind: finding.kind,
    text: finding.text,
    anchor: finding.anchor
      ? {
          sentenceIndex: finding.anchor.sentenceIndex,
          chapterKey: finding.anchor.chapterKey,
          quote: finding.anchor.quote
        }
      : null
  }))
  const segments = session.segments
    .filter((segment) => segment.intent === 'comment' || segment.intent === 'question')
    .map((segment) => ({
      id: segment.id,
      rawText: segment.rawText,
      correctedText: segment.correctedText || '',
      // 只在有人工稿时才进指纹，保证旧会话指纹不变（否则旧 receipt 全部失效）
      ...(isUserEdited(segment) ? { editedText: segment.editedText } : {}),
      intent: segment.intent,
      chapter: segment.chapterRef || ''
    }))
  const payload = {
    sessionId: session.id,
    summary: session.analysis?.summary || '',
    findings,
    segments
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
}

function sessionOrder(session: TranscriptSession): Map<string, number> {
  const order = new Map<string, number>()
  session.segments.forEach((segment, index) => order.set(segment.id, index))
  return order
}

function commentSegments(session: TranscriptSession): TranscriptSegment[] {
  return session.segments.filter(
    (segment) =>
      (segment.intent === 'comment' || segment.intent === 'question') && segmentHasText(segment)
  )
}

function queryTextOf(session: TranscriptSession): string {
  return commentSegments(session)
    .map((segment) => resolveSegmentText(segment))
    .join('\n')
}

function chapterKeysOf(session: TranscriptSession): Set<string> {
  const keys = new Set<string>()
  for (const segment of commentSegments(session)) {
    if (segment.chapterRef) keys.add(segment.chapterRef)
  }
  for (const nav of session.navLog || []) {
    if (nav.chapterKey) keys.add(nav.chapterKey)
  }
  return keys
}

export function hasRecallSignal(text: string): boolean {
  return RECALL_MARKERS.some((marker) => text.includes(marker))
}

interface CandidateSelection {
  book: MemoryClaim[]
  global: MemoryClaim[]
  truncated: boolean
}

function candidateLine(claim: MemoryClaim): string {
  const status = claim.status === 'needs_review' ? 'needs_review待复核' : claim.status
  const text = clipTextHeadTail(foldInline(claim.text), CANDIDATE_TEXT_MAX)
  const edited = claim.userEdited ? ' [userEdited 文本只读]' : ''
  return `[${claim.id}][${claim.kind}][${status}][${claim.chapterKey || '-'}][${claim.updatedAt.slice(0, 10)}]${edited} ${text}`
}

interface RankedClaim {
  claim: MemoryClaim
  bucket: number
  coverage: number
}

function rankClaims(
  claims: MemoryClaim[],
  ctx: {
    chapterKeys: Set<string>
    queryText: string
    recall: boolean
    scope: 'book' | 'global'
  }
): RankedClaim[] {
  const ranked: RankedClaim[] = []
  for (const claim of claims) {
    if (claim.status !== 'active' && claim.status !== 'needs_review') continue
    const coverage = ctx.queryText ? bigramCoverage(claim.text, ctx.queryText) : 0
    let bucket = 0
    if (ctx.scope === 'book' && claim.chapterKey && ctx.chapterKeys.has(claim.chapterKey)) bucket = 3
    else if (coverage >= 0.2) bucket = 2
    else if (ctx.scope === 'book' && !claim.chapterKey) bucket = 1
    if (ctx.recall) bucket = Math.max(bucket, 2)
    ranked.push({ claim, bucket, coverage })
  }
  ranked.sort((left, right) => {
    if (right.bucket !== left.bucket) return right.bucket - left.bucket
    if (right.coverage !== left.coverage) return right.coverage - left.coverage
    if (right.claim.updatedAt !== left.claim.updatedAt) {
      return right.claim.updatedAt.localeCompare(left.claim.updatedAt)
    }
    return left.claim.id.localeCompare(right.claim.id)
  })
  return ranked
}

/** 候选选择：当前章 > 文本相关/回指 > 未分章 > 其余；书 60 / 全局 20，名额互补，总 80 条 12000 字 */
function selectCandidates(
  bookMemory: MemoryFile,
  globalMemory: MemoryFile,
  session: TranscriptSession
): CandidateSelection {
  const chapterKeys = chapterKeysOf(session)
  const queryText = queryTextOf(session)
  const recall = hasRecallSignal(queryText)
  const bookRanked = rankClaims(bookMemory.claims, {
    chapterKeys,
    queryText,
    recall,
    scope: 'book'
  })
  const globalRanked = rankClaims(globalMemory.claims, {
    chapterKeys,
    queryText,
    recall,
    scope: 'global'
  })
  let bookTake = Math.min(bookRanked.length, BOOK_ITEM_QUOTA)
  let globalTake = Math.min(globalRanked.length, GLOBAL_ITEM_QUOTA)
  const spare = MEMORY_MAX_ITEMS - bookTake - globalTake
  if (spare > 0 && bookTake < bookRanked.length) {
    bookTake += Math.min(spare, bookRanked.length - bookTake)
  }
  const spareAfterBook = MEMORY_MAX_ITEMS - bookTake - globalTake
  if (spareAfterBook > 0 && globalTake < globalRanked.length) {
    globalTake += Math.min(spareAfterBook, globalRanked.length - globalTake)
  }
  const selectedBook: MemoryClaim[] = []
  const selectedGlobal: MemoryClaim[] = []
  let chars = 0
  let truncated = false
  const push = (target: MemoryClaim[], claim: MemoryClaim) => {
    const line = candidateLine(claim)
    if (chars + line.length + 1 > MEMORY_CHAR_LIMIT) {
      truncated = true
      return
    }
    chars += line.length + 1
    target.push(claim)
  }
  for (const item of bookRanked.slice(0, bookTake)) push(selectedBook, item.claim)
  for (const item of globalRanked.slice(0, globalTake)) push(selectedGlobal, item.claim)
  if (bookTake < bookRanked.length || globalTake < globalRanked.length) truncated = true
  return { book: selectedBook, global: selectedGlobal, truncated }
}

export function buildDiscoveryBlock(session: TranscriptSession): { text: string; truncated: boolean } {
  const lines: string[] = []
  const summary = session.analysis?.summary?.trim()
  if (summary) lines.push(`【本次小结】${foldInline(summary)}`)
  const findings = session.analysis?.findings || []
  if (findings.length > 0) {
    lines.push('【本次发现】')
    for (const finding of findings) {
      lines.push(`- [${finding.kind}] ${foldInline(finding.text)}`)
    }
  }
  const segments = commentSegments(session)
  if (segments.length > 0) {
    lines.push('【本次评论/提问（按会话顺序）】')
    for (const segment of segments) {
      const text = foldInline(resolveSegmentText(segment))
      lines.push(`- [${segment.intent || 'unknown'}] 段${segment.id}: ${text}`)
    }
  }
  let text = lines.join('\n')
  let truncated = false
  if (text.length > DISCOVERY_CHAR_LIMIT) {
    text = clipTextHeadTail(text, DISCOVERY_CHAR_LIMIT)
    truncated = true
  }
  return { text, truncated }
}

const OUTPUT_CONTRACT = `只输出 JSON（不要代码块、不要解释）：
{"actions":[
  {"op":"EXP","claim":{"bookId":"当前书id或null","chapterKey":"章键可空","kind":"understanding|confusion|stance|question","text":"1-200字原子主张","origin":"user_stated|model_inferred","evidence":[{"sessionId":"当前会话id","segmentIds":["段id"],"quote":"来自评论/提问段的原文","note":"可选"}],"premises":["同文件claim id"]}},
  {"op":"REV","targetId":"旧claim id","claim":{...同上...}},
  {"op":"CON","targetId":"旧claim id","evidence":[{"sessionId":"当前会话id","segmentIds":["段id"]}]},
  {"op":"RES","targetId":"困惑/问题 claim id","evidence":[{"sessionId":"当前会话id","segmentIds":["段id"],"quote":"可空"}]},
  {"op":"DUP","targetId":"重复的旧claim id"}
]}
最多 12 个动作；没有变化时输出 {"actions":[]}。`

function buildMessages(
  input: ConsolidationInput,
  discovery: string,
  selection: CandidateSelection
): ConsolidationMessage[] {
  const bookLines = selection.book.map(candidateLine).join('\n') || '（无）'
  const globalLines = selection.global.map(candidateLine).join('\n') || '（无）'
  return [
    {
      role: 'system',
      content:
        '你是读者认知记忆的整合助教。用户一边读书一边口述评论，本次主分析已产出小结与发现。' +
        '你的任务是把本次认知与既有记忆对照，只输出五种动作。\n' +
        '纪律：1) 观察与推断分离，origin=user_stated 只能用于有可定位原话（quote 必须逐字来自该 evidence 的评论/提问段）的主张，否则用 model_inferred；' +
        '2) 绝不改写任何既有 claim 的文本，修正只能 REV（旧条目 superseded + 新 claim 的 predecessor 由程序指向旧条目）；' +
        '3) 重复表述不是独立证据，不提升置信度；4) 依赖某条旧认知时才填 premises，宁缺毋滥；' +
        '5) 只能操作候选列表里的 id，禁止编造 id；6) 禁止输出 id/status/confidence/predecessor/userEdited/时间戳/来源书/hash。\n' +
        OUTPUT_CONTRACT
    },
    {
      role: 'user',
      content:
        `当前书：${input.bookId}\n当前会话：${input.session.id}\n\n` +
        `${discovery}\n\n` +
        `【本书既有记忆（active/needs_review）】\n${bookLines}\n\n` +
        `【全局既有记忆（active/needs_review，仅作补充）】\n${globalLines}\n\n` +
        '请判断本次认知是否需要新增、修正、收回、解答或标记重复，按契约输出动作。'
    }
  ]
}

function extractJson(raw: string): unknown | null {
  const text = raw.trim()
  if (!text) return null
  const direct = tryParse(text)
  if (direct !== undefined) return direct
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const sliced = tryParse(text.slice(start, end + 1))
    if (sliced !== undefined) return sliced
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) {
    const inside = tryParse(fenced[1].trim())
    if (inside !== undefined) return inside
  }
  return null
}

function tryParse(text: string): unknown | undefined {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 解析模型响应：根对象 + actions 数组；单动作非法只丢该动作 */
export function parseConsolidationResponse(raw: string): {
  ok: boolean
  actions: RawConsolidationAction[]
  dropped: MemoryDroppedAction[]
  error?: string
} {
  const root = extractJson(raw)
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    return { ok: false, actions: [], dropped: [], error: '根对象无效' }
  }
  const actionsRaw = (root as Record<string, unknown>).actions
  if (!Array.isArray(actionsRaw)) {
    return { ok: false, actions: [], dropped: [], error: 'actions 不是数组' }
  }
  const actions: RawConsolidationAction[] = []
  const dropped: MemoryDroppedAction[] = []
  actionsRaw.forEach((item, index) => {
    if (actions.length >= MAX_ACTIONS) {
      dropped.push({ actionIndex: index, reason: 'action_budget_exceeded' })
      return
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      dropped.push({ actionIndex: index, reason: 'invalid_action' })
      return
    }
    const record = item as Record<string, unknown>
    const op = record.op
    if (op !== 'EXP' && op !== 'REV' && op !== 'CON' && op !== 'RES' && op !== 'DUP') {
      dropped.push({ actionIndex: index, reason: 'unknown_op' })
      return
    }
    const action: RawConsolidationAction = { op, index }
    if (typeof record.targetId === 'string' && record.targetId.trim()) {
      action.targetId = record.targetId.trim()
    }
    if (record.claim && typeof record.claim === 'object' && !Array.isArray(record.claim)) {
      action.claim = record.claim as Record<string, unknown>
    }
    if (record.evidence !== undefined) action.evidence = record.evidence
    if ((op === 'EXP' || op === 'REV') && !action.claim) {
      dropped.push({ actionIndex: index, reason: 'missing_claim' })
      return
    }
    if (op !== 'EXP' && !action.targetId) {
      dropped.push({ actionIndex: index, reason: 'missing_target' })
      return
    }
    actions.push(action)
  })
  return { ok: true, actions, dropped }
}

interface EvidenceValidation {
  evidence: MemoryEvidence
  supportsUserStated: boolean
  quoteDropped?: string
}

/**
 * 证据结构校验 + quote 精确包含（设计 §2.4）：
 * - 只取该 evidence 自己的 segmentIds；
 * - 多段必须按 session 顺序连续相邻，否则不拼接匹配；
 * - user_stated 要求来源段 intent 为 comment/question；
 * - 命中 raw → raw；仅命中 correctedText → corrected；命中人工稿 → user_edited；都不中则移除 quote。
 */
function validateEvidence(
  raw: unknown,
  session: TranscriptSession,
  bookId: string
): EvidenceValidation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId : ''
  if (sessionId !== session.id) return null
  const segmentIdsRaw = Array.isArray(record.segmentIds) ? record.segmentIds : []
  const segmentIds = [
    ...new Set(segmentIdsRaw.filter((item): item is string => typeof item === 'string' && !!item))
  ]
  if (segmentIds.length === 0) return null
  const order = sessionOrder(session)
  if (segmentIds.some((id) => !order.has(id))) return null
  segmentIds.sort((left, right) => (order.get(left) as number) - (order.get(right) as number))
  const segments = segmentIds.map(
    (id) => session.segments[order.get(id) as number]
  ) as TranscriptSegment[]
  const contiguous = segments.every((segment, index) => {
    if (index === 0) return true
    const previous = order.get(segments[index - 1].id) as number
    return (order.get(segment.id) as number) === previous + 1
  })
  const supportsUserStated = segments.every(
    (segment) => segment.intent === 'comment' || segment.intent === 'question'
  )
  const evidence: MemoryEvidence = {
    bookId,
    sessionId,
    segmentIds,
    possiblyStale: false,
    bookContentHash: session.bookContentHash
  }
  const firstSegment = segments[0]
  const chapterKey =
    firstSegment.chapterRef ||
    session.startChapterKey
  if (chapterKey) evidence.chapterKey = chapterKey
  if (firstSegment.chapterTitle) evidence.chapterTitle = firstSegment.chapterTitle
  const quote = typeof record.quote === 'string' ? record.quote.trim() : ''
  let quoteDropped: string | undefined
  if (quote) {
    const normalizedQuote = normalizeQuote(quote)
    if (!normalizedQuote) {
      quoteDropped = 'empty_quote'
    } else if (!supportsUserStated) {
      quoteDropped = 'not_user_speech'
    } else if (!contiguous) {
      quoteDropped = 'segments_not_contiguous'
    } else {
      // 人工稿优先判定：引文来自用户改稿时不得标成 raw/corrected
      const matched = matchQuoteSource(segments, normalizedQuote)
      if (matched) {
        evidence.quote = quote.slice(0, QUOTE_MAX)
        evidence.quoteSource = matched
      } else {
        quoteDropped = 'quote_not_found'
      }
    }
  }
  const note = typeof record.note === 'string' ? foldInline(record.note) : ''
  if (note) evidence.note = note.slice(0, NOTE_MAX)
  if (!evidence.bookContentHash) delete evidence.bookContentHash
  return { evidence, supportsUserStated, quoteDropped }
}

/**
 * 引文命中哪一层文本：人工稿 → 原稿 → 清洗稿。
 * 只有存在人工稿时才比较人工稿层，避免把未改稿段落误标成 user_edited。
 */
function matchQuoteSource(
  segments: TranscriptSegment[],
  normalizedQuote: string
): ResolvedTextSource | null {
  const layers: Array<{ source: ResolvedTextSource; text: string }> = []
  if (segments.some((segment) => isUserEdited(segment))) {
    layers.push({
      source: 'user_edited',
      text: segments.map((segment) => (isUserEdited(segment) ? segment.editedText : '')).join('')
    })
  }
  layers.push({ source: 'raw', text: segments.map((segment) => segment.rawText).join('') })
  layers.push({ source: 'corrected', text: segments.map((segment) => resolveSegmentText(segment)).join('') })
  for (const layer of layers) {
    if (normalizeQuote(layer.text).includes(normalizedQuote)) return layer.source
  }
  return null
}

interface NewClaimBuild {
  claim?: MemoryClaim
  dropped?: string
  quoteDropped: string[]
}

function buildNewClaim(
  raw: Record<string, unknown>,
  ctx: {
    scope: 'book' | 'global'
    bookId: string
    session: TranscriptSession
    now: string
  }
): NewClaimBuild {
  const quoteDropped: string[] = []
  const textRaw = typeof raw.text === 'string' ? foldInline(raw.text) : ''
  if (!textRaw) return { dropped: 'empty_text', quoteDropped }
  const text = clipTextHeadTail(textRaw, CLAIM_TEXT_MAX)
  const kind = raw.kind
  if (typeof kind !== 'string' || !(CLAIM_KINDS as string[]).includes(kind)) {
    return { dropped: 'invalid_kind', quoteDropped }
  }
  const originRaw = raw.origin
  const origin: MemoryClaimOrigin =
    typeof originRaw === 'string' && (CLAIM_ORIGINS as string[]).includes(originRaw)
      ? (originRaw as MemoryClaimOrigin)
      : 'model_inferred'
  const evidenceRaw = Array.isArray(raw.evidence) ? raw.evidence : []
  const evidence: MemoryEvidence[] = []
  let directUserStated = false
  for (const item of evidenceRaw) {
    const validated = validateEvidence(item, ctx.session, ctx.bookId)
    if (!validated) continue
    if (validated.quoteDropped) quoteDropped.push(validated.quoteDropped)
    if (validated.supportsUserStated && validated.evidence.quote && validated.evidence.quoteSource) {
      directUserStated = true
    }
    evidence.push(validated.evidence)
  }
  const uniqueEvidence = dedupeEvidence(evidence)
  if (uniqueEvidence.length === 0) {
    return { dropped: 'no_valid_evidence', quoteDropped }
  }
  const finalOrigin: MemoryClaimOrigin = origin === 'user_stated' && directUserStated
    ? 'user_stated'
    : 'model_inferred'
  if (origin === 'user_stated' && !directUserStated) quoteDropped.push('origin_downgraded')
  const claim: MemoryClaim = {
    id: `c-${randomUUID()}`,
    bookId: ctx.scope === 'global' ? null : ctx.bookId,
    kind: kind as MemoryClaimKind,
    text,
    status: 'active',
    origin: finalOrigin,
    confidence: computeConfidence(uniqueEvidence),
    evidence: uniqueEvidence,
    premises: [],
    createdAt: ctx.now,
    updatedAt: ctx.now,
    userEdited: false
  }
  if (ctx.scope === 'book') {
    const chapterKey =
      uniqueEvidence.find((item) => !!item.chapterKey)?.chapterKey || ''
    if (chapterKey) claim.chapterKey = chapterKey
  }
  if (typeof raw.premises !== 'undefined' && !Array.isArray(raw.premises)) {
    // 非数组 premises 忽略（不因此丢弃 claim）
  }
  return { claim, quoteDropped }
}

/** premises 校验：同文件、存在、active/needs_review、去重、排除自依赖 */
function sanitizePremises(
  raw: unknown,
  file: MemoryFile,
  forbidden: Array<string | undefined>
): string[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set(
    file.claims
      .filter((claim) => claim.status === 'active' || claim.status === 'needs_review')
      .map((claim) => claim.id)
  )
  const blocked = new Set(forbidden.filter((item): item is string => !!item))
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item || blocked.has(item)) continue
    if (!allowed.has(item) || result.includes(item)) continue
    result.push(item)
  }
  return result
}

function supportEvidence(
  raw: unknown,
  session: TranscriptSession,
  bookId: string
): MemoryEvidence | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  for (const item of raw) {
    const validated = validateEvidence(item, session, bookId)
    if (!validated) continue
    if (!validated.supportsUserStated) continue
    return validated.evidence
  }
  return null
}

function actionScope(
  action: RawConsolidationAction,
  bookId: string,
  bookMemory: MemoryFile,
  globalMemory: MemoryFile
): { scope: 'book' | 'global' } | { dropped: string } {
  if (action.op === 'EXP') {
    const rawBookId = action.claim?.bookId
    if (rawBookId === null) return { scope: 'global' }
    if (rawBookId === undefined || rawBookId === bookId) return { scope: 'book' }
    return { dropped: 'scope_violation' }
  }
  const targetId = action.targetId as string
  const inBook = bookMemory.claims.some((claim) => claim.id === targetId)
  const inGlobal = globalMemory.claims.some((claim) => claim.id === targetId)
  if (inBook && inGlobal) return { dropped: 'ambiguous_target' }
  if (inBook) return { scope: 'book' }
  if (inGlobal) return { scope: 'global' }
  return { dropped: 'unknown_target' }
}

function snapshotOf(claims: MemoryClaim[]): Record<string, ConsolidationCandidateSnapshot> {
  const snapshot: Record<string, ConsolidationCandidateSnapshot> = {}
  for (const claim of claims) {
    snapshot[claim.id] = {
      text: claim.text,
      status: claim.status,
      kind: claim.kind,
      userEdited: claim.userEdited
    }
  }
  return snapshot
}

/**
 * 整合遍主流程：构造候选 → 一次 aux 调用 → 解析动作 → 按 scope 拆计划。
 * 不写盘；写入由调用方在 MemoryStore 队列内执行 applyConsolidationPlan。
 */
export async function runConsolidation(input: ConsolidationInput): Promise<ConsolidationRunResult> {
  const log = input.log || (() => undefined)
  const discovery = buildDiscoveryBlock(input.session)
  const hasInput =
    !!input.session.analysis?.summary?.trim() ||
    (input.session.analysis?.findings?.length || 0) > 0 ||
    commentSegments(input.session).length > 0
  if (!hasInput) {
    return { ok: true, skipped: true }
  }
  const selection = selectCandidates(input.bookMemory, input.globalMemory, input.session)
  const messages = buildMessages(input, discovery.text, selection)
  const promptChars = messages.reduce((sum, message) => sum + message.content.length, 0)
  const controller = new AbortController()
  const signal = input.signal
    ? AbortSignal.any([input.signal, controller.signal])
    : controller.signal
  let raw: string
  try {
    raw = await input.callText(messages, signal)
  } catch (error) {
    return { ok: false, code: 'model_error', error: errorText(error) }
  }
  const parsed = parseConsolidationResponse(raw)
  if (!parsed.ok) {
    return {
      ok: false,
      code: 'parse_error',
      error: parsed.error,
      rawPreview: raw.slice(0, 300)
    }
  }
  const dropped = [...parsed.dropped]
  const plansByScope = new Map<'book' | 'global', RawConsolidationAction[]>([
    ['book', []],
    ['global', []]
  ])
  for (const action of parsed.actions) {
    const scope = actionScope(action, input.bookId, input.bookMemory, input.globalMemory)
    if ('dropped' in scope) {
      dropped.push({
        actionIndex: action.index,
        op: action.op,
        targetId: action.targetId,
        reason: scope.dropped
      })
      continue
    }
    if (action.op === 'REV') {
      const rawBookId = action.claim?.bookId
      const sameScope =
        scope.scope === 'global'
          ? rawBookId === null || rawBookId === undefined
          : rawBookId === undefined || rawBookId === input.bookId
      if (!sameScope) {
        dropped.push({
          actionIndex: action.index,
          op: action.op,
          targetId: action.targetId,
          reason: 'scope_violation'
        })
        continue
      }
    }
    plansByScope.get(scope.scope)?.push(action)
  }
  for (const item of dropped) {
    log('warn', '整合动作被丢弃', { bookId: input.bookId, sessionId: input.session.id, ...item })
  }
  const fingerprint = computeConsolidationFingerprint(input.session)
  const at = nowIso()
  const plans: ConsolidationPlan[] = []
  const bookActions = plansByScope.get('book') || []
  if (bookActions.length > 0) {
    plans.push({
      scope: 'book',
      bookId: input.bookId,
      sourceBookId: input.bookId,
      actions: bookActions,
      snapshot: snapshotOf(selection.book),
      receipt: { sessionId: input.session.id, inputFingerprint: fingerprint, at }
    })
  }
  const globalActions = plansByScope.get('global') || []
  if (globalActions.length > 0) {
    plans.push({
      scope: 'global',
      bookId: null,
      sourceBookId: input.bookId,
      actions: globalActions,
      snapshot: snapshotOf(selection.global),
      receipt: { sessionId: input.session.id, inputFingerprint: fingerprint, at }
    })
  }
  if (selection.truncated || discovery.truncated) {
    log('warn', '整合候选超出预算，已截断', {
      book: selection.book.length,
      global: selection.global.length,
      discoveryChars: discovery.text.length
    })
  }
  return {
    ok: true,
    prepared: {
      sessionId: input.session.id,
      inputFingerprint: fingerprint,
      plans,
      bookCandidates: selection.book.length,
      globalCandidates: selection.global.length,
      truncated: selection.truncated || discovery.truncated,
      dropped,
      promptChars
    }
  }
}

function findLiveClaim(
  file: MemoryFile,
  snapshot: ConsolidationCandidateSnapshot,
  targetId: string
): { claim: MemoryClaim; index: number } | { reason: string } {
  const index = file.claims.findIndex((claim) => claim.id === targetId)
  if (index < 0) return { reason: 'unknown_target' }
  const claim = file.claims[index]
  if (claim.status !== 'active' && claim.status !== 'needs_review') {
    return { reason: 'invalid_status' }
  }
  if (
    claim.status !== snapshot.status ||
    claim.kind !== snapshot.kind ||
    claim.text !== snapshot.text
  ) {
    return { reason: 'stale_target' }
  }
  return { claim, index }
}

/**
 * 在 MemoryStore 队列内执行整合计划：
 * - 目标必须在模型所见快照里，且当前值未变化（拒绝迟到/陈旧动作）；
 * - 同目标冲突按 REV > CON > RES > DUP 互斥；
 * - 模型路径永不物理删除；CASCADE 只标 needs_review；
 * - 完成记录与动作同一次原子写。
 */
export function applyConsolidationPlan(
  plan: ConsolidationPlan,
  session: TranscriptSession,
  log: ConsolidationLog = () => undefined
): (file: MemoryFile) => MemoryMutationOutcome {
  return (file) => {
    const now = nowIso()
    const dropped: MemoryDroppedAction[] = []
    const claims = file.claims.map((claim) => ({ ...claim }))
    const indexById = new Map(claims.map((claim, index) => [claim.id, index]))
    let applied = 0

    // 同目标互斥：每组只保留最高优先级的一条
    const winners = new Map<string, RawConsolidationAction>()
    for (const action of plan.actions) {
      if (action.op === 'EXP') continue
      const target = action.targetId as string
      const existing = winners.get(target)
      if (!existing || OP_PRIORITY[action.op] > OP_PRIORITY[existing.op]) {
        winners.set(target, action)
      }
    }

    const cascadeRoots = new Set<string>()

    const drop = (action: RawConsolidationAction, reason: string) => {
      dropped.push({
        actionIndex: action.index,
        op: action.op,
        targetId: action.targetId,
        reason
      })
      log('warn', '整合动作被丢弃', {
        bookId: plan.bookId,
        actionIndex: action.index,
        op: action.op,
        targetId: action.targetId,
        reason
      })
    }

    for (const action of plan.actions) {
      if (action.op !== 'EXP' && winners.get(action.targetId as string) !== action) {
        drop(action, 'conflict_dropped')
        continue
      }
      if (action.op === 'EXP') {
        const built = buildNewClaim(action.claim as Record<string, unknown>, {
          scope: plan.scope,
          bookId: plan.sourceBookId,
          session,
          now
        })
        for (const reason of built.quoteDropped) {
          log('warn', '记忆证据引文已降级', { sessionId: session.id, actionIndex: action.index, reason })
        }
        if (!built.claim) {
          drop(action, built.dropped || 'invalid_claim')
          continue
        }
        const newClaim = built.claim
        if (plan.scope === 'book' && newClaim.bookId !== plan.bookId) {
          drop(action, 'scope_violation')
          continue
        }
        if (plan.scope === 'global') {
          newClaim.bookId = null
          delete newClaim.chapterKey
        }
        newClaim.premises = sanitizePremises(
          action.claim?.premises,
          file,
          []
        )
        const duplicate = claims.find(
          (claim) =>
            (claim.status === 'active' || claim.status === 'needs_review') &&
            claim.kind === newClaim.kind &&
            normalizeQuote(claim.text) === normalizeQuote(newClaim.text)
        )
        if (duplicate) {
          duplicate.updatedAt = now
          applied += 1
          continue
        }
        claims.push(newClaim)
        indexById.set(newClaim.id, claims.length - 1)
        applied += 1
        continue
      }

      const targetId = action.targetId as string
      const snapshot = plan.snapshot[targetId]
      if (!snapshot) {
        drop(action, 'not_visible')
        continue
      }
      const live = findLiveClaim(file, snapshot, targetId)
      if ('reason' in live) {
        drop(action, live.reason)
        continue
      }
      const liveIndex = indexById.get(targetId)
      if (liveIndex === undefined) {
        drop(action, 'unknown_target')
        continue
      }
      const target = claims[liveIndex]

      if (action.op === 'REV') {
        if (!supportEvidence(action.claim?.evidence, session, plan.sourceBookId)) {
          drop(action, 'missing_support')
          continue
        }
        const built = buildNewClaim(action.claim as Record<string, unknown>, {
          scope: plan.scope,
          bookId: plan.sourceBookId,
          session,
          now
        })
        for (const reason of built.quoteDropped) {
          log('warn', '记忆证据引文已降级', { sessionId: session.id, actionIndex: action.index, reason })
        }
        if (!built.claim) {
          drop(action, built.dropped || 'invalid_claim')
          continue
        }
        const newClaim = built.claim
        if (plan.scope === 'book' && newClaim.bookId !== plan.bookId) {
          drop(action, 'scope_violation')
          continue
        }
        if (plan.scope === 'global') {
          newClaim.bookId = null
          delete newClaim.chapterKey
        }
        newClaim.predecessor = targetId
        newClaim.premises = sanitizePremises(action.claim?.premises, file, [targetId])
        target.status = 'superseded'
        target.updatedAt = now
        cascadeRoots.add(targetId)
        claims.push(newClaim)
        indexById.set(newClaim.id, claims.length - 1)
        applied += 1
        continue
      }

      if (action.op === 'CON') {
        const support = supportEvidence(action.evidence, session, plan.sourceBookId)
        if (!support) {
          drop(action, 'missing_support')
          continue
        }
        target.status = 'retracted'
        target.updatedAt = now
        cascadeRoots.add(targetId)
        applied += 1
        continue
      }

      if (action.op === 'RES') {
        if (target.kind !== 'confusion' && target.kind !== 'question') {
          drop(action, 'invalid_kind')
          continue
        }
        const support = supportEvidence(action.evidence, session, plan.sourceBookId)
        if (!support) {
          drop(action, 'missing_support')
          continue
        }
        target.status = 'resolved'
        target.updatedAt = now
        target.evidence = dedupeEvidence([...target.evidence, support])
        target.confidence = computeConfidence(target.evidence)
        applied += 1
        continue
      }

      // DUP：只刷新时间
      target.updatedAt = now
      applied += 1
    }

    // CASCADE：仅直接前提、仅 active、只改状态
    if (cascadeRoots.size > 0) {
      for (const claim of claims) {
        if (claim.status !== 'active') continue
        if (claim.premises.some((id) => cascadeRoots.has(id))) {
          claim.status = 'needs_review'
          claim.updatedAt = now
        }
      }
    }

    if (applied === 0 && dropped.length > 0) {
      return { file, applied, dropped, skipWrite: true }
    }
    const receipts: MemoryConsolidationReceipt[] = [...(file.consolidationReceipts || [])]
    const existing = receipts.findIndex(
      (item) =>
        item.sessionId === plan.receipt.sessionId &&
        item.inputFingerprint === plan.receipt.inputFingerprint
    )
    const receipt: MemoryConsolidationReceipt = {
      sessionId: plan.receipt.sessionId,
      inputFingerprint: plan.receipt.inputFingerprint,
      result: applied > 0 ? 'applied' : 'no_actions',
      at: plan.receipt.at
    }
    if (existing >= 0) receipts[existing] = receipt
    else receipts.push(receipt)

    return {
      file: { ...file, claims, consolidationReceipts: receipts },
      applied,
      dropped
    }
  }
}

/** 幂等判定：同 sessionId + inputFingerprint 且该侧有完成记录 */
export function isConsolidationComplete(
  file: MemoryFile,
  sessionId: string,
  inputFingerprint: string
): boolean {
  return (file.consolidationReceipts || []).some(
    (item) => item.sessionId === sessionId && item.inputFingerprint === inputFingerprint
  )
}

/** 最近一次成功完成的输入指纹（retry 只补未完成侧时用） */
export function latestConsolidationFingerprint(file: MemoryFile): string | undefined {
  const receipts = [...(file.consolidationReceipts || [])].sort((left, right) =>
    right.at.localeCompare(left.at)
  )
  return receipts[0]?.inputFingerprint
}
