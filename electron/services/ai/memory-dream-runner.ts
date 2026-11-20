import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  DreamRunRecord,
  DreamTrigger,
  MemoryClaimKind,
  TranscriptSession,
  TranscriptSessionSummary
} from '../../../src/global'
import { buildDiscoveryBlock, type RawConsolidationAction } from './consolidation'
import { DREAM_MAX_ATTEMPTS } from './memory-dream-contract'
import type { MemoryStore } from './memory-store'
import {
  applyCrossBookInsights,
  buildCrossBookMaterials,
  parseCrossBookInsights,
  type CrossBookSource
} from './memory-dream-cross-book'
import type { MemoryDreamQueue } from './memory-dream-queue'
import type { MemoryDreamStore } from './memory-dream-store'

type DreamLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void
type ChatMessage = { role: 'system' | 'user'; content: string }

export interface DreamRunnerDeps {
  queue: MemoryDreamQueue
  dreamStore: MemoryDreamStore
  memoryStore: MemoryStore
  transcript: {
    getSession: (bookId: string, sessionId: string) => TranscriptSession | null
    listSessions: (bookId: string) => TranscriptSessionSummary[]
  }
  /** 跨书只需要书名/章名，不加载整本正文 */
  loadBookMeta: (
    bookId: string
  ) => Promise<{ title: string; chapterTitles: string[]; chapterCount?: number } | null>
  consolidateSession: (
    bookId: string,
    session: TranscriptSession,
    options: {
      force?: boolean
      signal: AbortSignal
      filterActions?: (action: RawConsolidationAction) => boolean
    }
  ) => Promise<{ status: string; applied: number; dropped: number; gated?: number; error?: string }>
  callText: (messages: ChatMessage[], signal: AbortSignal) => Promise<string>
  getLimits: () => { minChars: number; minSegments: number; maxSessionsPerRun: number }
  /** 关闭后只做书记忆，不生成跨书洞见 */
  isCrossBookEnabled?: () => boolean
  log: DreamLog
  now?: () => Date
}

/** 提升门槛：user_stated 直通；model_inferred 至少两条原始证据 */
export function passesPromotionGate(action: RawConsolidationAction): boolean {
  if (action.op !== 'EXP' && action.op !== 'REV') return true
  const claim = action.claim as Record<string, unknown> | undefined
  const origin = claim?.origin
  if (origin !== 'model_inferred') return true
  return Array.isArray(claim?.evidence) && claim.evidence.length >= 2
}

function parseThemes(raw: string): { themes: string[]; contradictions: string[]; recurring: string[] } {
  try {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) return { themes: [], contradictions: [], recurring: [] }
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
    const pick = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 5)
        : []
    return {
      themes: pick(parsed.themes),
      contradictions: pick(parsed.contradictions),
      recurring: pick(parsed.recurring)
    }
  } catch {
    return { themes: [], contradictions: [], recurring: [] }
  }
}

function emptyRecord(trigger: DreamTrigger, now: Date): DreamRunRecord {
  return {
    runId: randomUUID(),
    trigger,
    phase: 'light',
    startedAt: now.toISOString(),
    scanned: 0,
    staged: 0,
    consolidated: 0,
    applied: 0,
    dropped: 0,
    skipped: 0,
    failed: 0,
    modelCalls: 0,
    promptChars: 0
  }
}

/**
 * 三阶段做梦：Light 暂存（0 模型）→ REM 主题反思（1 次）→ Deep 逐会话落地（≤N 次）。
 * 队列阈值由调度器判定；这里只负责对 pending 项执行。
 */
export class MemoryDreamRunner {
  constructor(private readonly deps: DreamRunnerDeps) {}

  async run(trigger: DreamTrigger, signal: AbortSignal): Promise<DreamRunRecord> {
    const now = this.deps.now ? this.deps.now() : new Date()
    const record = emptyRecord(trigger, now)
    const finish = async (phase: DreamRunRecord['phase'], error?: string): Promise<DreamRunRecord> => {
      record.phase = phase
      record.finishedAt = new Date().toISOString()
      if (error) record.error = error
      const saved = await this.deps.dreamStore.appendRun(record)
      if (!saved.ok) this.deps.log('error', '写入梦境运行记录失败', saved.error)
      return record
    }

    try {
      const loaded = await this.deps.queue.load()
      if (!loaded.ok) return finish('failed', loaded.error)
      const pending = loaded.file.items
        .filter((item) => item.status === 'pending' || item.status === 'failed')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      record.scanned = pending.length
      if (pending.length === 0) {
        // 手动整理允许空队列：用户想“现在把几本书整合一下”时也能产出跨书洞见
        if (trigger === 'manual') await this.runCrossBook([], signal, record)
        return finish('done')
      }

      // Light：确定性去重暂存，不写记忆
      const seen = new Set<string>()
      const staged = pending.filter((item) => {
        const key = item.inputFingerprint
        if (seen.has(key)) {
          record.skipped += 1
          return false
        }
        seen.add(key)
        return true
      })
      record.staged = staged.length
      const itemKey = (item: (typeof pending)[number]): string =>
        `${item.bookId}/${item.sessionId}/${item.inputFingerprint}`
      const stagedKeys = new Set(staged.map(itemKey))
      // 重复项不进入 Deep，直接标完成，避免永远留在队列里反复触发
      for (const item of pending) {
        if (stagedKeys.has(itemKey(item))) continue
        await this.deps.queue.updateStatus(item.bookId, item.sessionId, item.inputFingerprint, {
          status: 'done',
          lastError: '重复内容，已随同批整理'
        })
      }
      if (signal.aborted) return finish('cancelled')

      // REM：主题反思，仅写运行记录
      record.phase = 'rem'
      const material = staged
        .slice(0, 8)
        .map((item) => {
          const session = this.deps.transcript.getSession(item.bookId, item.sessionId)
          return session ? `【${item.bookId}/${item.sessionId}】\n${buildDiscoveryBlock(session).text}` : ''
        })
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 8000)
      if (material) {
        try {
          record.modelCalls += 1
          record.promptChars += material.length
          const raw = await this.deps.callText(
            [
              {
                role: 'system',
                content:
                  '你是阅读记忆整理助手。只输出 JSON，不要解释。格式：{"themes":[],"contradictions":[],"recurring":[]}，每项最多 5 条，必须是材料中真实出现的主题。'
              },
              { role: 'user', content: `请提炼以下会话材料：\n\n${material}` }
            ],
            signal
          )
          const parsed = parseThemes(raw)
          record.themes = [...parsed.themes, ...parsed.contradictions, ...parsed.recurring].slice(0, 15)
        } catch (error) {
          if (signal.aborted) return finish('cancelled')
          this.deps.log('warn', 'REM 主题反思失败，继续执行 Deep', String(error))
        }
      }
      if (signal.aborted) return finish('cancelled')

      // Deep：逐会话复用现有整合，带预算与提升门槛
      record.phase = 'deep'
      const limits = this.deps.getLimits()
      const targets = staged
        .filter((item) => {
          if (item.attempts >= DREAM_MAX_ATTEMPTS) {
            record.skipped += 1
            return false
          }
          return true
        })
        .slice(0, Math.max(1, limits.maxSessionsPerRun))
      for (const item of targets) {
        if (signal.aborted) return finish('cancelled')
        const session = this.deps.transcript.getSession(item.bookId, item.sessionId)
        if (!session) {
          record.failed += 1
          await this.deps.queue.updateStatus(item.bookId, item.sessionId, item.inputFingerprint, {
            status: 'failed',
            attempts: item.attempts + 1,
            lastError: '会话不存在或已被删除'
          })
          continue
        }
        await this.deps.queue.updateStatus(item.bookId, item.sessionId, item.inputFingerprint, {
          status: 'running',
          attempts: item.attempts + 1
        })
        try {
          const result = await this.deps.consolidateSession(item.bookId, session, {
            signal,
            filterActions: passesPromotionGate
          })
          record.consolidated += 1
          record.applied += result.applied
          record.dropped = (record.dropped || 0) + result.dropped
          record.skipped += result.gated || 0
          const done = result.status === 'done' || result.status === 'skipped'
          await this.deps.queue.updateStatus(item.bookId, item.sessionId, item.inputFingerprint, {
            status: done ? 'done' : 'failed',
            lastError: done ? undefined : result.error || `整合状态：${result.status}`
          })
          if (!done) {
            record.failed += 1
            this.deps.log(
              'warn',
              '会话整理未完成，等待下次重试',
              `${item.bookId}/${item.sessionId}: ${result.error || result.status}`
            )
          }
        } catch (error) {
          record.failed += 1
          await this.deps.queue.updateStatus(item.bookId, item.sessionId, item.inputFingerprint, {
            status: 'failed',
            lastError: error instanceof Error ? error.message : String(error)
          })
        }
      }

      await this.runCrossBook(
        staged.map((item) => item.bookId),
        signal,
        record
      )
      if (signal.aborted) return finish('cancelled')

      return finish('done')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.log('error', '做梦执行失败', message)
      return finish('failed', message)
    }
  }

  /**
   * 已有书的记忆文件（按最近写入排序）：跨书不只参看本轮新整合的书，
   * 否则用户一次只读一本时永远凑不齐两本。
   */
  private listMemoryBookIds(): string[] {
    const dir = this.deps.memoryStore.memoryDir()
    if (!existsSync(dir)) return []
    const reserved = new Set(['global.json', 'pending.json', 'dreams.json'])
    const entries: Array<{ id: string; mtime: number }> = []
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json') || reserved.has(name)) continue
      const id = name.slice(0, -5)
      if (!id || id.includes('.corrupt-') || id.includes('.recovery-')) continue
      try {
        entries.push({ id, mtime: statSync(join(dir, name)).mtimeMs })
      } catch {
        // 文件刚被删除/重命名：跳过即可
      }
    }
    return entries.sort((left, right) => right.mtime - left.mtime).map((entry) => entry.id)
  }

  /**
   * 跨书阶段：只用「书名/章节 + 会话综述 + 书的记忆」做总览，不塞逐段正文。
   * 本轮新整合的书优先，其余从已有书的记忆里补足；≥2 本都有记忆时才调用 1 次模型。
   * 产物写入 global.json，可被引用与浏览。
   */
  private async runCrossBook(
    seedBookIds: string[],
    signal: AbortSignal,
    record: DreamRunRecord
  ): Promise<void> {
    record.crossBook = 0
    if (this.deps.isCrossBookEnabled && !this.deps.isCrossBookEnabled()) return
    if (signal.aborted) return
    const seeds = Array.from(new Set(seedBookIds))
    const seedSet = new Set(seeds)
    const candidates = [
      ...seeds,
      ...this.listMemoryBookIds().filter((bookId) => !seedSet.has(bookId))
    ].slice(0, 20)
    if (candidates.length < 2) return
    const sourcesById = new Map<string, CrossBookSource>()
    const selected: Array<{ bookId: string; claims: CrossBookSource[] }> = []
    // 先只读轻量记忆文件：没有可引用 claim 的书不占名额，也不加载全文
    for (const bookId of candidates) {
      const memory = await this.deps.memoryStore.load(bookId)
      const sources: CrossBookSource[] = (memory.ok ? memory.file.claims : [])
        .filter((claim) => claim.evidence.length > 0)
        .slice(0, 16)
        .map((claim) => ({
          claimId: claim.id,
          bookId,
          kind: claim.kind as MemoryClaimKind,
          text: claim.text,
          evidence: claim.evidence
        }))
      if (sources.length === 0) continue
      selected.push({ bookId, claims: sources })
      if (selected.length >= 6) break
    }
    // 至少两本书都有可引用记忆，才可能产出合规洞见；否则省掉这次模型调用
    if (selected.length < 2) return
    const books = []
    for (const { bookId, claims } of selected) {
      for (const source of claims) sourcesById.set(source.claimId, source)
      const meta = await this.deps.loadBookMeta(bookId).catch(() => null)
      const summaries = this.deps.transcript
        .listSessions(bookId)
        .filter((session) => typeof session.summary === 'string' && session.summary.trim())
        .sort((left, right) => right.startTime - left.startTime)
        .slice(0, 5)
        .map((session) => session.summary!.trim())
      books.push({
        bookId,
        title: meta?.title || bookId,
        chapterTitles: meta?.chapterTitles || [],
        chapterCount: meta?.chapterCount,
        summaries,
        claims
      })
    }
    try {
      const material = buildCrossBookMaterials(books)
      record.modelCalls += 1
      record.promptChars += material.length
      const raw = await this.deps.callText(
        [
          {
            role: 'system',
            content:
              '你是跨书阅读整合助手。只输出 JSON，不要解释。格式：{"insights":[{"text":"","kind":"understanding|confusion|stance|question","sourceClaimIds":[""]}]}，最多 5 条。必须引用至少两本书中真实存在的 claim id，不得编造；不要复述单本书，只写跨书的共同主题、相互张力或可迁移洞见。'
          },
          { role: 'user', content: `以下是各书的总览与记忆，请找跨书洞见：\n\n${material}` }
        ],
        signal
      )
      const drafts = parseCrossBookInsights(raw, sourcesById)
      const applied = await applyCrossBookInsights(this.deps.memoryStore, drafts)
      record.crossBook = applied.applied
      if (applied.error) this.deps.log('warn', '跨书洞见写入失败', applied.error)
      this.deps.log(
        'info',
        '跨书整合完成',
        `books=${books.length} drafts=${drafts.length} applied=${applied.applied} duplicates=${applied.duplicates} superseded=${applied.superseded}`
      )
    } catch (error) {
      if (signal.aborted) return
      this.deps.log('warn', '跨书整合失败，不影响本轮会话记忆', String(error))
    }
  }
}
