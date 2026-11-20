import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type {
  DreamQueueItem,
  DreamRunRecord,
  DreamStatus,
  TranscriptSession
} from '../../../src/global'
import { atomicWriteFile } from '../../utils/atomicWrite'
import { computeConsolidationFingerprint } from './consolidation'

export interface DreamQueueFile {
  schemaVersion: 1
  revision: number
  updatedAt: string
  lastRun?: DreamRunRecord
  items: DreamQueueItem[]
}

export type QueueLoadResult =
  | { ok: true; file: DreamQueueFile; warning?: string }
  | { ok: false; error: string; code: 'storage_error' | 'future_version' }

export interface EnqueueInput {
  bookId: string
  sessionId: string
  inputFingerprint: string
  chars: number
  segments: number
  chapterKeys: string[]
}

type QueueLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

const SCHEMA_VERSION = 1
const DONE_KEEP = 200

function emptyFile(): DreamQueueFile {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    updatedAt: new Date().toISOString(),
    items: []
  }
}

function keyOf(item: Pick<DreamQueueItem, 'bookId' | 'sessionId' | 'inputFingerprint'>): string {
  return `${item.bookId}/${item.sessionId}/${item.inputFingerprint}`
}

/** 从已落盘会话提取整合指标：评论/提问段的有效字数与章节键 */
export function buildDreamQueueInput(bookId: string, session: TranscriptSession): EnqueueInput {
  const targets = (session.segments || []).filter(
    (segment) => segment.intent === 'comment' || segment.intent === 'question'
  )
  let chars = 0
  let segments = 0
  const chapterKeys = new Set<string>()
  for (const segment of targets) {
    const text = (segment.editedText || segment.correctedText || segment.rawText || '').trim()
    if (!text) continue
    chars += text.length
    segments += 1
    const chapterKey = segment.chapterRef || segment.chapterTitle
    if (chapterKey) chapterKeys.add(chapterKey)
  }
  return {
    bookId,
    sessionId: session.id,
    inputFingerprint: computeConsolidationFingerprint(session),
    chars,
    segments,
    chapterKeys: Array.from(chapterKeys)
  }
}

/**
 * 待整理记忆队列：单文件、原子写、串行 mutation。
 * - 幂等键 bookId + sessionId + inputFingerprint；
 * - 损坏文件隔离为 .corrupt 后重建空队列（不静默丢弃：warning 返回并记日志）；
 * - 未来 schema 只读，不覆盖。
 */
export class MemoryDreamQueue {
  private chain: Promise<unknown> = Promise.resolve()
  /** 最近一次损坏隔离提示，持久到下一次成功写入 */
  private warning: string | null = null

  constructor(
    private readonly getDataDir: () => string,
    private readonly log: QueueLog = () => undefined
  ) {}

  getFilePath(): string {
    return join(this.getDataDir(), 'memory', 'pending.json')
  }

  async load(): Promise<QueueLoadResult> {
    return this.read()
  }

  async enqueue(input: EnqueueInput): Promise<{ ok: boolean; added: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, added: false, error: loaded.error }
      const now = new Date().toISOString()
      const index = loaded.file.items.findIndex((item) => keyOf(item) === keyOf(input))
      const items = [...loaded.file.items]
      if (index >= 0) {
        const existing = items[index]
        if (existing.status === 'done') {
          return { ok: true, added: false }
        }
        items[index] = {
          ...existing,
          chars: Math.max(existing.chars, Math.max(0, Math.floor(input.chars))),
          segments: Math.max(existing.segments, Math.max(0, Math.floor(input.segments))),
          chapterKeys: Array.from(new Set([...existing.chapterKeys, ...input.chapterKeys])),
          status: 'pending',
          lastError: undefined
        }
      } else {
        items.push({
          bookId: input.bookId,
          sessionId: input.sessionId,
          inputFingerprint: input.inputFingerprint,
          chars: Math.max(0, Math.floor(input.chars)),
          segments: Math.max(0, Math.floor(input.segments)),
          chapterKeys: Array.from(new Set(input.chapterKeys)),
          createdAt: now,
          attempts: 0,
          status: 'pending'
        })
      }
      const write = this.write({
        ...loaded.file,
        items,
        updatedAt: now
      })
      if (write.ok) this.warning = null
      return write.ok ? { ok: true, added: index < 0 } : { ok: false, added: false, error: write.error }
    })
  }

  async updateStatus(
    bookId: string,
    sessionId: string,
    inputFingerprint: string,
    patch: Partial<Pick<DreamQueueItem, 'status' | 'attempts' | 'lastError'>>
  ): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, error: loaded.error }
      const targetKey = keyOf({ bookId, sessionId, inputFingerprint })
      let changed = false
      const items = loaded.file.items.map((item) => {
        if (keyOf(item) !== targetKey) return item
        changed = true
        return { ...item, ...patch }
      })
      if (!changed) return { ok: true }
      return this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
    })
  }

  async remove(
    bookId: string,
    sessionId: string,
    inputFingerprint: string
  ): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, error: loaded.error }
      const targetKey = keyOf({ bookId, sessionId, inputFingerprint })
      const items = loaded.file.items.filter((item) => keyOf(item) !== targetKey)
      if (items.length === loaded.file.items.length) return { ok: true }
      return this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
    })
  }

  async removeBook(bookId: string): Promise<{ ok: boolean; removed: number; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, removed: 0, error: loaded.error }
      const items = loaded.file.items.filter((item) => item.bookId !== bookId)
      const removed = loaded.file.items.length - items.length
      if (removed === 0) return { ok: true, removed: 0 }
      const write = this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
      return write.ok ? { ok: true, removed } : { ok: false, removed: 0, error: write.error }
    })
  }

  async setLastRun(record: DreamRunRecord): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, error: loaded.error }
      return this.write({
        ...loaded.file,
        lastRun: record,
        updatedAt: new Date().toISOString()
      })
    })
  }

  /** 清空待整理/失败项；已完成记录保留用于幂等判断，running 项保留避免打断正在进行的整理 */
  async clearPending(): Promise<{ ok: boolean; removed: number; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, removed: 0, error: loaded.error }
      const items = loaded.file.items.filter(
        (item) => item.status === 'done' || item.status === 'running'
      )
      const removed = loaded.file.items.length - items.length
      if (removed === 0) return { ok: true, removed: 0 }
      const write = this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
      return write.ok ? { ok: true, removed } : { ok: false, removed: 0, error: write.error }
    })
  }

  /** 失败项重置为待整理，清零尝试次数，交给下一轮重新判断 */
  async retryFailed(): Promise<{ ok: boolean; reset: number; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, reset: 0, error: loaded.error }
      let reset = 0
      const items = loaded.file.items.map((item) => {
        if (item.status !== 'failed') return item
        reset += 1
        return { ...item, status: 'pending' as const, attempts: 0, lastError: undefined }
      })
      if (reset === 0) return { ok: true, reset: 0 }
      const write = this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
      return write.ok ? { ok: true, reset } : { ok: false, reset: 0, error: write.error }
    })
  }

  /** 进程重启后把上次中断的 running 项复位为 failed，避免永久不可见 */
  async recoverInterrupted(): Promise<{ ok: boolean; recovered: number; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, recovered: 0, error: loaded.error }
      let recovered = 0
      const items = loaded.file.items.map((item) => {
        if (item.status !== 'running') return item
        recovered += 1
        return {
          ...item,
          status: 'failed' as const,
          attempts: item.attempts + 1,
          lastError: '上次整理中断'
        }
      })
      if (recovered === 0) return { ok: true, recovered: 0 }
      const write = this.write({ ...loaded.file, items, updatedAt: new Date().toISOString() })
      return write.ok
        ? { ok: true, recovered }
        : { ok: false, recovered: 0, error: write.error }
    })
  }

  async status(enabled: boolean, running: boolean, lastError: string | null = null): Promise<DreamStatus> {
    const loaded = this.read()
    if (!loaded.ok) {
      return {
        enabled,
        running,
        queueCount: 0,
        queueChars: 0,
        lastRun: null,
        nextRunAt: null,
        lastError: loaded.error
      }
    }
    const pending = loaded.file.items.filter(
      (item) => item.status === 'pending' || item.status === 'failed' || item.status === 'running'
    )
    return {
      enabled,
      running,
      queueCount: pending.length,
      queueChars: pending.reduce((sum, item) => sum + item.chars, 0),
      lastRun: loaded.file.lastRun || null,
      nextRunAt: null,
      lastError: lastError || this.warning,
      pendingItems: [...pending]
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .slice(0, 50)
        .map((item) => ({
          bookId: item.bookId,
          sessionId: item.sessionId,
          inputFingerprint: item.inputFingerprint,
          chars: item.chars,
          segments: item.segments,
          status: item.status,
          attempts: item.attempts,
          lastError: item.lastError,
          createdAt: item.createdAt
        }))
    }
  }

  private read(): QueueLoadResult {
    const filePath = this.getFilePath()
    if (!existsSync(filePath)) return { ok: true, file: emptyFile() }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf-8'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const corruptPath = `${filePath}.corrupt`
      try {
        renameSync(filePath, corruptPath)
      } catch {
        // 隔离失败也不阻断：下一轮写入会覆盖损坏文件
      }
      this.log('warn', '待整理队列损坏，已隔离并重建', `${message} -> ${corruptPath}`)
      this.warning = `待整理队列损坏，已隔离重建：${message}`
      return {
        ok: true,
        file: emptyFile(),
        warning: this.warning
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      this.log('warn', '待整理队列结构无效，已重建')
      this.warning = '待整理队列结构无效，已重建'
      return { ok: true, file: emptyFile(), warning: this.warning }
    }
    const record = parsed as Partial<DreamQueueFile>
    if (record.schemaVersion !== SCHEMA_VERSION) {
      return {
        ok: false,
        code: 'future_version',
        error: `待整理队列版本不支持：${String(record.schemaVersion)}`
      }
    }
    return {
      ok: true,
      file: {
        schemaVersion: SCHEMA_VERSION,
        revision: typeof record.revision === 'number' ? record.revision : 0,
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
        lastRun: record.lastRun,
        items: Array.isArray(record.items) ? record.items.filter(isQueueItem) : []
      }
    }
  }

  private write(file: DreamQueueFile): { ok: boolean; error?: string } {
    try {
      const pruned = pruneDone(file.items)
      atomicWriteFile(
        this.getFilePath(),
        JSON.stringify({ ...file, items: pruned, revision: file.revision + 1 }, null, 2),
        'utf-8',
        { backup: true, uniqueTmp: true }
      )
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log('error', '写入待整理队列失败', message)
      return { ok: false, error: message }
    }
  }

  private exclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }
}

function isQueueItem(value: unknown): value is DreamQueueItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<DreamQueueItem>
  return (
    typeof item.bookId === 'string' &&
    typeof item.sessionId === 'string' &&
    typeof item.inputFingerprint === 'string' &&
    typeof item.chars === 'number' &&
    typeof item.segments === 'number' &&
    typeof item.status === 'string'
  )
}

function pruneDone(items: DreamQueueItem[]): DreamQueueItem[] {
  const done = items.filter((item) => item.status === 'done')
  if (done.length <= DONE_KEEP) return items
  const keep = new Set(done.slice(-DONE_KEEP).map(keyOf))
  return items.filter((item) => item.status !== 'done' || keep.has(keyOf(item)))
}
