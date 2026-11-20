import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  TranscriptDiagnostics,
  TranscriptSegment,
  TranscriptSession,
  TranscriptSessionSummary
} from '../../src/global'
import { EDITED_TEXT_MAX } from '../../src/utils/transcriptText'
import { assertSafeBookId } from './library-storage'

const SCHEMA_VERSION = 1
const AUDIO_EXTENSIONS = new Set(['webm', 'wav', 'mp3', 'm4a', 'ogg'])
/** 转写流程（ASR 回填/重转）允许写的字段：绝不能借编辑改人工稿或分析结果 */
const SEGMENT_PATCH_FIELDS = ['rawText', 'status', 'error'] as const
/** 分析遍回填允许写的字段：人工稿 editedText/editedAt 永远不在其中 */
const ANALYSIS_PATCH_FIELDS = [
  'intent',
  'intentConfidence',
  'anchor',
  'correctedText',
  'status',
  'error'
] as const

function pickPatch(
  patch: Partial<TranscriptSegment> | null | undefined,
  fields: readonly (keyof TranscriptSegment)[]
): Partial<TranscriptSegment> {
  const picked: Partial<TranscriptSegment> = {}
  if (!patch || typeof patch !== 'object') return picked
  for (const field of fields) {
    if (field in patch) {
      // 显式写 undefined 表示「清空该字段」（如 error: undefined），保留这一语义
      ;(picked as Record<string, unknown>)[field] = patch[field]
    }
  }
  return picked
}
/** 本进程启动时间：只有早于它的 running/transcribing 才视为上次崩溃残留 */
const PROCESS_STARTED_AT = Date.now()

/** 诊断计数只做数值累加，字段单点定义 */
const DIAGNOSTIC_FIELDS = [
  'detectedSpeechStarts',
  'keptSegments',
  'droppedShortSegments',
  'uploadAttempts',
  'uploadFailures',
  'retriedUploads',
  'emptyTextSegments',
  'voicedMsTotal',
  'audioBytesTotal'
] as const

const EMPTY_DIAGNOSTICS: TranscriptDiagnostics = {
  detectedSpeechStarts: 0,
  keptSegments: 0,
  droppedShortSegments: 0,
  uploadAttempts: 0,
  uploadFailures: 0,
  retriedUploads: 0,
  emptyTextSegments: 0,
  voicedMsTotal: 0,
  audioBytesTotal: 0
}

function assertSafeId(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 200 ||
    /[\\/<>:"|?*]/.test(value) ||
    value.includes('..') ||
    /[. ]$/.test(value)
  ) {
    throw new Error(`${label} 非法`)
  }
}

function atomicWriteBuffer(filePath: string, payload: Buffer): void {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.${randomUUID()}.tmp`
  writeFileSync(tmp, payload)
  try {
    renameSync(tmp, filePath)
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true })
  }
}

/**
 * 转写会话持久化：transcripts/<bookId>/<sessionId>.json + audio/。
 * - 主进程单写者：所有写操作按 session 串行；
 * - tmp+rename 原子写 + .bak；
 * - 空数组保护：不允许用空 segments 覆盖已有会话。
 */
export class TranscriptService {
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(private readonly getDataDir: () => string) {}

  private bookDir(bookId: string): string {
    assertSafeBookId(bookId)
    return join(this.getDataDir(), 'transcripts', bookId)
  }

  private sessionPath(bookId: string, sessionId: string): string {
    assertSafeId(sessionId, '会话 id')
    return join(this.bookDir(bookId), `${sessionId}.json`)
  }

  private audioDir(bookId: string, sessionId: string): string {
    return join(this.bookDir(bookId), sessionId, 'audio')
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

  createSession(
    bookId: string,
    startChapterKey: string,
    engineId: string,
    meta?: {
      bookContentHash?: string
      chapterIndex?: number
      chapterTitle?: string
      startIndex?: number
      startTime?: number
    }
  ): TranscriptSession {
    assertSafeBookId(bookId)
    const now = meta?.startTime ?? Date.now()
    const sessionId = `s-${now}-${randomUUID().slice(0, 8)}`
    const session: TranscriptSession = {
      id: sessionId,
      bookId,
      startTime: now,
      startChapterKey: startChapterKey || '',
      bookContentHash: meta?.bookContentHash,
      navLog: startChapterKey
        ? [
            {
              chapterKey: startChapterKey,
              chapterIndex: meta?.chapterIndex ?? 0,
              title: meta?.chapterTitle || '',
              startIndex: meta?.startIndex ?? 0,
              ts: 0
            }
          ]
        : [],
      segments: [],
      engineId,
      revision: 1,
      schema: SCHEMA_VERSION
    }
    this.writeSession(bookId, session, true)
    return session
  }

  getSession(bookId: string, sessionId: string): TranscriptSession | null {
    const session = this.readSession(bookId, sessionId)
    if (!session) return null
    const file = this.sessionPath(bookId, sessionId)
    const mtime = existsSync(file) ? statSync(file).mtimeMs : 0
    const repaired = repairSession(session, mtime < PROCESS_STARTED_AT)
    if (repaired) {
      repaired.revision = session.revision + 1
      this.writeSession(bookId, repaired)
      return repaired
    }
    return session
  }

  listSessions(bookId: string): TranscriptSessionSummary[] {
    const dir = this.bookDir(bookId)
    if (!existsSync(dir)) return []
    const summaries: TranscriptSessionSummary[] = []
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json') || file.endsWith('.bak')) continue
      const sessionId = file.slice(0, -5)
      try {
        const session = this.readSession(bookId, sessionId)
        if (!session) continue
        summaries.push({
          id: session.id,
          startTime: session.startTime,
          endTime: session.endTime,
          summary: session.analysis?.summary,
          segmentCount: session.segments.length,
          analysisStatus: session.analysis?.status,
          findingCount: session.analysis?.findings.length ?? 0,
          clearedAt: session.analysis?.clearedAt,
          hasAnalysis: Boolean(
            session.analysis &&
              (session.analysis.summary ||
                session.analysis.findings.length > 0 ||
                session.analysis.lastSuccess ||
                session.analysis.clearedAt)
          )
        })
      } catch (error) {
        console.error(`[Transcript] 跳过损坏会话 ${file}:`, error)
      }
    }
    return summaries.sort((left, right) => right.startTime - left.startTime)
  }

  deleteSession(bookId: string, sessionId: string): void {
    const file = this.sessionPath(bookId, sessionId)
    if (existsSync(file)) rmSync(file, { force: true })
    if (existsSync(`${file}.bak`)) rmSync(`${file}.bak`, { force: true })
    const sessionDir = join(this.bookDir(bookId), sessionId)
    if (existsSync(sessionDir)) rmSync(sessionDir, { recursive: true, force: true })
  }

  appendSegment(
    bookId: string,
    sessionId: string,
    segment: TranscriptSegment
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      assertSafeId(segment?.id, '段 id')
      const session = this.requireSession(bookId, sessionId)
      if (session.segments.some((item) => item.id === segment.id)) {
        throw new Error(`段已存在：${segment.id}`)
      }
      session.segments.push({ ...segment })
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 转写流程回填：只接受 rawText/status/error，人工稿与分析字段一律拒写 */
  updateSegment(
    bookId: string,
    sessionId: string,
    segmentId: string,
    patch: Partial<TranscriptSegment>
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      const index = session.segments.findIndex((item) => item.id === segmentId)
      if (index < 0) throw new Error(`段不存在：${segmentId}`)
      session.segments[index] = {
        ...session.segments[index],
        ...pickPatch(patch, SEGMENT_PATCH_FIELDS),
        id: segmentId
      }
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /**
   * 人工改稿唯一入口：只写 editedText/editedAt，绝不碰 rawText/correctedText/分析结果。
   * 传 null 或纯空白 = 清除人工稿（回退到识别稿/清洗稿），不是把 rawText 抄进人工稿。
   */
  updateSegmentText(
    bookId: string,
    sessionId: string,
    segmentId: string,
    text: string | null
  ): Promise<TranscriptSession> {
    const value = typeof text === 'string' ? text : null
    if (value !== null && value.length > EDITED_TEXT_MAX) {
      throw new Error(`人工稿最多 ${EDITED_TEXT_MAX} 字，当前 ${value.length} 字`)
    }
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      const index = session.segments.findIndex((item) => item.id === segmentId)
      if (index < 0) throw new Error(`段不存在：${segmentId}`)
      const next: TranscriptSegment = { ...session.segments[index], id: segmentId }
      if (value === null || !value.trim()) {
        delete next.editedText
        delete next.editedAt
      } else {
        next.editedText = value
        next.editedAt = Date.now()
      }
      session.segments[index] = next
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  updateSession(
    bookId: string,
    sessionId: string,
    patch: Partial<
      Pick<TranscriptSession, 'endTime' | 'navLog' | 'engineId' | 'bookContentHash'>
    >
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      Object.assign(session, patch)
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  saveAudio(
    bookId: string,
    sessionId: string,
    segmentId: string,
    audio: Buffer,
    format: string
  ): { audioRef: string } {
    assertSafeId(segmentId, '段 id')
    const ext = AUDIO_EXTENSIONS.has(format) ? format : 'webm'
    const dir = this.audioDir(bookId, sessionId)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const file = join(dir, `${segmentId}.${ext}`)
    atomicWriteBuffer(file, audio)
    return { audioRef: `audio/${segmentId}.${ext}` }
  }

  getAudio(bookId: string, sessionId: string, segmentId: string): Buffer | null {
    assertSafeId(segmentId, '段 id')
    const session = this.readSession(bookId, sessionId)
    const segment = session?.segments.find((item) => item.id === segmentId)
    const ref = segment?.audioRef
    if (ref && /^audio\/[a-zA-Z0-9._-]+$/.test(ref)) {
      const file = join(this.bookDir(bookId), sessionId, ref)
      if (existsSync(file)) return readFileSync(file)
    }
    // 音频可能先于段落盘（先存音频再转写/追加段），按约定扩展名兜底
    for (const ext of AUDIO_EXTENSIONS) {
      const file = join(this.audioDir(bookId, sessionId), `${segmentId}.${ext}`)
      if (existsSync(file)) return readFileSync(file)
    }
    return null
  }

  /**
   * 音频保留策略：
   * - keep：全部保留
   * - recent：只保留最近 N 个会话的音频（跨书按开始时间排序）
   * - none：删除全部音频，只留文字
   */
  applyAudioRetention(policy?: {
    audioRetention: 'keep' | 'recent' | 'none'
    recentSessions?: number
  }): number {
    if (!policy || policy.audioRetention === 'keep') return 0
    const root = join(this.getDataDir(), 'transcripts')
    if (!existsSync(root)) return 0
    const sessions: Array<{ bookId: string; sessionId: string; startTime: number }> = []
    for (const bookId of readdirSync(root)) {
      const bookDir = join(root, bookId)
      if (!existsSync(bookDir)) continue
      for (const file of readdirSync(bookDir)) {
        if (!file.endsWith('.json') || file.endsWith('.bak')) continue
        const sessionId = file.slice(0, -5)
        try {
          const session = this.readSession(bookId, sessionId)
          if (session) sessions.push({ bookId, sessionId, startTime: session.startTime })
        } catch {
          // 损坏会话不参与保留排序
        }
      }
    }
    sessions.sort((left, right) => right.startTime - left.startTime)
    const keepCount = policy.audioRetention === 'none' ? 0 : Math.max(0, policy.recentSessions ?? 10)
    let removed = 0
    for (let index = keepCount; index < sessions.length; index++) {
      const target = sessions[index]
      const dir = join(root, target.bookId, target.sessionId)
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
        removed++
      }
    }
    return removed
  }

  /**
   * 诊断计数增量落盘（并发安全：只做加法，走同一会话队列）。
   * 用于复盘「漏句」：语音起点数、保留/丢弃段数、上传次数与失败数。
   */
  updateDiagnostics(
    bookId: string,
    sessionId: string,
    delta: Partial<TranscriptDiagnostics>
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      const next: TranscriptDiagnostics = { ...EMPTY_DIAGNOSTICS, ...(session.diagnostics || {}) }
      let changed = false
      for (const field of DIAGNOSTIC_FIELDS) {
        const value = delta?.[field]
        if (typeof value === 'number' && Number.isFinite(value) && value !== 0) {
          next[field] += value
          changed = true
        }
      }
      if (!changed) return session
      next.updatedAt = new Date().toISOString()
      session.diagnostics = next
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 关闭/重新打开结果区：只写 dismissedAt，结果内容不动 */
  setAnalysisDismissed(
    bookId: string,
    sessionId: string,
    dismissed: boolean
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      if (!session.analysis) return session
      const analysis = { ...session.analysis }
      if (dismissed) analysis.dismissedAt = new Date().toISOString()
      else delete analysis.dismissedAt
      session.analysis = analysis
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 删除单条 finding：写墓碑并立即从结果里过滤（重复删除幂等） */
  deleteFinding(
    bookId: string,
    sessionId: string,
    findingId: string
  ): Promise<TranscriptSession> {
    assertSafeId(findingId, '发现 id')
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      if (!session.analysis) throw new Error('还没有整理结果')
      const removed = new Set(session.analysis.removedFindingIds || [])
      removed.add(findingId)
      const findings = session.analysis.findings.filter((item) => item.id !== findingId)
      session.analysis = {
        ...session.analysis,
        findings,
        removedFindingIds: [...removed]
      }
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 清空本次结果：保留生成时间与墓碑，只用 clearedAt 标记（列表不能显示成「未分析」） */
  clearAnalysis(bookId: string, sessionId: string): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      if (!session.analysis) return session
      session.analysis = {
        ...session.analysis,
        summary: '',
        findings: [],
        clearedAt: new Date().toISOString()
      }
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 恢复被删条目：先清墓碑，重新整理后才会重新出现（D1：需显式恢复） */
  restoreRemovedFindings(bookId: string, sessionId: string): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      if (!session.analysis?.removedFindingIds?.length) return session
      const analysis = { ...session.analysis }
      delete analysis.removedFindingIds
      session.analysis = analysis
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 把「已存为笔记」落到 finding 上（bookmarkId 由 buildFindingBookmark 约定生成） */
  markFindingPushed(
    bookId: string,
    sessionId: string,
    findingId: string,
    bookmarkId: string
  ): Promise<TranscriptSession> {
    assertSafeId(findingId, '发现 id')
    assertSafeId(bookmarkId, '笔记 id')
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      if (!session.analysis) return session
      let changed = false
      const findings = session.analysis.findings.map((item) => {
        if (item.id !== findingId || item.bookmarkId === bookmarkId) return item
        changed = true
        return { ...item, bookmarkId, pushedToNote: true }
      })
      if (!changed) return session
      session.analysis = { ...session.analysis, findings }
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  /** 分析结果整批回填（S6 使用）；仅主进程调用 */
  applyAnalysis(    bookId: string,
    sessionId: string,
    analysis: TranscriptSession['analysis'],
    segmentPatches: Array<{ id: string; patch: Partial<TranscriptSegment> }>
  ): Promise<TranscriptSession> {
    return this.enqueue(`${bookId}/${sessionId}`, () => {
      const session = this.requireSession(bookId, sessionId)
      session.analysis = analysis
      for (const item of segmentPatches) {
        const index = session.segments.findIndex((segment) => segment.id === item.id)
        if (index >= 0) {
          session.segments[index] = {
            ...session.segments[index],
            ...pickPatch(item.patch, ANALYSIS_PATCH_FIELDS),
            id: item.id
          }
        }
      }
      session.revision += 1
      this.writeSession(bookId, session)
      return session
    })
  }

  private requireSession(bookId: string, sessionId: string): TranscriptSession {
    const session = this.readSession(bookId, sessionId)
    if (!session) throw new Error(`转写会话不存在：${sessionId}`)
    return repairSession(session, false) || session
  }

  private readSession(bookId: string, sessionId: string): TranscriptSession | null {
    const file = this.sessionPath(bookId, sessionId)
    if (!existsSync(file)) return null
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf-8')) as TranscriptSession
      if (!parsed || typeof parsed !== 'object') throw new Error('会话结构无效')
      parsed.segments = Array.isArray(parsed.segments) ? parsed.segments : []
      parsed.navLog = Array.isArray(parsed.navLog) ? parsed.navLog : []
      parsed.revision = Number.isFinite(parsed.revision) ? parsed.revision : 1
      parsed.schema = Number.isFinite(parsed.schema) ? parsed.schema : SCHEMA_VERSION
      return parsed
    } catch (error) {
      throw new Error(`转写会话读取失败（${file}）：${String(error)}`, { cause: error })
    }
  }

  private writeSession(
    bookId: string,
    session: TranscriptSession,
    allowEmpty = false
  ): void {
    const file = this.sessionPath(bookId, session.id)
    if (!allowEmpty && existsSync(file)) {
      try {
        const existing = this.readSession(bookId, session.id)
        if (existing && existing.segments.length > 0 && session.segments.length === 0) {
          throw new Error('拒绝用空段列表覆盖已有转写会话')
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('拒绝用空段列表')) throw error
        // 已有文件损坏时允许用当前内存态修复覆盖
      }
    }
    const dir = dirname(file)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const tmp = `${file}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf-8')
    try {
      if (existsSync(file)) copyFileSync(file, `${file}.bak`)
      renameSync(tmp, file)
    } finally {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    }
  }
}

/** 崩溃恢复：仅修复上次进程残留的 running/transcribing；本进程内进行中的状态不动 */
function repairSession(
  session: TranscriptSession,
  staleFromPreviousProcess: boolean
): TranscriptSession | null {
  if (!staleFromPreviousProcess) return null
  let changed = false
  const next: TranscriptSession = {
    ...session,
    segments: session.segments.map((segment) => {
      if (segment.status === 'transcribing') {
        changed = true
        return { ...segment, status: 'failed', error: segment.error || '转写中断' }
      }
      return segment
    })
  }
  if (next.analysis?.status === 'running') {
    changed = true
    next.analysis = { ...next.analysis, status: 'pending', error: '上次分析中断' }
  }
  return changed ? next : null
}
