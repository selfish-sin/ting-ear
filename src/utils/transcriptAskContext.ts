import type {
  AiAskContextSummary,
  AiChatMemoryClaimRef,
  AiChatMemoryContext,
  AiChatTranscriptContext,
  AiChatTranscriptSegment,
  MemoryClaim,
  TranscriptSession
} from '../global'
import { isUserEdited, resolveSegmentText } from './transcriptText'

/** 口述材料预算：与实测上下文预算同量级，超了必须回传省略数 */
export const TRANSCRIPT_ASK_MAX_CHARS = 12_000
/** 记忆材料预算 */
export const MEMORY_ASK_MAX_CHARS = 4_000
const MAX_MEMORY_EVIDENCE = 3
const MAX_EVIDENCE_QUOTE = 200

/**
 * 组装「问这次口述」的材料：
 * - 评论/提问优先，其次朗读段；都用尾部优先（最近的更重要）；
 * - 段顺序最后仍按会话顺序输出，便于模型对上时间线；
 * - 超出预算时如实回传 omitted（界面必须能显示"省略了 K 段"）。
 */
export function buildTranscriptAskContext(
  session: TranscriptSession,
  options: { maxChars?: number; segmentIds?: string[] } = {}
): AiChatTranscriptContext | null {
  const budget = Math.max(1, options.maxChars ?? TRANSCRIPT_ASK_MAX_CHARS)
  const only = options.segmentIds ? new Set(options.segmentIds) : null
  const candidates = session.segments
    .filter((segment) => (only ? only.has(segment.id) : true))
    .map((segment) => ({
      id: segment.id,
      startTime: segment.timeRange[0],
      endTime: segment.timeRange[1],
      intent: segment.intent,
      text: resolveSegmentText(segment).trim(),
      edited: isUserEdited(segment)
    }))
    .filter((segment) => !!segment.text)

  if (candidates.length === 0) return null

  const picked = new Set<string>()
  let used = 0
  const pick = (segment: AiChatTranscriptSegment): void => {
    if (picked.has(segment.id)) return
    const cost = segment.text.length + 1
    if (used + cost > budget) return
    used += cost
    picked.add(segment.id)
  }
  const isVoice = (segment: AiChatTranscriptSegment): boolean =>
    segment.intent === 'comment' || segment.intent === 'question'
  for (const segment of [...candidates].reverse()) if (isVoice(segment)) pick(segment)
  for (const segment of [...candidates].reverse()) if (!isVoice(segment)) pick(segment)

  const kept = candidates.filter((segment) => picked.has(segment.id))
  if (kept.length === 0) return null
  const omittedSegments = candidates.length - kept.length
  const omittedChars = candidates
    .filter((segment) => !picked.has(segment.id))
    .reduce((sum, segment) => sum + segment.text.length, 0)

  return {
    sessionId: session.id,
    sessionStartTime: session.startTime,
    segments: kept,
    ...(omittedSegments > 0 ? { omitted: { segments: omittedSegments, chars: omittedChars } } : {})
  }
}

/**
 * 提问范围摘要（落进对话历史）：只留 id 索引与计数，不重复存正文。
 * [T1] → segmentId、[K1] → claimId 的回跳就靠这份映射。
 */
export function summarizeAskContext(input: {
  bookId?: string
  transcriptContext?: AiChatTranscriptContext | null
  memoryContext?: AiChatMemoryContext | null
}): AiAskContextSummary | null {
  const { transcriptContext, memoryContext } = input
  if (!transcriptContext && !memoryContext) return null
  const summary: AiAskContextSummary = { generatedAt: new Date().toISOString() }
  if (input.bookId) summary.bookId = input.bookId
  if (transcriptContext) {
    summary.sessionId = transcriptContext.sessionId
    summary.sessionStartTime = transcriptContext.sessionStartTime
    summary.transcriptRefs = transcriptContext.segments.map((segment, index) => ({
      index: index + 1,
      segmentId: segment.id,
      startTime: segment.startTime,
      ...(segment.intent ? { intent: segment.intent } : {}),
      ...(segment.edited ? { edited: true } : {})
    }))
    if (transcriptContext.omitted) summary.omittedSegments = transcriptContext.omitted.segments
  }
  if (memoryContext) {
    summary.memoryScope = memoryContext.scope
    summary.memoryRefs = memoryContext.claims.map((claim, index) => ({
      index: index + 1,
      claimId: claim.id
    }))
    if (memoryContext.omitted) summary.omittedMemory = memoryContext.omitted
  }
  return summary
}

/**
 * 组装记忆材料：
 * - 只取 active/needs_review（superseded/retracted 只在"我的观点如何演变"时才需要，另行扩展）；
 * - scope=global 只说明这是「不分书的全局记忆」，不是所有书记忆的聚合；
 * - 超预算如实回传 omitted。
 */
export function buildMemoryAskContext(
  claims: MemoryClaim[],
  scope: 'book' | 'global',
  options: { maxChars?: number; claimIds?: string[] } = {}
): AiChatMemoryContext | null {
  const budget = Math.max(1, options.maxChars ?? MEMORY_ASK_MAX_CHARS)
  const only = options.claimIds ? new Set(options.claimIds) : null
  const candidates = claims
    .filter((claim) => claim.status === 'active' || claim.status === 'needs_review')
    .filter((claim) => (only ? only.has(claim.id) : true))
    .filter((claim) => claim.text.trim())
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))

  const picked: AiChatMemoryClaimRef[] = []
  let used = 0
  for (const claim of candidates) {
    const line = claim.text.trim()
    if (used + line.length + 1 > budget) continue
    used += line.length + 1
    picked.push({
      id: claim.id,
      bookId: claim.bookId,
      kind: claim.kind,
      status: claim.status,
      text: line,
      ...(claim.chapterKey ? { chapterKey: claim.chapterKey } : {}),
      ...(claim.evidence?.length
        ? {
            evidence: claim.evidence.slice(0, MAX_MEMORY_EVIDENCE).map((item) => ({
              sessionId: item.sessionId,
              segmentIds: item.segmentIds.slice(0, 3),
              ...(item.quote ? { quote: item.quote.slice(0, MAX_EVIDENCE_QUOTE) } : {})
            }))
          }
        : {})
    })
  }
  if (picked.length === 0) return null
  const omitted = candidates.length - picked.length
  return { scope, claims: picked, ...(omitted > 0 ? { omitted } : {}) }
}
