import { randomUUID } from 'node:crypto'
import type { MemoryClaim, MemoryClaimKind, MemoryEvidence } from '../../../src/global'
import type { MemoryStore } from './memory-store'

type MemoryStoreLike = MemoryStore

export interface CrossBookSource {
  claimId: string
  bookId: string
  kind: MemoryClaimKind
  text: string
  evidence: MemoryEvidence[]
}

export interface CrossBookBookInput {
  bookId: string
  title: string
  chapterTitles: string[]
  /** 拿不到章名时的轻量替代（只读书架索引） */
  chapterCount?: number
  summaries: string[]
  claims: CrossBookSource[]
}

export interface CrossBookDraft {
  text: string
  kind: MemoryClaimKind
  sources: CrossBookSource[]
  bookIds: string[]
}

const KINDS: MemoryClaimKind[] = ['understanding', 'confusion', 'stance', 'question']
const MAX_INSIGHTS = 5
/** global 里最多保留的跨书活跃洞见；超出时回收最旧的 */
const MAX_GLOBAL_CROSS_BOOK = 60
/** 近义判定：避免模型换个说法就无限累积 */
const SUPERSEDE_SIMILARITY = 0.82

function normalize(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase()
}

function bigrams(text: string): Set<string> {
  const value = normalize(text)
  const set = new Set<string>()
  for (let index = 0; index < value.length - 1; index += 1) {
    set.add(value.slice(index, index + 2))
  }
  return set
}

function similarity(left: string, right: string): number {
  const a = bigrams(left)
  const b = bigrams(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const gram of a) if (b.has(gram)) shared += 1
  return (shared * 2) / (a.size + b.size)
}

function clip(text: string, max: number): string {
  const value = text.trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 跨书阶段输入：每本书只给总览，不塞逐段正文 */
export function buildCrossBookMaterials(books: CrossBookBookInput[]): string {
  return books
    .map((book) => {
      const chapters =
        book.chapterTitles.slice(0, 12).join('、') ||
        (book.chapterCount ? `共 ${book.chapterCount} 章` : '无章节')
      const summaries = book.summaries.slice(0, 5).map((item) => `- ${clip(item, 240)}`).join('\n')
      const claims = book.claims
        .slice(0, 16)
        .map((claim) => `[${claim.claimId}] (${claim.kind}) ${clip(claim.text, 120)}`)
        .join('\n')
      return [
        `【${book.title}】`,
        `章节：${chapters}`,
        summaries ? `会话综述：\n${summaries}` : '',
        claims ? `书的记忆：\n${claims}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}

/**
 * 解析跨书洞见：必须引用 ≥2 本书的真实 claim；只保留可在面板中回溯到证据的条目。
 */
export function parseCrossBookInsights(
  raw: string,
  sourcesById: Map<string, CrossBookSource>
): CrossBookDraft[] {
  let parsed: unknown
  try {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) return []
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return []
  }
  const record = parsed as { insights?: unknown }
  if (!Array.isArray(record.insights)) return []
  const seen = new Set<string>()
  const drafts: CrossBookDraft[] = []
  for (const item of record.insights) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (text.length < 6 || text.length > 240) continue
    const key = normalize(text)
    if (seen.has(key)) continue
    const ids = Array.isArray(entry.sourceClaimIds)
      ? entry.sourceClaimIds.filter((id): id is string => typeof id === 'string')
      : []
    const sources: CrossBookSource[] = []
    for (const id of ids) {
      const source = sourcesById.get(id)
      if (source) sources.push(source)
    }
    const bookIds = Array.from(new Set(sources.map((source) => source.bookId)))
    if (bookIds.length < 2) continue
    seen.add(key)
    drafts.push({
      text,
      kind: KINDS.includes(entry.kind as MemoryClaimKind)
        ? (entry.kind as MemoryClaimKind)
        : 'understanding',
      sources: sources.slice(0, 4),
      bookIds
    })
    if (drafts.length >= MAX_INSIGHTS) break
  }
  return drafts
}

/** 把跨书洞见落到 global.json：证据复制自来源 claim，保证引用仍可回到原段 */
export async function applyCrossBookInsights(
  memoryStore: MemoryStoreLike,
  drafts: CrossBookDraft[]
): Promise<{ applied: number; duplicates: number; superseded: number; error?: string }> {
  if (drafts.length === 0) return { applied: 0, duplicates: 0, superseded: 0 }
  let applied = 0
  let duplicates = 0
  let superseded = 0
  const result = await memoryStore.mutate(null, (file) => {
    const existing = new Set(file.claims.map((claim) => normalize(claim.text)))
    const now = new Date().toISOString()
    const additions: MemoryClaim[] = []
    const supersededIds = new Set<string>()
    for (const draft of drafts) {
      const key = normalize(draft.text)
      if (existing.has(key)) {
        duplicates += 1
        continue
      }
      // 近义回收：同义改写不再无限堆积；人工背书的条目只跳过，不覆盖
      const similar = file.claims.find(
        (claim) =>
          claim.bookId === null &&
          claim.status === 'active' &&
          similarity(claim.text, draft.text) >= SUPERSEDE_SIMILARITY
      )
      if (similar?.userEdited) {
        duplicates += 1
        continue
      }
      if (similar) supersededIds.add(similar.id)

      const evidence: MemoryEvidence[] = []
      const seenEvidence = new Set<string>()
      for (const source of draft.sources) {
        for (const item of source.evidence) {
          const evidenceKey = `${item.bookId}/${item.sessionId}/${item.segmentIds.join(',')}/${item.quote || ''}`
          if (seenEvidence.has(evidenceKey)) continue
          seenEvidence.add(evidenceKey)
          evidence.push({ ...item, note: item.note || `跨书来源：${draft.bookIds.length} 本书的记忆` })
          if (evidence.length >= 4) break
        }
        if (evidence.length >= 4) break
      }
      if (evidence.length === 0) continue
      existing.add(key)
      additions.push({
        id: `g-${randomUUID()}`,
        bookId: null,
        kind: draft.kind,
        text: draft.text,
        status: 'active',
        origin: 'model_inferred',
        confidence: Math.min(0.8, 0.45 + draft.bookIds.length * 0.1),
        evidence,
        premises: [],
        createdAt: now,
        updatedAt: now,
        userEdited: false
      })
      applied += 1
    }
    if (additions.length === 0) return { file, applied: 0, skipWrite: true }

    let claims = [...file.claims, ...additions]
    // 全局上限：只回收模型生成、未人工背书的活跃条目，保留最早的用户编辑
    const active = claims
      .filter((claim) => claim.bookId === null && claim.status === 'active' && !claim.userEdited)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
    let activeCount = active.length
    for (const claim of active) {
      if (activeCount <= MAX_GLOBAL_CROSS_BOOK) break
      if (supersededIds.has(claim.id)) continue
      supersededIds.add(claim.id)
      activeCount -= 1
    }
    if (supersededIds.size > 0) {
      claims = claims.map((claim) =>
        supersededIds.has(claim.id) ? { ...claim, status: 'superseded', updatedAt: now } : claim
      )
    }
    superseded = supersededIds.size
    return {
      file: { ...file, claims, updatedAt: now },
      applied: additions.length
    }
  })
  return result.ok
    ? { applied, duplicates, superseded }
    : { applied: 0, duplicates, superseded: 0, error: result.error }
}
