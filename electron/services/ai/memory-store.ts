import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type {
  MemoryClaim,
  MemoryClaimKind,
  MemoryClaimOrigin,
  MemoryClaimStatus,
  MemoryConsolidationReceipt,
  MemoryErrorCode,
  MemoryEvidence,
  MemoryFile
} from '../../../src/global'
import { atomicWriteFile } from '../../utils/atomicWrite'
import { assertSafeBookId } from '../library-storage'

export const MEMORY_SCHEMA_VERSION = 1
/** 损坏隔离副本每文件最多保留份数 */
const MAX_CORRUPT_BACKUPS = 3
/** 模型写入与面板编辑共用的文本上限 */
export const MEMORY_TEXT_MAX = 500
export const MEMORY_MODEL_TEXT_MAX = 200

const CLAIM_KINDS: MemoryClaimKind[] = ['understanding', 'confusion', 'stance', 'question']
const CLAIM_STATUSES: MemoryClaimStatus[] = [
  'active',
  'superseded',
  'resolved',
  'retracted',
  'needs_review'
]
const CLAIM_ORIGINS: MemoryClaimOrigin[] = ['user_stated', 'model_inferred']
const RESERVED_GLOBAL_IDS = /^(global|__global__)$/i

export type MemoryStoreLogLevel = 'info' | 'warn' | 'error'
export type MemoryStoreLogger = (
  level: MemoryStoreLogLevel,
  message: string,
  context?: Record<string, unknown>
) => void

export interface MemoryDroppedAction {
  actionIndex: number
  targetId?: string
  op?: string
  reason: string
}

export interface MemoryMutationOutcome {
  file: MemoryFile
  applied?: number
  dropped?: MemoryDroppedAction[]
  warning?: string
  /** 内部使用：无实际变化时跳过写盘与 revision 自增 */
  skipWrite?: boolean
}

export type MemoryStoreMutation = (file: MemoryFile) => MemoryMutationOutcome

export type MemoryLoadResult =
  | {
      ok: true
      status: 'found' | 'empty' | 'recovered_corrupt'
      file: MemoryFile
      warning?: string
    }
  | {
      ok: false
      status: 'future_version' | 'conflict' | 'unreadable' | 'invalid_request'
      error: string
      code: MemoryErrorCode
    }

export type MemoryStoreMutationResult =
  | {
      ok: true
      file: MemoryFile
      applied: number
      dropped: MemoryDroppedAction[]
      warning?: string
    }
  | { ok: false; error: string; code: MemoryErrorCode }

/** 领域规则失败（可映射为 IPC 错误码），与磁盘/IO 失败区分 */
export class MemoryDomainError extends Error {
  constructor(
    readonly code: MemoryErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'MemoryDomainError'
  }
}

interface MemoryIdentity {
  scope: 'book' | 'global'
  bookId: string | null
  file: string
  key: string
}

/** 折叠换行/制表/控制字符，避免单行注入格式被伪造 */
export function foldMemoryText(value: string): string {
  let cleaned = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    cleaned += code < 32 || code === 127 ? ' ' : char
  }
  return cleaned.replace(/\s+/g, ' ').trim()
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asTimestamp(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

function isClaimKind(value: unknown): value is MemoryClaimKind {
  return typeof value === 'string' && (CLAIM_KINDS as string[]).includes(value)
}

function isClaimStatus(value: unknown): value is MemoryClaimStatus {
  return typeof value === 'string' && (CLAIM_STATUSES as string[]).includes(value)
}

function isClaimOrigin(value: unknown): value is MemoryClaimOrigin {
  return typeof value === 'string' && (CLAIM_ORIGINS as string[]).includes(value)
}

/** 证据去重键：同书同会话同段同引文只算一条 */
function evidenceKey(evidence: MemoryEvidence): string {
  return [
    evidence.bookId,
    evidence.sessionId,
    [...evidence.segmentIds].sort().join(','),
    evidence.quote || ''
  ].join('|')
}

export function dedupeEvidence(evidence: MemoryEvidence[]): MemoryEvidence[] {
  const seen = new Set<string>()
  const result: MemoryEvidence[] = []
  for (const item of evidence) {
    const key = evidenceKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

/**
 * confidence 确定性规则（设计 §2.3.8）：模型不填，程序按独立来源组重算。
 * D=有直接原话（quoteSource 存在）的组，I=仅推断支持的组。
 */
export function computeConfidence(evidence: MemoryEvidence[]): number {
  const groups = new Map<string, { direct: boolean }>()
  for (const item of dedupeEvidence(evidence)) {
    const key = [item.bookId, item.sessionId, item.chapterKey || ''].join('|')
    const group = groups.get(key) || { direct: false }
    if (item.quote && item.quoteSource) group.direct = true
    groups.set(key, group)
  }
  let direct = 0
  let inferred = 0
  for (const group of groups.values()) {
    if (group.direct) direct += 1
    else inferred += 1
  }
  if (direct === 0) {
    if (inferred === 0) return 0
    return Math.round(Math.min(0.7, 0.4 + 0.05 * Math.max(0, inferred - 1)) * 100) / 100
  }
  const value = Math.min(0.95, 0.7 + 0.1 * (direct - 1) + 0.05 * inferred)
  return Math.round(value * 100) / 100
}

function normalizeTextForPanel(text: string, max: number): string {
  const folded = foldMemoryText(text)
  return folded.length > max ? folded.slice(0, max).trim() : folded
}

function parseEvidence(raw: unknown): MemoryEvidence | null {
  if (!isPlainObject(raw)) return null
  const bookId = asString(raw.bookId)
  const sessionId = asString(raw.sessionId)
  const segmentIds = Array.isArray(raw.segmentIds)
    ? raw.segmentIds.filter((item): item is string => typeof item === 'string' && !!item.trim())
    : []
  if (!bookId || !sessionId || segmentIds.length === 0) return null
  const evidence: MemoryEvidence = {
    bookId,
    sessionId,
    segmentIds: [...new Set(segmentIds)],
    possiblyStale: raw.possiblyStale === true
  }
  const chapterKey = asString(raw.chapterKey)
  if (chapterKey) evidence.chapterKey = chapterKey
  const chapterTitle = asString(raw.chapterTitle)
  if (chapterTitle) evidence.chapterTitle = chapterTitle
  const bookContentHash = asString(raw.bookContentHash)
  if (bookContentHash) evidence.bookContentHash = bookContentHash
  const quote = asString(raw.quote)
  if (quote) evidence.quote = quote
  if (raw.quoteSource === 'raw' || raw.quoteSource === 'corrected') {
    evidence.quoteSource = raw.quoteSource
  }
  const note = asString(raw.note)
  if (note) evidence.note = note
  return evidence
}

/**
 * 读取路径严格校验：未知字段丢弃，claim 级坏数据丢弃并告警。
 * 文件级结构（版本/scope/bookId/claims 数组）不合法时返回 null，交由损坏恢复处理。
 */
function parseMemoryFile(
  raw: unknown,
  scope: 'book' | 'global',
  bookId: string | null,
  now: string
): { file: MemoryFile; droppedClaims: number } | 'future_version' | null {
  if (!isPlainObject(raw)) return null
  const schemaVersion = raw.schemaVersion
  if (typeof schemaVersion !== 'number' || !Number.isFinite(schemaVersion)) return null
  if (schemaVersion > MEMORY_SCHEMA_VERSION) return 'future_version'
  if (schemaVersion < MEMORY_SCHEMA_VERSION) return null
  if (raw.scope !== scope) return null
  if (scope === 'global' ? raw.bookId !== null : raw.bookId !== bookId) return null
  if (!Array.isArray(raw.claims)) return null
  const revision =
    typeof raw.revision === 'number' && Number.isFinite(raw.revision) && raw.revision >= 0
      ? Math.floor(raw.revision)
      : 1
  let droppedClaims = 0
  const claims: MemoryClaim[] = []
  for (const item of raw.claims) {
    const claim = parseClaim(item, bookId, now)
    if (!claim) {
      droppedClaims += 1
      continue
    }
    claims.push(claim)
  }
  const file: MemoryFile = {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    revision,
    scope,
    bookId,
    updatedAt: asTimestamp(raw.updatedAt, now),
    claims
  }
  const receipts = parseReceipts(raw.consolidationReceipts)
  if (receipts.length > 0) file.consolidationReceipts = receipts
  return { file, droppedClaims }
}

function parseReceipts(raw: unknown): MemoryConsolidationReceipt[] {
  if (!Array.isArray(raw)) return []
  const receipts: MemoryConsolidationReceipt[] = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const sessionId = asString(item.sessionId)
    const inputFingerprint = asString(item.inputFingerprint)
    if (!sessionId || !inputFingerprint) continue
    if (item.result !== 'applied' && item.result !== 'no_actions') continue
    receipts.push({
      sessionId,
      inputFingerprint,
      result: item.result,
      at: asTimestamp(item.at, new Date().toISOString())
    })
  }
  return receipts
}

function parseClaim(raw: unknown, bookId: string | null, now: string): MemoryClaim | null {
  if (!isPlainObject(raw)) return null
  const id = asString(raw.id)
  if (!id) return null
  if (bookId === null ? raw.bookId !== null : raw.bookId !== bookId) return null
  if (!isClaimKind(raw.kind) || !isClaimStatus(raw.status) || !isClaimOrigin(raw.origin)) return null
  const text = typeof raw.text === 'string' ? normalizeTextForPanel(raw.text, MEMORY_TEXT_MAX) : ''
  if (!text) return null
  const confidence =
    typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
      ? Math.min(1, Math.max(0, raw.confidence))
      : 0
  const evidence: MemoryEvidence[] = []
  if (Array.isArray(raw.evidence)) {
    for (const item of raw.evidence) {
      const parsed = parseEvidence(item)
      if (parsed) evidence.push(parsed)
    }
  }
  const premises = Array.isArray(raw.premises)
    ? [...new Set(raw.premises.filter((item): item is string => typeof item === 'string' && !!item))]
    : []
  const claim: MemoryClaim = {
    id,
    bookId,
    kind: raw.kind,
    text,
    status: raw.status,
    origin: raw.origin,
    confidence,
    evidence: dedupeEvidence(evidence),
    premises,
    createdAt: asTimestamp(raw.createdAt, now),
    updatedAt: asTimestamp(raw.updatedAt, now),
    userEdited: raw.userEdited === true
  }
  const chapterKey = asString(raw.chapterKey)
  if (chapterKey) claim.chapterKey = chapterKey
  const predecessor = asString(raw.predecessor)
  if (predecessor) claim.predecessor = predecessor
  return claim
}

function emptyFile(scope: 'book' | 'global', bookId: string | null): MemoryFile {
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    revision: 0,
    scope,
    bookId,
    updatedAt: new Date().toISOString(),
    claims: []
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 文件路径按 Windows 大小写不敏感规则归一为队列键 */
function identityKey(file: string): string {
  return `memory/${basename(file).toLowerCase()}`
}

/**
 * 伴读记忆唯一持久化入口：
 * - 书级 memory/<bookId>.json / 全局 memory/global.json；
 * - 每个文件一条串行队列，读改写全部在队列内完成；
 * - tmp+rename 原子写 + 写前 .bak；损坏先固定健康副本再隔离；
 * - 未来版本只读，不隔离不覆盖；
 * - 模型永不物理删除；用户删除/合并走领域方法。
 */
export class MemoryStore {
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(
    private readonly getDataDir: () => string,
    private readonly log: MemoryStoreLogger = () => undefined
  ) {}

  memoryDir(): string {
    return join(this.getDataDir(), 'memory')
  }

  private resolveIdentity(bookId: string | null): MemoryIdentity {
    if (bookId === null) {
      const file = join(this.memoryDir(), 'global.json')
      return { scope: 'global', bookId: null, file, key: identityKey(file) }
    }
    if (typeof bookId !== 'string' || !bookId.trim() || bookId !== bookId.trim()) {
      throw new MemoryDomainError('invalid_request', '书籍 id 非法')
    }
    if (RESERVED_GLOBAL_IDS.test(bookId)) {
      throw new MemoryDomainError('invalid_request', '保留的全局 id 不能作为书 id')
    }
    try {
      assertSafeBookId(bookId)
    } catch (error) {
      throw new MemoryDomainError('invalid_request', errorText(error))
    }
    const file = join(this.memoryDir(), `${bookId}.json`)
    return { scope: 'book', bookId, file, key: identityKey(file) }
  }

  private enqueue<T>(key: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.chains.set(
      key,
      next.catch(() => undefined)
    )
    return next
  }

  /** 同目录仅大小写不同的同名文件（Windows 别名）视为冲突，保留原件 */
  private findCaseAlias(file: string): string | null {
    const dir = dirname(file)
    if (!existsSync(dir)) return null
    const wanted = basename(file)
    const lowered = wanted.toLowerCase()
    const found = readdirSync(dir).find(
      (name) => name.toLowerCase() === lowered && name !== wanted
    )
    return found ? join(dir, found) : null
  }

  async load(bookId: string | null): Promise<MemoryLoadResult> {
    let identity: MemoryIdentity
    try {
      identity = this.resolveIdentity(bookId)
    } catch (error) {
      return {
        ok: false,
        status: 'invalid_request',
        code: (error as MemoryDomainError).code || 'invalid_request',
        error: errorText(error)
      }
    }
    return this.enqueue(identity.key, () => this.readFile(identity))
  }

  async mutate(bookId: string | null, operation: MemoryStoreMutation): Promise<MemoryStoreMutationResult> {
    let identity: MemoryIdentity
    try {
      identity = this.resolveIdentity(bookId)
    } catch (error) {
      return {
        ok: false,
        code: (error as MemoryDomainError).code || 'invalid_request',
        error: errorText(error)
      }
    }
    return this.enqueue(identity.key, () => this.runMutation(identity, operation))
  }

  private runMutation(
    identity: MemoryIdentity,
    operation: MemoryStoreMutation
  ): MemoryStoreMutationResult {
    const loaded = this.readFile(identity)
    if (!loaded.ok) {
      return { ok: false, code: loaded.code, error: loaded.error }
    }
    let outcome: MemoryMutationOutcome
    try {
      outcome = operation(cloneFile(loaded.file))
    } catch (error) {
      if (error instanceof MemoryDomainError) {
        return { ok: false, code: error.code, error: error.message }
      }
      this.log('error', '记忆变更执行失败', {
        bookId: identity.bookId,
        error: errorText(error)
      })
      return { ok: false, code: 'storage_error', error: errorText(error) }
    }
    if (outcome.skipWrite) {
      return {
        ok: true,
        file: loaded.file,
        applied: outcome.applied ?? 0,
        dropped: outcome.dropped ?? [],
        warning: joinWarnings(loaded.warning, outcome.warning)
      }
    }
    const next: MemoryFile = {
      schemaVersion: MEMORY_SCHEMA_VERSION,
      revision: loaded.file.revision + 1,
      scope: identity.scope,
      bookId: identity.bookId,
      updatedAt: new Date().toISOString(),
      claims: outcome.file.claims,
      ...(outcome.file.consolidationReceipts && outcome.file.consolidationReceipts.length > 0
        ? { consolidationReceipts: outcome.file.consolidationReceipts }
        : {})
    }
    const problems = validateFileShape(next, identity)
    if (problems) {
      this.log('error', '记忆变更产出非法数据，已拒绝写盘', {
        bookId: identity.bookId,
        error: problems
      })
      return { ok: false, code: 'storage_error', error: problems }
    }
    try {
      mkdirSync(dirname(identity.file), { recursive: true })
      atomicWriteFile(identity.file, JSON.stringify(next, null, 2), 'utf-8', {
        backup: true,
        uniqueTmp: true
      })
    } catch (error) {
      this.log('error', '记忆写入失败', {
        bookId: identity.bookId,
        error: errorText(error)
      })
      return { ok: false, code: 'storage_error', error: errorText(error) }
    }
    return {
      ok: true,
      file: next,
      applied: outcome.applied ?? 0,
      dropped: outcome.dropped ?? [],
      warning: joinWarnings(loaded.warning, outcome.warning)
    }
  }

  /** 队列内读取（load/mutate 共用，避免重复入队） */
  private readFile(identity: MemoryIdentity): MemoryLoadResult {
    const alias = this.findCaseAlias(identity.file)
    if (alias) {
      const message = `记忆文件大小写冲突：${alias}`
      this.log('error', message, { bookId: identity.bookId })
      return { ok: false, status: 'conflict', code: 'conflict', error: message }
    }
    if (!existsSync(identity.file)) {
      return { ok: true, status: 'empty', file: emptyFile(identity.scope, identity.bookId) }
    }
    let text: string
    try {
      text = readFileSync(identity.file, 'utf-8')
    } catch (error) {
      const message = `记忆文件读取失败：${errorText(error)}`
      this.log('error', message, { bookId: identity.bookId })
      return { ok: false, status: 'unreadable', code: 'storage_error', error: message }
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (error) {
      return this.recoverCorrupt(identity, `JSON 解析失败：${errorText(error)}`)
    }
    const parsed = parseMemoryFile(raw, identity.scope, identity.bookId, new Date().toISOString())
    if (parsed === 'future_version') {
      const message = '记忆文件由更新版本写入，本版本只读'
      this.log('warn', message, { bookId: identity.bookId })
      return { ok: false, status: 'future_version', code: 'future_version', error: message }
    }
    if (!parsed) {
      return this.recoverCorrupt(identity, '记忆文件结构校验失败')
    }
    if (parsed.droppedClaims > 0) {
      this.log('warn', '记忆文件存在非法条目，已丢弃', {
        bookId: identity.bookId,
        dropped: parsed.droppedClaims
      })
      return {
        ok: true,
        status: 'found',
        file: parsed.file,
        warning: `丢弃了 ${parsed.droppedClaims} 条非法记忆`
      }
    }
    return { ok: true, status: 'found', file: parsed.file }
  }

  /**
   * 损坏恢复：先固定健康 .bak 为独立恢复副本，再隔离坏主文件。
   * 固定副本失败时停止本次恢复，保留现有文件并报错。
   */
  private recoverCorrupt(identity: MemoryIdentity, reason: string): MemoryLoadResult {
    const bakFile = `${identity.file}.bak`
    let recoveryFile: string | null = null
    if (existsSync(bakFile)) {
      const healthy = this.isHealthyBackup(identity, bakFile)
      if (healthy) {
        recoveryFile = `${identity.file}.recovery-${Date.now()}-${randomUUID().slice(0, 8)}.bak`
        try {
          copyFileSync(bakFile, recoveryFile)
        } catch (error) {
          const message = `记忆恢复副本写入失败，已停止恢复：${errorText(error)}`
          this.log('error', message, { bookId: identity.bookId })
          return { ok: false, status: 'unreadable', code: 'storage_error', error: message }
        }
      }
    }
    const corruptFile = `${identity.file}.corrupt-${Date.now()}-${randomUUID().slice(0, 8)}.bak`
    try {
      renameSync(identity.file, corruptFile)
    } catch (error) {
      const message = `记忆损坏文件隔离失败：${errorText(error)}`
      this.log('error', message, { bookId: identity.bookId })
      return { ok: false, status: 'unreadable', code: 'storage_error', error: message }
    }
    this.pruneCorruptBackups(identity)
    const warning = recoveryFile
      ? `记忆文件损坏（${reason}），已隔离并保留恢复副本：${basename(recoveryFile)}`
      : `记忆文件损坏（${reason}），已隔离原文件：${basename(corruptFile)}`
    this.log('warn', warning, { bookId: identity.bookId })
    return {
      ok: true,
      status: 'recovered_corrupt',
      file: emptyFile(identity.scope, identity.bookId),
      warning
    }
  }

  private isHealthyBackup(identity: MemoryIdentity, bakFile: string): boolean {
    try {
      const raw = JSON.parse(readFileSync(bakFile, 'utf-8')) as unknown
      const parsed = parseMemoryFile(raw, identity.scope, identity.bookId, new Date().toISOString())
      return parsed !== null && parsed !== 'future_version'
    } catch {
      return false
    }
  }

  private pruneCorruptBackups(identity: MemoryIdentity): void {
    const dir = dirname(identity.file)
    const prefix = `${basename(identity.file)}.corrupt-`
    try {
      const files = readdirSync(dir)
        .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
        .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
        .sort((left, right) => left.mtime - right.mtime)
      while (files.length > MAX_CORRUPT_BACKUPS) {
        const oldest = files.shift()
        if (oldest) rmSync(join(dir, oldest.name), { force: true })
      }
    } catch (error) {
      this.log('warn', '清理损坏隔离副本失败', {
        bookId: identity.bookId,
        error: errorText(error)
      })
    }
  }

  /** 每次分析后按当前 contentHash 懒标证据漂移；只动 possiblyStale，不删证据 */
  async markEvidenceDrift(
    bookId: string,
    currentContentHash: string
  ): Promise<{ ok: boolean; changed: number; error?: string }> {
    if (!currentContentHash) return { ok: true, changed: 0 }
    let changed = 0
    const errors: string[] = []
    for (const target of [bookId, null] as Array<string | null>) {
      const result = await this.mutate(target, (file) => {
        let touched = 0
        const claims = file.claims.map((claim) => {
          let claimTouched = false
          const evidence = claim.evidence.map((item) => {
            if (item.bookId !== bookId) return item
            if (!item.bookContentHash || item.bookContentHash === currentContentHash) return item
            if (item.possiblyStale) return item
            claimTouched = true
            return { ...item, possiblyStale: true }
          })
          if (!claimTouched) return claim
          touched += 1
          return { ...claim, evidence }
        })
        return {
          file: { ...file, claims },
          applied: touched,
          skipWrite: touched === 0
        }
      })
      if (result.ok) changed += result.applied
      else errors.push(result.error)
    }
    return errors.length ? { ok: false, changed, error: errors.join('；') } : { ok: true, changed }
  }

  /**
   * 书删除成功后的 best-effort 清理：主文件 + 普通 .bak + 恢复/损坏副本。
   * 文件不存在视为成功；重复调用幂等。
   */
  async deleteBookMemory(
    bookId: string
  ): Promise<{ ok: boolean; removed: string[]; warning?: string }> {
    let identity: MemoryIdentity
    try {
      identity = this.resolveIdentity(bookId)
    } catch (error) {
      return { ok: false, removed: [], warning: errorText(error) }
    }
    return this.enqueue(identity.key, () => {
      const removed: string[] = []
      const failures: string[] = []
      const dir = dirname(identity.file)
      const base = basename(identity.file)
      const targets = new Set<string>([identity.file, `${identity.file}.bak`])
      if (existsSync(dir)) {
        for (const name of readdirSync(dir)) {
          if (name.startsWith(`${base}.recovery-`) || name.startsWith(`${base}.corrupt-`)) {
            targets.add(join(dir, name))
          }
        }
      }
      for (const target of targets) {
        try {
          if (existsSync(target)) {
            rmSync(target, { force: true })
            removed.push(target)
          }
        } catch (error) {
          failures.push(`${target}: ${errorText(error)}`)
        }
      }
      if (failures.length > 0) {
        const warning = `书级记忆清理未完成：${failures.join('; ')}`
        this.log('warn', warning, { bookId })
        return { ok: false, removed, warning }
      }
      return { ok: true, removed }
    })
  }

  /**
   * 删书后的跨书记忆收尾：只剪掉该书 evidence，不物理删 claim。
   * 证据被剪空的 active 条目降为 needs_review，交由用户决定保留或删除。
   */
  async pruneGlobalEvidenceForBook(
    bookId: string
  ): Promise<{ ok: boolean; changed: number; error?: string }> {
    let changed = 0
    const result = await this.mutate(null, (file) => {
      const now = new Date().toISOString()
      let touched = 0
      const claims = file.claims.map((claim) => {
        if (claim.bookId !== null) return claim
        const evidence = claim.evidence.filter((item) => item.bookId !== bookId)
        if (evidence.length === claim.evidence.length) return claim
        touched += 1
        const next: MemoryClaim = { ...claim, evidence, updatedAt: now }
        if (evidence.length === 0 && next.status === 'active') next.status = 'needs_review'
        return next
      })
      if (touched === 0) return { file, applied: 0, skipWrite: true }
      changed = touched
      return { file: { ...file, claims }, applied: touched }
    })
    return result.ok ? { ok: true, changed } : { ok: false, changed, error: result.error }
  }

  /** 记忆规模概览：有书级记忆的书数 + global claim 总数（不逐本解析，避免开销） */
  async stats(): Promise<{ bookCount: number; globalClaims: number }> {
    const dir = this.memoryDir()
    let bookCount = 0
    if (existsSync(dir)) {
      const reserved = new Set(['global.json', 'pending.json', 'dreams.json'])
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json') || reserved.has(name)) continue
        if (name.includes('.corrupt-') || name.includes('.recovery-')) continue
        bookCount += 1
      }
    }
    const global = await this.load(null)
    return { bookCount, globalClaims: global.ok ? global.file.claims.length : 0 }
  }

  /** 用户主动清空某本书的 claim；默认保留人工编辑过的条目 */
  async clearBookClaims(
    bookId: string,
    keepUserEdited = true
  ): Promise<{ ok: boolean; removed: number; error?: string }> {
    let removed = 0
    const result = await this.mutate(bookId, (file) => {
      const claims = keepUserEdited ? file.claims.filter((claim) => claim.userEdited) : []
      const count = file.claims.length - claims.length
      if (count === 0) return { file, applied: 0, skipWrite: true }
      removed = count
      return { file: { ...file, claims }, applied: count }
    })
    return result.ok ? { ok: true, removed } : { ok: false, removed: 0, error: result.error }
  }

  /** 用户主动清空跨书全局 claim；默认保留人工编辑过的条目 */
  async clearGlobalModelClaims(
    keepUserEdited = true
  ): Promise<{ ok: boolean; removed: number; error?: string }> {
    let removed = 0
    const result = await this.mutate(null, (file) => {
      const claims = keepUserEdited ? file.claims.filter((claim) => claim.userEdited) : []
      const count = file.claims.length - claims.length
      if (count === 0) return { file, applied: 0, skipWrite: true }
      removed = count
      return { file: { ...file, claims }, applied: count }
    })
    return result.ok ? { ok: true, removed } : { ok: false, removed: 0, error: result.error }
  }

  // === 用户主权写操作（S5 IPC 复用同一实现） ===

  updateClaimText(bookId: string | null, claimId: string, text: string): Promise<MemoryStoreMutationResult> {
    const folded = normalizeTextForPanel(text, MEMORY_TEXT_MAX)
    if (!folded) {
      return Promise.resolve({ ok: false, code: 'invalid_request', error: '记忆文本不能为空' })
    }
    return this.mutate(bookId, (file) => {
      const index = file.claims.findIndex((claim) => claim.id === claimId)
      if (index < 0) throw new MemoryDomainError('not_found', '记忆条目不存在')
      const claim = file.claims[index]
      const next: MemoryClaim = {
        ...claim,
        text: folded,
        userEdited: true,
        updatedAt: new Date().toISOString(),
        confidence: computeConfidence(claim.evidence)
      }
      const claims = [...file.claims]
      claims[index] = next
      return { file: { ...file, claims }, applied: 1 }
    })
  }

  deleteClaim(bookId: string | null, claimId: string): Promise<MemoryStoreMutationResult> {
    return this.mutate(bookId, (file) => {
      const target = file.claims.find((claim) => claim.id === claimId)
      if (!target) throw new MemoryDomainError('not_found', '记忆条目不存在')
      const claims = file.claims
        .filter((claim) => claim.id !== claimId)
        .map((claim) => {
          let next = claim
          if (claim.predecessor === claimId) {
            next = { ...next, predecessor: target.predecessor }
            if (!target.predecessor) delete next.predecessor
          }
          if (claim.premises.includes(claimId)) {
            next = { ...next, premises: next.premises.filter((id) => id !== claimId) }
          }
          return next
        })
      return { file: { ...file, claims }, applied: 1 }
    })
  }

  changeClaimStatus(
    bookId: string | null,
    claimId: string,
    status: MemoryClaimStatus
  ): Promise<MemoryStoreMutationResult> {
    if (!isClaimStatus(status)) {
      return Promise.resolve({ ok: false, code: 'invalid_request', error: '非法状态' })
    }
    return this.mutate(bookId, (file) => {
      const index = file.claims.findIndex((claim) => claim.id === claimId)
      if (index < 0) throw new MemoryDomainError('not_found', '记忆条目不存在')
      const target = file.claims[index]
      if (status === 'resolved' && target.kind !== 'confusion' && target.kind !== 'question') {
        throw new MemoryDomainError('invalid_transition', '只有困惑/问题可以标记为已解答')
      }
      const now = new Date().toISOString()
      const claims = file.claims.map((claim) => {
        if (claim.id === claimId) {
          return { ...claim, status, updatedAt: now }
        }
        if (
          (status === 'superseded' || status === 'retracted') &&
          claim.status === 'active' &&
          claim.premises.includes(claimId)
        ) {
          return { ...claim, status: 'needs_review' as MemoryClaimStatus, updatedAt: now }
        }
        return claim
      })
      return { file: { ...file, claims }, applied: 1 }
    })
  }

  mergeClaims(
    bookId: string | null,
    keepId: string,
    removeId: string
  ): Promise<MemoryStoreMutationResult> {
    if (keepId === removeId) {
      return Promise.resolve({ ok: false, code: 'invalid_request', error: '不能合并同一条记忆' })
    }
    return this.mutate(bookId, (file) => {
      const keep = file.claims.find((claim) => claim.id === keepId)
      const remove = file.claims.find((claim) => claim.id === removeId)
      if (!keep || !remove) throw new MemoryDomainError('not_found', '记忆条目不存在')
      const now = new Date().toISOString()
      const merged: MemoryClaim = {
        ...keep,
        evidence: dedupeEvidence([...keep.evidence, ...remove.evidence]),
        premises: [...new Set([...keep.premises, ...remove.premises])].filter(
          (id) => id !== keepId && id !== removeId
        ),
        userEdited: true,
        updatedAt: now
      }
      merged.confidence = computeConfidence(merged.evidence)
      if (merged.predecessor === removeId) {
        if (remove.predecessor) merged.predecessor = remove.predecessor
        else delete merged.predecessor
      }
      const claims = file.claims
        .filter((claim) => claim.id !== removeId)
        .map((claim) => {
          if (claim.id === keepId) return merged
          let next = claim
          if (claim.predecessor === removeId) next = { ...next, predecessor: keepId }
          if (claim.premises.includes(removeId)) {
            next = {
              ...next,
              premises: [...new Set(next.premises.map((id) => (id === removeId ? keepId : id)))].filter(
                (id) => id !== keepId || claim.id !== keepId
              )
            }
          }
          return next
        })
      if (predecessorCycle(claims)) {
        throw new MemoryDomainError('conflict', '合并会形成演进链环路，已保留原链')
      }
      return { file: { ...file, claims }, applied: 1 }
    })
  }
}

function cloneFile(file: MemoryFile): MemoryFile {
  return {
    ...file,
    claims: file.claims.map((claim) => ({
      ...claim,
      evidence: claim.evidence.map((item) => ({ ...item, segmentIds: [...item.segmentIds] })),
      premises: [...claim.premises]
    })),
    ...(file.consolidationReceipts
      ? { consolidationReceipts: file.consolidationReceipts.map((item) => ({ ...item })) }
      : {})
  }
}

function joinWarnings(...values: Array<string | undefined>): string | undefined {
  const list = values.filter((item): item is string => !!item)
  return list.length > 0 ? list.join('；') : undefined
}

/** 写盘前最后一道校验：操作产出必须是合法 MemoryFile */
function validateFileShape(file: MemoryFile, identity: MemoryIdentity): string | null {
  if (file.schemaVersion !== MEMORY_SCHEMA_VERSION) return '记忆结构版本非法'
  if (file.scope !== identity.scope) return '记忆 scope 与目标文件不一致'
  if (file.bookId !== identity.bookId) return '记忆 bookId 与目标文件不一致'
  if (!Array.isArray(file.claims)) return '记忆 claims 非数组'
  const ids = new Set<string>()
  for (const claim of file.claims) {
    if (!claim.id || ids.has(claim.id)) return '记忆条目 id 重复或为空'
    ids.add(claim.id)
    if (!isClaimKind(claim.kind) || !isClaimStatus(claim.status) || !isClaimOrigin(claim.origin)) {
      return `记忆条目 ${claim.id} 枚举非法`
    }
    if (identity.scope === 'global' ? claim.bookId !== null : claim.bookId !== identity.bookId) {
      return `记忆条目 ${claim.id} 归属非法`
    }
    if (!claim.text || foldMemoryText(claim.text).length === 0) return `记忆条目 ${claim.id} 文本为空`
  }
  return null
}

/** 演进链成环检测（损坏数据或合并重接后） */
export function predecessorCycle(claims: MemoryClaim[]): boolean {
  const byId = new Map(claims.map((claim) => [claim.id, claim]))
  for (const claim of claims) {
    const seen = new Set<string>([claim.id])
    let cursor = claim.predecessor
    while (cursor) {
      if (seen.has(cursor)) return true
      seen.add(cursor)
      cursor = byId.get(cursor)?.predecessor
    }
  }
  return false
}

export interface MemoryMigrationCheck {
  safe: boolean
  conflicts: string[]
}

/**
 * 数据目录迁移预检（S6 接 fileHandlers）：复制任何文件前，两边 memory/ 相同目标路径即冲突。
 * 覆盖大小写别名、普通 .bak、恢复与损坏副本；目标原字节保持不动。
 */
export function checkMemoryMigrationConflicts(
  sourceDataDir: string,
  targetDataDir: string
): MemoryMigrationCheck {
  const sourceDir = join(sourceDataDir, 'memory')
  const targetDir = join(targetDataDir, 'memory')
  if (!existsSync(sourceDir)) return { safe: true, conflicts: [] }
  if (!existsSync(targetDir)) return { safe: true, conflicts: [] }
  const targetNames = readdirSync(targetDir)
  const lowered = new Map(targetNames.map((name) => [name.toLowerCase(), name]))
  const conflicts: string[] = []
  for (const name of readdirSync(sourceDir)) {
    const alias = lowered.get(name.toLowerCase())
    if (alias) conflicts.push(join(targetDir, alias))
  }
  return { safe: conflicts.length === 0, conflicts }
}
