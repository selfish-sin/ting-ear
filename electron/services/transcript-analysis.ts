import type {
  BookData,
  MemoryFile,
  TranscriptAnalysis,
  TranscriptAnalysisProgress,
  TranscriptAnchor,
  TranscriptFinding,
  TranscriptMemoryResult,
  TranscriptSegment,
  TranscriptSession
} from '../../src/global'
import { createHash } from 'node:crypto'
import { chapterKey } from '../../src/utils/bookData'
import {
  computeTranscriptInputSignature,
  resolveSegmentText,
  segmentHasText
} from '../../src/utils/transcriptText'
import { normalizeQuote, similarity } from '../utils/quoteText'
import {
  applyConsolidationPlan,
  computeConsolidationFingerprint,
  isConsolidationComplete,
  runConsolidation,
  type RawConsolidationAction
} from './ai/consolidation'
import { MemoryDomainError, type MemoryStore } from './ai/memory-store'
import { buildMemoryInjectionSection } from './ai/memory-injection'
import type { TranscriptService } from './transcript-service'

type ChatMessage = { role: 'system' | 'user'; content: string }

export interface TranscriptAnalysisDeps {
  transcript: TranscriptService
  callText: (messages: ChatMessage[], signal: AbortSignal) => Promise<string>
  callConsolidationText?: (messages: ChatMessage[], signal: AbortSignal) => Promise<string>
  loadBook: (bookId: string) => Promise<BookData | null>
  emit: (progress: TranscriptAnalysisProgress) => void
  log: (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void
  /** 伴读记忆存储；缺省时只做原有分析（旧测试/降级环境） */
  memoryStore?: MemoryStore
  /** 记忆开关（settings.transcript.memoryEnabled）；未提供视为开启（只要装配了存储） */
  isMemoryEnabled?: () => boolean
  /** 独立记忆结果事件，不进入主分析状态机 */
  emitMemoryResult?: (result: TranscriptMemoryResult) => void
  /** 轻量书籍存在性检查（删书后丢弃迟到整合） */
  bookExists?: (bookId: string) => boolean
  /** 停录 auto 模式只写入待整理队列；失败需抛错以便日志可见 */
  enqueueMemory?: (bookId: string, session: TranscriptSession) => Promise<void>
}

export type MemoryConsolidationMode = 'auto' | 'skip' | 'force' | 'retry'

export interface TranscriptAnalysisRunOptions {
  /** auto=主分析+幂等整合；skip=只主分析；force=主分析+强制整合；retry=只补记忆 */
  memoryConsolidation?: MemoryConsolidationMode
  /** retry 时校验分析输入指纹，不一致则拒绝 */
  expectedMemoryInputFingerprint?: string
}

interface SegmentResult {
  id: string
  intent?: 'reading' | 'comment' | 'question' | 'unknown'
  confidence?: number
  cleanedText?: string
  anchorQuote?: string
}

interface FindingResult {
  text: string
  kind: 'confusion' | 'insight' | 'question'
  anchorQuote?: string
  /** 模型给出的口述出处段 id，程序限制为同会话有效评论/提问段 */
  segmentIds?: string[]
}

interface Range {
  chapterIndex: number
  start: number
  end: number
}

const BATCH_SIZE = 40
const MAX_PROMPT_CHARS = 18_000

/**
 * 停录分析遍：分意图 / 校对 / 锚定 / 小结 / 发现。
 * 主进程执行，按 revision 回填；失败与取消都写回会话，不静默吞错。
 */
export class TranscriptAnalysisService {
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly deps: TranscriptAnalysisDeps) {}

  async run(
    bookId: string,
    sessionId: string,
    options: TranscriptAnalysisRunOptions = {}
  ): Promise<{ status: 'started' | 'failed'; error?: string }> {
    const key = `${bookId}/${sessionId}`
    const mode = options.memoryConsolidation || 'auto'
    if (this.controllers.has(key)) {
      return { status: 'failed', error: '分析正在进行中' }
    }
    if (mode === 'retry') {
      return this.retryMemory(bookId, sessionId, options)
    }
    const session = this.deps.transcript.getSession(bookId, sessionId)
    if (!session) return { status: 'failed', error: '转写会话不存在' }
    // 取值走统一单点：人工稿优先，人工补写的 failed 段也必须能被整理
    const analyzed = session.segments.filter((segment) => segmentHasText(segment))
    if (analyzed.length === 0) {
      return { status: 'failed', error: '没有可分析的转写段，请先完成录音与转写' }
    }

    const controller = new AbortController()
    this.controllers.set(key, controller)
    try {
      // 运行中也要保留上一次成功结果与删除墓碑；关闭状态则随新结果重新打开
      const running = await this.deps.transcript.applyAnalysis(
        bookId,
        sessionId,
        {
          summary: '',
          findings: [],
          status: 'running',
          inputFingerprint: computeTranscriptInputSignature(session),
          ...carryOverAnalysis(session.analysis)
        },
        []
      )
      this.deps.emit({
        sessionId,
        revision: running.revision,
        status: 'running',
        progress: 0,
        session: running
      })
    } catch (error) {
      this.controllers.delete(key)
      throw error
    }

    void this.execute(bookId, sessionId, session, analyzed, controller, options)
      .catch((error) => this.deps.log('error', '无法保存转写分析状态', errorText(error)))
      .finally(() => this.controllers.delete(key))
    return { status: 'started' }
  }

  cancel(bookId: string, sessionId: string): void {
    this.controllers.get(`${bookId}/${sessionId}`)?.abort()
  }

  /** 是否有正在进行的分析（供后台整理避让） */
  isBusy(): boolean {
    return this.controllers.size > 0
  }

  /** 供后台 Dream 复用：单会话整合，可过滤未达提升门槛的动作 */
  async consolidateSession(
    bookId: string,
    session: TranscriptSession,
    options: {
      force?: boolean
      signal: AbortSignal
      filterActions?: (action: RawConsolidationAction) => boolean
    }
  ): Promise<TranscriptMemoryResult> {
    return this.consolidate(
      bookId,
      session,
      options.force === true,
      options.signal,
      options.filterActions
    )
  }

  private memoryEnabled(): boolean {
    return this.deps.isMemoryEnabled ? this.deps.isMemoryEnabled() : true
  }

  private reportMemory(result: TranscriptMemoryResult): void {
    try {
      this.deps.emitMemoryResult?.(result)
    } catch (error) {
      this.deps.log('warn', '记忆结果事件发送失败', errorText(error))
    }
  }

  /** retry：不重跑主分析，只用已保存的分析结果补记忆 */
  private async retryMemory(
    bookId: string,
    sessionId: string,
    options: TranscriptAnalysisRunOptions
  ): Promise<{ status: 'started' | 'failed'; error?: string }> {
    const session = this.deps.transcript.getSession(bookId, sessionId)
    if (!session) return { status: 'failed', error: '转写会话不存在' }
    if (!session.analysis || session.analysis.status !== 'done') {
      return { status: 'failed', error: '还没有已完成的分析，无法补记忆' }
    }
    const fingerprint = computeConsolidationFingerprint(session)
    if (!this.memoryEnabled()) {
      const result: TranscriptMemoryResult = {
        sessionId,
        inputFingerprint: fingerprint,
        status: 'failed',
        applied: 0,
        dropped: 0,
        error: '记忆功能已关闭，请先在设置中开启'
      }
      this.reportMemory(result)
      return { status: 'failed', error: result.error }
    }
    if (!options.expectedMemoryInputFingerprint) {
      return { status: 'failed', error: '缺少上次保存的分析指纹，无法补记忆' }
    }
    if (options.expectedMemoryInputFingerprint !== fingerprint) {
      return { status: 'failed', error: '分析结果已变化，请重新分析后再补记忆' }
    }
    const key = `${bookId}/${sessionId}`
    const controller = new AbortController()
    this.controllers.set(key, controller)
    void this.consolidateAndReport(bookId, session, false, controller.signal)
      .finally(() => this.controllers.delete(key))
    return { status: 'started' }
  }

  private async execute(
    bookId: string,
    sessionId: string,
    initial: TranscriptSession,
    analyzed: TranscriptSegment[],
    controller: AbortController,
    options: TranscriptAnalysisRunOptions
  ): Promise<void> {
    const errors: string[] = []
    try {
      const book = await this.deps.loadBook(bookId)
      if (!book) throw new Error('读取书籍正文失败，无法锚定')
      if (
        initial.bookContentHash &&
        book.structureMeta?.contentHash &&
        initial.bookContentHash !== book.structureMeta.contentHash
      ) {
        errors.push('原文已变更，部分锚定可能不准确')
      }
      const ranges = buildRanges(book, initial)
      const reference = buildReferenceText(book, ranges)
      const mode = options.memoryConsolidation || 'auto'
      const memoryOn = this.memoryEnabled() && !!this.deps.memoryStore
      const segmentResults = new Map<string, SegmentResult>()

      for (let index = 0; index < analyzed.length; index += BATCH_SIZE) {
        if (controller.signal.aborted) throw abortError()
        const batch = analyzed.slice(index, index + BATCH_SIZE)
        try {
          const raw = await this.deps.callText(
            buildSegmentMessages(reference, batch),
            controller.signal
          )
          for (const result of parseJson(raw).segments || []) {
            if (result && typeof result.id === 'string') {
              segmentResults.set(result.id, normalizeSegmentResult(result))
            }
          }
        } catch (error) {
          if (controller.signal.aborted) throw abortError()
          const message = `段分析批次失败：${errorText(error)}`
          errors.push(message)
          this.deps.log('warn', '转写分析批次失败', message)
        }
        const progress = 0.1 + (0.55 * (index + batch.length)) / analyzed.length
        this.emitProgress(bookId, sessionId, progress)
      }

      if (controller.signal.aborted) throw abortError()
      this.emitProgress(bookId, sessionId, 0.75)

      const patches = buildSegmentPatches(book, ranges, analyzed, segmentResults)
      const analyzedSegments = new Map(patches.map(({ id, patch }) => [id, patch]))
      const injected = mode !== 'skip' && memoryOn
        ? await this.loadMemorySection(
            bookId,
            { ...initial, segments: analyzed.map((segment) => ({
              ...segment,
              intent: undefined,
              correctedText: undefined,
              ...analyzedSegments.get(segment.id)
            })) },
            book.structureMeta?.contentHash
          )
        : { section: '' }
      if (injected.warning) errors.push(injected.warning)

      let summary = ''
      let findings: FindingResult[] = []
      try {
        const raw = await this.deps.callText(
          buildSummaryMessages(initial, analyzed, segmentResults, injected.section),
          controller.signal
        )
        const parsed = parseJson(raw)
        summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : ''
        findings = Array.isArray(parsed.findings)
          ? parsed.findings
              .filter((item) => Boolean(item && typeof item.text === 'string'))
              .map((item) => ({
                text: String(item.text).trim(),
                kind: normalizeKind(item.kind),
                anchorQuote: typeof item.anchorQuote === 'string' ? item.anchorQuote : undefined,
                segmentIds: Array.isArray(item.segmentIds)
                  ? item.segmentIds
                      .filter((id: unknown): id is string => typeof id === 'string' && !!id)
                      .slice(0, 3)
                  : undefined
              }))
              .filter((item) => item.text)
          : []
      } catch (error) {
        if (controller.signal.aborted) throw abortError()
        errors.push(`小结生成失败：${errorText(error)}`)
      }

      if (controller.signal.aborted) throw abortError()

      const anchoredFindings = buildFindings(book, ranges, findings, {
        session: initial,
        analyzed,
        results: segmentResults
      })
      const carry = carryOverAnalysis(initial.analysis)
      const analysis: TranscriptAnalysis = {
        summary,
        // 用户删掉的条目不会因为重新整理复活（D1）
        findings: filterTombstones(anchoredFindings, initial.analysis?.removedFindingIds),
        status: 'done',
        error: errors.length ? errors.join('；') : undefined,
        generatedAt: new Date().toISOString(),
        inputFingerprint: computeTranscriptInputSignature(initial),
        ...carry
      }
      const saved = await this.deps.transcript.applyAnalysis(bookId, sessionId, analysis, patches)
      this.deps.emit({
        sessionId,
        revision: saved.revision,
        status: 'done',
        progress: 1,
        session: saved
      })
      // 小结先可见，再处理记忆：auto 只入队，force 立即整合；失败不回滚小结
      if (memoryOn && this.memoryEnabled()) {
        if (mode === 'auto') {
          try {
            await this.deps.enqueueMemory?.(bookId, saved)
          } catch (error) {
            this.deps.log('error', '写入待整理记忆队列失败', errorText(error))
          }
        } else if (mode === 'force') {
          await this.consolidateAndReport(bookId, saved, true, controller.signal)
        }
      }
    } catch (error) {
      if (controller.signal.aborted) {
        const cancelled = await this.deps.transcript.applyAnalysis(
          bookId,
          sessionId,
          {
            summary: '',
            findings: [],
            status: 'cancelled',
            error: '分析已取消',
            ...carryOverAnalysis(initial.analysis)
          },
          []
        )
        this.deps.emit({
          sessionId,
          revision: cancelled.revision,
          status: 'cancelled',
          error: '分析已取消',
          session: cancelled
        })
        return
      }
      const message = errorText(error)
      this.deps.log('error', '转写分析失败', message)
      const failed = await this.deps.transcript.applyAnalysis(
        bookId,
        sessionId,
        {
          summary: '',
          findings: [],
          status: 'failed',
          error: message,
          ...carryOverAnalysis(initial.analysis)
        },
        []
      )
      this.deps.emit({
        sessionId,
        revision: failed.revision,
        status: 'failed',
        error: message,
        session: failed
      })
    }
  }

  private async consolidateAndReport(
    bookId: string,
    session: TranscriptSession,
    force: boolean,
    signal: AbortSignal
  ): Promise<void> {
    let result: TranscriptMemoryResult
    try {
      result = await this.consolidate(bookId, session, force, signal)
    } catch (error) {
      result = {
        sessionId: session.id,
        inputFingerprint: computeConsolidationFingerprint(session),
        status: 'failed',
        applied: 0,
        dropped: 0,
        error: errorText(error)
      }
    }
    if (result.status === 'failed' || result.status === 'partial') {
      this.deps.log('warn', '记忆整合失败或未全部写入', JSON.stringify({
        bookId,
        sessionId: session.id,
        applied: result.applied,
        dropped: result.dropped,
        outcomes: result.outcomes,
        error: result.error
      }))
    }
    this.reportMemory(result)
  }

  /**
   * 分析后的记忆整合（设计 §2.5.3）：
   * - 同一输入指纹已完成则跳过；
   * - 一次整合模型调用，产出两侧计划；
   * - 每个文件在各自队列内二次校验并原子写入（动作 + 完成记录同批）；
   * - 单侧失败不影响另一侧，不回滚已成功写入。
   */
  private async consolidate(
    bookId: string,
    session: TranscriptSession,
    force: boolean,
    signal: AbortSignal,
    filterActions?: (action: RawConsolidationAction) => boolean
  ): Promise<TranscriptMemoryResult> {
    const store = this.deps.memoryStore
    const fingerprint = computeConsolidationFingerprint(session)
    if (!store) {
      return {
        sessionId: session.id,
        inputFingerprint: fingerprint,
        status: 'skipped',
        applied: 0,
        dropped: 0
      }
    }
    // 迟到的整合：书已被删除则丢弃，不在已删书上重建记忆文件
    if (this.deps.bookExists && !this.deps.bookExists(bookId)) {
      return {
        sessionId: session.id,
        inputFingerprint: fingerprint,
        status: 'failed',
        applied: 0,
        dropped: 0,
        error: '书籍已删除，本次记忆整合已丢弃'
      }
    }
    const errors: string[] = []
    const [bookLoaded, globalLoaded] = await Promise.all([store.load(bookId), store.load(null)])
    const bookOk = bookLoaded.ok
    const globalOk = globalLoaded.ok
    if (!bookLoaded.ok) errors.push(`书级记忆：${bookLoaded.error}`)
    if (!globalLoaded.ok) errors.push(`全局记忆：${globalLoaded.error}`)
    if (!bookOk && !globalOk) {
      return {
        sessionId: session.id,
        inputFingerprint: fingerprint,
        status: 'failed',
        applied: 0,
        dropped: 0,
        error: errors.join('；')
      }
    }
    const bookFile: MemoryFile = bookLoaded.ok
      ? bookLoaded.file
      : { schemaVersion: 1, revision: 0, scope: 'book', bookId, updatedAt: '', claims: [] }
    const globalFile: MemoryFile = globalLoaded.ok
      ? globalLoaded.file
      : { schemaVersion: 1, revision: 0, scope: 'global', bookId: null, updatedAt: '', claims: [] }

    const bookComplete = bookOk && isConsolidationComplete(bookFile, session.id, fingerprint)
    const globalComplete = globalOk && isConsolidationComplete(globalFile, session.id, fingerprint)
    if (!force && bookComplete && globalComplete) {
      return {
        sessionId: session.id,
        inputFingerprint: fingerprint,
        status: 'skipped',
        applied: 0,
        dropped: 0,
        outcomes: { book: 'already_complete', global: 'already_complete' }
      }
    }

    const run = await runConsolidation({
      bookId,
      session,
      bookMemory: bookFile,
      globalMemory: globalFile,
      callText: this.deps.callConsolidationText ?? this.deps.callText,
      signal,
      log: (level, message, context) =>
        this.deps.log(level, message, context ? JSON.stringify(context) : undefined)
    })
    if (run.skipped) {
      return { sessionId: session.id, inputFingerprint: fingerprint, status: 'skipped', applied: 0, dropped: 0 }
    }
    if (!run.ok || !run.prepared) {
      return {
        sessionId: session.id,
        inputFingerprint: fingerprint,
        status: 'failed',
        applied: 0,
        dropped: 0,
        error: run.error || '整合响应无法解析'
      }
    }

    let prepared = run.prepared
    let gated = 0
    if (filterActions) {
      prepared = {
        ...prepared,
        plans: prepared.plans.map((plan) => ({
          ...plan,
          actions: plan.actions.filter((action) => {
            const pass = filterActions(action)
            if (!pass) gated += 1
            return pass
          })
        }))
      }
    }

    const outcomes: NonNullable<TranscriptMemoryResult['outcomes']> = {}
    let applied = 0
    let dropped = prepared.dropped.length
    let failedScopes = 0
    const plans = new Map(prepared.plans.map((plan) => [plan.scope, plan]))
    for (const scope of ['book', 'global'] as const) {
      const writable = scope === 'book' ? bookOk : globalOk
      if (!writable) {
        outcomes[scope] = 'failed'
        failedScopes += 1
        continue
      }
      const complete = scope === 'book' ? bookComplete : globalComplete
      if (!force && complete) {
        outcomes[scope] = 'already_complete'
        continue
      }
      const plan = plans.get(scope)
      const applyPlan = plan && applyConsolidationPlan(plan, session, (level, message, context) =>
        this.deps.log(level, message, context ? JSON.stringify(context) : undefined)
      )
      let alreadyComplete = false
      let scopeRejected = false
      const result = await store.mutate(scope === 'book' ? bookId : null, (file) => {
        if (signal.aborted) throw new MemoryDomainError('storage_error', '记忆整合已取消')
        if (this.deps.bookExists && !this.deps.bookExists(bookId)) {
          throw new MemoryDomainError('not_found', '书籍已删除，本次记忆整合已丢弃')
        }
        const wasComplete = isConsolidationComplete(file, session.id, fingerprint)
        if (!force && wasComplete) {
          alreadyComplete = true
          return { file, skipWrite: true }
        }
        if (applyPlan) return applyPlan(file)
        if (prepared.dropped.length > 0) {
          scopeRejected = true
          return { file, skipWrite: true }
        }
        return {
          file: {
            ...file,
            consolidationReceipts: [
              ...(file.consolidationReceipts || []).filter(
                (item) => !(item.sessionId === session.id && item.inputFingerprint === fingerprint)
              ),
              { sessionId: session.id, inputFingerprint: fingerprint, result: 'no_actions', at: new Date().toISOString() }
            ]
          }
        }
      })
      if (result.ok) {
        applied += result.applied
        dropped += result.dropped.length
        if (scopeRejected || (result.applied === 0 && result.dropped.length > 0)) {
          outcomes[scope] = 'failed'
          failedScopes += 1
          errors.push(`${scope === 'book' ? '书级' : '全局'}整合动作未通过校验，本侧未记录完成`)
        } else {
          outcomes[scope] = alreadyComplete ? 'already_complete' : result.applied > 0 ? 'applied' : 'no_actions'
        }
      } else {
        outcomes[scope] = 'failed'
        failedScopes += 1
        errors.push(`写入${scope === 'book' ? '书级' : '全局'}记忆失败：${result.error}`)
      }
    }

    if (dropped > 0) errors.push(`${dropped} 条整合动作未通过校验`)
    const status: TranscriptMemoryResult['status'] =
      failedScopes >= 2 ? 'failed' : failedScopes === 1 || dropped > 0 ? 'partial' : 'done'
    return {
      sessionId: session.id,
      inputFingerprint: fingerprint,
      status,
      applied,
      dropped,
      ...(gated > 0 ? { gated } : {}),
      outcomes,
      ...(errors.length > 0 ? { error: errors.join('；') } : {})
    }
  }

  /** 读取记忆并生成注入段；任何失败都降级为空注入 + 可见 warning */
  private async loadMemorySection(
    bookId: string,
    session: TranscriptSession,
    contentHash?: string
  ): Promise<{ section: string; warning?: string }> {
    const store = this.deps.memoryStore
    if (!store) return { section: '' }
    try {
      let [bookMemory, globalMemory] = await Promise.all([store.load(bookId), store.load(null)])
      const warnings = [bookMemory, globalMemory]
        .map((result) => result.ok ? result.warning : result.error)
        .filter(Boolean)
      if (contentHash && (!this.deps.bookExists || this.deps.bookExists(bookId))) {
        const drift = await store.markEvidenceDrift(bookId, contentHash)
        if (!drift.ok && drift.error && bookMemory.ok && globalMemory.ok) warnings.push(drift.error)
        if (drift.changed > 0) {
          ;[bookMemory, globalMemory] = await Promise.all([store.load(bookId), store.load(null)])
        }
      }
      const result = buildMemoryInjectionSection({
        bookId,
        session,
        bookMemory: bookMemory.ok ? bookMemory.file : { schemaVersion: 1, revision: 0, scope: 'book', bookId, updatedAt: '', claims: [] },
        globalMemory: globalMemory.ok ? globalMemory.file : { schemaVersion: 1, revision: 0, scope: 'global', bookId: null, updatedAt: '', claims: [] }
      })
      return { section: result.section, warning: warnings.length ? warnings.join('；') : undefined }
    } catch (error) {
      return {
        section: '',
        warning: `记忆注入失败，本次继续分析：${errorText(error)}`
      }
    }
  }

  private emitProgress(bookId: string, sessionId: string, progress: number): void {
    const session = this.deps.transcript.getSession(bookId, sessionId)
    this.deps.emit({
      sessionId,
      revision: session?.revision || 0,
      status: 'running',
      progress
    })
  }
}

/**
 * 运行/失败/取消时保留的字段：
 * - lastSuccess：本次将被覆盖的上一份成功结果（failure 时仍可查看）；
 * - removedFindingIds：删除墓碑跨重新整理保留（D1，需用户显式恢复才复活）；
 * dismissedAt / clearedAt 不保留：新结果要重新可见。
 */
function carryOverAnalysis(previous?: TranscriptAnalysis): Partial<TranscriptAnalysis> {
  if (!previous) return {}
  const replaced =
    previous.status === 'done' && (previous.summary.trim() || previous.findings.length > 0)
      ? {
          summary: previous.summary,
          findings: previous.findings,
          generatedAt: previous.generatedAt || ''
        }
      : previous.lastSuccess
  return {
    ...(replaced ? { lastSuccess: replaced } : {}),
    ...(previous.removedFindingIds?.length
      ? { removedFindingIds: previous.removedFindingIds }
      : {})
  }
}

/** 按删除墓碑过滤（重新整理不复活被删条目） */
export function filterTombstones<T extends { id: string }>(
  findings: T[],
  removedIds?: string[]
): T[] {
  if (!removedIds?.length) return findings
  const removed = new Set(removedIds)
  return findings.filter((finding) => !removed.has(finding.id))
}

/**
 * finding id 必须跨整理稳定：删除墓碑、存笔记映射（finding-<id>）都靠它。
 * 用「类型 + 书文出处 + 文本」哈希，不能用时间戳，否则重新整理后 id 全变、墓碑失效。
 */
export function stableFindingId(
  text: string,
  kind: string,
  anchor?: { sentenceIndex: number; chapterKey: string }
): string {
  const payload = `${kind}|${anchor ? `${anchor.sentenceIndex}:${anchor.chapterKey}` : ''}|${text.trim()}`
  return `f-${createHash('sha1').update(payload).digest('hex').slice(0, 12)}`
}

function buildRanges(book: BookData, session: TranscriptSession): Range[] {
  const seen = new Set<number>()
  const ranges: Range[] = []
  for (const entry of session.navLog) {
    const chapter = book.chapters[entry.chapterIndex]
    if (!chapter || seen.has(entry.chapterIndex)) continue
    seen.add(entry.chapterIndex)
    ranges.push({
      chapterIndex: entry.chapterIndex,
      start: chapter.startIndex,
      end: Math.min(book.sentences.length, chapter.startIndex + chapter.sentenceCount)
    })
  }
  if (ranges.length === 0) {
    for (let index = 0; index < book.chapters.length; index++) {
      const chapter = book.chapters[index]
      ranges.push({
        chapterIndex: index,
        start: chapter.startIndex,
        end: Math.min(book.sentences.length, chapter.startIndex + chapter.sentenceCount)
      })
    }
  }
  return ranges
}

function buildReferenceText(book: BookData, ranges: Range[]): string {
  const blocks: string[] = []
  let used = 0
  for (const range of ranges) {
    const chapter = book.chapters[range.chapterIndex]
    const title = chapter?.title || `第${range.chapterIndex + 1}章`
    const lines: string[] = [`【第${range.chapterIndex + 1}章｜${title}｜章键 ${chapter ? chapterKey(chapter, range.chapterIndex) : ''}】`]
    for (let index = range.start; index < range.end && lines.length <= 160; index++) {
      const text = book.sentences[index] || ''
      if (!text) continue
      lines.push(`[${index}] ${text}`)
      used += text.length
      if (used > MAX_PROMPT_CHARS) break
    }
    blocks.push(lines.join('\n'))
    if (used > MAX_PROMPT_CHARS) break
  }
  return blocks.join('\n\n')
}

function buildSegmentMessages(reference: string, segments: TranscriptSegment[]): ChatMessage[] {
  const segmentLines = segments
    .map((segment) =>
      JSON.stringify({
        id: segment.id,
        time: segment.timeRange,
        chapter: segment.chapterTitle || '',
        text: resolveSegmentText(segment).slice(0, 500)
      })
    )
    .join('\n')
  return [
    {
      role: 'system',
      content:
        '你是中文朗读伴读助教。用户在朗读原文时夹带自己的评论、疑问或感叹。请逐段判断意图，并把朗读段对齐到参考原文。\n' +
        '只输出 JSON，不要代码块、不要解释。字段：\n' +
        '{"segments":[{"id":"段id","intent":"reading|comment|question|unknown","confidence":0到1,"cleanedText":"去掉口误/重复后的文本","anchorQuote":"朗读段对应的原文短句（评论段可空）"}]}\n' +
        '规则：1) 与原文高度相似的段判 reading；2) 用户自己的观点判 comment；3) 明确提问判 question；4) 不确定时 confidence 降低，不要臆造；5) anchorQuote 必须是参考原文中连续出现的一段，不得改写。'
    },
    {
      role: 'user',
      content: `参考原文（每行 [句索引] 原文）：\n${reference}\n\n待判断的转写段（JSON Lines）：\n${segmentLines}`
    }
  ]
}

/**
 * 小结输入：评论/提问优先且覆盖尾部，朗读段用剩余预算从尾部补。
 * 超预算时明确省略段数，避免长会话尾部的问题被静默丢弃。
 */
function buildSummaryMessages(
  session: TranscriptSession,
  analyzed: TranscriptSegment[],
  results: Map<string, SegmentResult>,
  memorySection = ''
): ChatMessage[] {
  const rows = analyzed
    .map((segment) => {
      const result = results.get(segment.id)
      const text = (result?.cleanedText || segment.rawText).slice(0, 500)
      if (!text) return null
      const intent = result?.intent || 'unknown'
      return { id: segment.id, intent, line: `[${segment.id}][${intent}] ${text}` }
    })
    .filter(
      (row): row is { id: string; intent: 'reading' | 'comment' | 'question' | 'unknown'; line: string } =>
        !!row
    )

  const picked = new Set<string>()
  let budget = 14_000
  const pick = (row: { id: string; line: string }) => {
    if (budget - row.line.length - 1 < 0) return false
    budget -= row.line.length + 1
    picked.add(row.id)
    return true
  }
  const isVoice = (intent: 'reading' | 'comment' | 'question' | 'unknown') =>
    intent === 'comment' || intent === 'question'
  // 评论/提问从尾部往前取（最近的问题优先），输出时仍按会话顺序
  for (const row of [...rows].reverse()) {
    if (isVoice(row.intent)) pick(row)
  }
  // 朗读段只用剩余预算，同样尾部优先
  for (const row of [...rows].reverse()) {
    if (!isVoice(row.intent)) pick(row)
  }
  const lines = rows.filter((row) => picked.has(row.id)).map((row) => row.line)
  const omitted = rows.length - picked.size
  if (omitted > 0) lines.unshift(`…（因长度限制省略 ${omitted} 段较早内容）…`)

  return [
    {
      role: 'system',
      content:
        '你是朗读伴读助教。基于用户朗读时说的话，写一段 150-300 字的中文小结，指出本次阅读的关注点与理解状态；并从评论/提问中提炼 1-4 条「发现」。\n' +
        '只输出 JSON：{"summary":"...","findings":[{"text":"发现（必须是用户自己的观点/困惑/问题，不要把原文复述当发现）","kind":"confusion|insight|question","anchorQuote":"对应原文短句，可空","segmentIds":["口述出处段id"]}]}\n' +
        '规则：1) 每条发现必须给 segmentIds，只能从上面标了 id 的 comment/question 段中选 1-3 个；' +
        '2) anchorQuote 只在能对应原文时给，不得改写原文；3) 长会话优先处理靠后的评论与提问，不要把省略掉的较早内容当成用户没说过。'
    },
    {
      role: 'user',
      content:
        `本次会话起始章：${session.startChapterKey}\n` +
        `转写内容（每行 [段id][意图] 文本）：\n${lines.join('\n')}` +
        (memorySection ? `\n\n${memorySection}` : '')
    }
  ]
}

function buildSegmentPatches(
  book: BookData,
  ranges: Range[],
  analyzed: TranscriptSegment[],
  results: Map<string, SegmentResult>
): Array<{ id: string; patch: Partial<TranscriptSegment> }> {
  const patches: Array<{ id: string; patch: Partial<TranscriptSegment> }> = []
  for (const segment of analyzed) {
    const result = results.get(segment.id)
    if (!result) continue
    const intent = result.intent || 'unknown'
    const confidence = clamp01(result.confidence ?? 0.5)
    const anchor = resolveAnchor(book, ranges, result.anchorQuote, segment.chapterIndex)
    const cleaned = result.cleanedText?.trim() || resolveSegmentText(segment)
    const correctedText =
      intent === 'reading' && anchor ? anchor.content : cleaned
    patches.push({
      id: segment.id,
      patch: {
        intent,
        intentConfidence: confidence,
        correctedText,
        anchor: anchor || 'pending',
        status: anchor && intent === 'reading' ? 'final' : 'corrected',
        error: undefined
      }
    })
  }
  return patches
}

interface OralSource {
  segmentIds: string[]
  timeRange: [number, number]
  chapterIndex?: number
  chapterKey?: string
  chapterTitle?: string
}

/** 口述出处：只接受同会话、已被判为 comment/question 的段 */
function resolveOralSource(
  segmentIds: string[] | undefined,
  analyzed: TranscriptSegment[],
  results: Map<string, SegmentResult>
): OralSource | undefined {
  if (!segmentIds || segmentIds.length === 0) return undefined
  const byId = new Map(analyzed.map((segment) => [segment.id, segment]))
  const valid: TranscriptSegment[] = []
  for (const id of [...new Set(segmentIds)]) {
    const segment = byId.get(id)
    if (!segment) continue
    const intent = results.get(id)?.intent
    if (intent !== 'comment' && intent !== 'question') continue
    valid.push(segment)
  }
  if (valid.length === 0) return undefined
  valid.sort((left, right) => left.timeRange[0] - right.timeRange[0])
  const first = valid[0]
  const last = valid[valid.length - 1]
  return {
    segmentIds: valid.map((segment) => segment.id),
    timeRange: [first.timeRange[0], last.timeRange[1]],
    chapterIndex: first.chapterIndex,
    chapterKey: first.chapterRef,
    chapterTitle: first.chapterTitle
  }
}

/**
 * 发现双出处（设计 §15）：
 * - 口述出处始终独立保留；
 * - 书文出处优先精确句位（先在本轮/录音所在章找），失败降级到章，再降到书；
 * - 旧发现缺字段时仍按 anchor 兼容。
 */
function buildFindings(
  book: BookData,
  ranges: Range[],
  findings: FindingResult[],
  ctx: { session: TranscriptSession; analyzed: TranscriptSegment[]; results: Map<string, SegmentResult> }
): TranscriptFinding[] {
  const built = findings.map((finding) => {
    const oral = resolveOralSource(finding.segmentIds, ctx.analyzed, ctx.results)
    const anchor = resolveAnchor(book, ranges, finding.anchorQuote, oral?.chapterIndex)
    const result: TranscriptFinding = {
      id: stableFindingId(finding.text, finding.kind, anchor),
      text: finding.text,
      kind: finding.kind,
      anchor
    }
    if (oral) {
      result.oralSource = {
        sessionId: ctx.session.id,
        segmentIds: oral.segmentIds,
        timeRange: oral.timeRange
      }
    }
    if (anchor) {
      result.textSource = {
        bookId: ctx.session.bookId,
        bookContentHash: ctx.session.bookContentHash,
        chapterKey: anchor.chapterKey,
        chapterTitle: book.chapters[anchor.chapterIndex]?.title,
        sentenceIndex: anchor.sentenceIndex,
        quote: anchor.quote
      }
    } else {
      result.textSource = {
        bookId: ctx.session.bookId,
        bookContentHash: ctx.session.bookContentHash,
        ...(oral?.chapterKey ? { chapterKey: oral.chapterKey } : {}),
        ...(oral?.chapterTitle ? { chapterTitle: oral.chapterTitle } : {})
      }
    }
    return result
  })
  // 同文本同出处的重复发现只保留一条（稳定 id 会撞）
  const seen = new Set<string>()
  return built.filter((finding) => {
    if (seen.has(finding.id)) return false
    seen.add(finding.id)
    return true
  })
}

export function resolveAnchor(
  book: BookData,
  ranges: Range[],
  quote?: string,
  preferredChapter?: number
): TranscriptAnchor | undefined {
  const normalized = normalizeQuote(quote)
  if (!normalized) return undefined
  const ordered = preferredChapter === undefined
    ? ranges
    : [...ranges].sort((left, right) =>
        left.chapterIndex === preferredChapter ? -1 : right.chapterIndex === preferredChapter ? 1 : 0
      )
  for (const range of ordered) {
    for (let index = range.start; index < range.end; index++) {
      const text = book.sentences[index] || ''
      if (normalizeQuote(text).includes(normalized)) {
        return anchorAt(book, range.chapterIndex, index, text)
      }
    }
  }
  // 模糊兜底：原文可能被 ASR 少量改写
  let best: { score: number; index: number; range: Range } | null = null
  for (const range of ordered) {
    for (let index = range.start; index < range.end; index++) {
      const score = similarity(quote || '', book.sentences[index] || '')
      if (!best || score > best.score) best = { score, index, range }
    }
  }
  if (best && best.score >= 0.62) {
    return anchorAt(book, best.range.chapterIndex, best.index, book.sentences[best.index] || '')
  }
  return undefined
}

function anchorAt(
  book: BookData,
  chapterIndex: number,
  sentenceIndex: number,
  content: string
): TranscriptAnchor {
  const chapter = book.chapters[chapterIndex]
  return {
    sentenceIndex,
    chapterIndex,
    chapterKey: chapter ? chapterKey(chapter, chapterIndex) : '',
    quote: (book.sentences[sentenceIndex] || content).slice(0, 120),
    content
  }
}

function normalizeSegmentResult(raw: Record<string, unknown>): SegmentResult {
  const intent = raw.intent
  return {
    id: String(raw.id),
    intent:
      intent === 'reading' || intent === 'comment' || intent === 'question' || intent === 'unknown'
        ? intent
        : 'unknown',
    confidence: typeof raw.confidence === 'number' ? clamp01(raw.confidence) : 0.5,
    cleanedText: typeof raw.cleanedText === 'string' ? raw.cleanedText : undefined,
    anchorQuote: typeof raw.anchorQuote === 'string' ? raw.anchorQuote : undefined
  }
}

function normalizeKind(value: unknown): 'confusion' | 'insight' | 'question' {
  return value === 'confusion' || value === 'question' || value === 'insight' ? value : 'insight'
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/** 宽松 JSON 解析：容忍代码块与前后解释文字 */
export function parseJson(raw: string): {
  segments?: Array<Record<string, unknown>>
  summary?: string
  findings?: Array<Record<string, unknown>>
} {
  const text = (raw || '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return {}
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
    return {
      segments: Array.isArray(parsed.segments)
        ? (parsed.segments as Array<Record<string, unknown>>)
        : undefined,
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      findings: Array.isArray(parsed.findings)
        ? (parsed.findings as Array<Record<string, unknown>>)
        : undefined
    }
  } catch {
    return {}
  }
}

function abortError(): Error {
  const error = new Error('分析已取消')
  error.name = 'AbortError'
  return error
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
