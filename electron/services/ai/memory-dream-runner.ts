import { randomUUID } from 'node:crypto'
import type { DreamRunRecord, DreamTrigger, TranscriptSession } from '../../../src/global'
import { buildDiscoveryBlock, type RawConsolidationAction } from './consolidation'
import type { MemoryDreamQueue } from './memory-dream-queue'
import type { MemoryDreamStore } from './memory-dream-store'

type DreamLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void
type ChatMessage = { role: 'system' | 'user'; content: string }

export interface DreamRunnerDeps {
  queue: MemoryDreamQueue
  dreamStore: MemoryDreamStore
  transcript: {
    getSession: (bookId: string, sessionId: string) => TranscriptSession | null
  }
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

/** 单会话最多重试次数；达到后保留 failed 但不再自动消耗模型 */
const MAX_ATTEMPTS = 3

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
      if (pending.length === 0) return finish('done')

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
      const targets = pending
        .filter((item) => {
          if (item.attempts >= MAX_ATTEMPTS) {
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

      return finish('done')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.log('error', '做梦执行失败', message)
      return finish('failed', message)
    }
  }
}
