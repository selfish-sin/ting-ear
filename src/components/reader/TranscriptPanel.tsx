import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, Mic, MicOff, Pencil, RotateCcw, Sparkles, X } from 'lucide-react'
import type {
  TranscriptDiagnostics,
  TranscriptMemoryResult,
  TranscriptSession,
  TranscriptSessionSummary
} from '../../global'
import type { RecorderError } from '../../hooks/useRecorder'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import {
  computeTranscriptInputSignature,
  EDITED_TEXT_MAX,
  resolveSegmentText
} from '../../utils/transcriptText'

interface Props {
  session: TranscriptSession | null
  isRecording: boolean
  isStarting: boolean
  level: number
  elapsedMs: number
  deviceLabel: string
  recordingError: RecorderError | null
  engineName?: string
  engineReady?: boolean
  onToggle: () => void
  onJumpToSentence?: (sentenceIndex: number) => void
  activeSentenceIndex?: number | null
  /** 整理：skipMemory=true 表示只整理、不更新伴读记忆 */
  onRunAnalysis?: (options?: { skipMemory?: boolean }) => void
  /** 伴读记忆开关：关闭时不展示记忆相关选项 */
  memoryEnabled?: boolean
  /** 录音诊断计数（只读展示，用于排查漏句） */
  diagnostics?: TranscriptDiagnostics
  /** 关闭/重开结果区（落盘 dismissedAt） */
  onDismissAnalysis?: (dismissed: boolean) => void
  /** 删除单条整理结果（写墓碑，重新整理不复活） */
  onDeleteFinding?: (findingId: string) => void
  /** 清空本次整理结果 */
  onClearAnalysis?: () => void
  /** 清除删除墓碑（重新整理后才会重新出现） */
  onRestoreRemovedFindings?: () => void
  /** 带着这次口述去对话里提问 */
  onAskTranscript?: () => void
  onForceMemory?: () => void
  onCancelAnalysis?: () => void
  onPushFinding?: (findingId: string) => void
  onDeepDive?: (findingId: string) => void
  pushedFindingIds?: Set<string>
  onExport?: () => void
  exporting?: boolean
  analysisBusy?: boolean
  analysisError?: string
  /** 停录收尾阶段：界面显示进度并禁用重复操作（收尾只保存，不再有 analyzing） */
  wrapUpPhase?: 'idle' | 'stopping' | 'waiting_transcript'
  /** 本书录音历史（回听入口） */
  sessions?: TranscriptSessionSummary[]
  viewingHistory?: boolean
  viewSessionId?: string | null
  onSelectSession?: (sessionId: string) => void
  onCloseHistory?: () => void
  onRefreshSessions?: () => void
  /** 失败段重转（音频已被清理时不可用） */
  onRetrySegment?: (segmentId: string) => void
  onPlaySegment?: (segmentId: string) => void
  playingSegmentId?: string | null
  /** 最近一次记忆整合结果 */
  memoryResult?: TranscriptMemoryResult | null
  onRetryMemory?: () => void
  memoryRetryBusy?: boolean
  /** 记忆证据要求一次性聚焦的段 */
  focusSegmentId?: string | null
  focusRequestId?: number
  /**
   * 保存人工改稿。target 固定为发起编辑时的会话，切换录音后仍写回原会话；
   * text=null 表示清除人工稿（恢复识别稿）。
   */
  onSaveSegmentText?: (
    target: { bookId: string; sessionId: string; segmentId: string },
    text: string | null
  ) => Promise<boolean>
}

const STATUS_LABEL: Record<string, string> = {
  recorded: '已录音',
  transcribing: '转写中',
  transcribed: '已转写',
  failed: '转写失败',
  corrected: '已校对',
  final: '已完成'
}

const INTENT_LABEL: Record<string, string> = {
  reading: '朗读',
  comment: '评论',
  question: '提问',
  unknown: '未定'
}

function formatMs(value: number): string {
  const total = Math.max(0, Math.floor(value / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function formatHHmm(value: number): string {
  const date = new Date(value)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 历史列表徽标：不能只看 summary（清空过、失败过都要能区分） */
function historyBadge(item: TranscriptSessionSummary): { label: string; className: string } {
  if (item.analysisStatus === 'running') return { label: '整理中', className: 'text-primary' }
  if (item.analysisStatus === 'failed' || item.analysisStatus === 'cancelled') {
    return { label: '整理失败', className: 'text-amber-600 dark:text-amber-400' }
  }
  if (item.clearedAt) return { label: '已清空', className: 'text-fg-subtle' }
  if (item.hasAnalysis || item.summary) {
    return { label: '已整理', className: 'text-emerald-600 dark:text-emerald-400' }
  }
  return { label: '未整理', className: '' }
}

/** ISO 时间 → 「11月20日 14:32」；非法/缺失返回空串（旧数据不假装有时间） */
function formatMonthDayTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}月${date.getDate()}日 ${formatHHmm(date.getTime())}`
}

function segmentText(segment: TranscriptSession['segments'][number]): string {
  const resolved = resolveSegmentText(segment)
  if (resolved.trim()) return resolved
  if (segment.status === 'transcribing') return '转写中…'
  if (segment.status === 'failed') return segment.error || '转写失败'
  return '（无文本）'
}

export default function TranscriptPanel({
  session,
  isRecording,
  isStarting,
  level,
  elapsedMs,
  deviceLabel,
  recordingError,
  engineName,
  engineReady = true,
  onToggle,
  onJumpToSentence,
  activeSentenceIndex,
  onRunAnalysis,
  memoryEnabled = false,
  diagnostics,
  onDismissAnalysis,
  onDeleteFinding,
  onClearAnalysis,
  onRestoreRemovedFindings,
  onAskTranscript,
  onForceMemory,
  onCancelAnalysis,
  onPushFinding,
  onDeepDive,
  pushedFindingIds,
  onExport,
  exporting = false,
  analysisBusy = false,
  wrapUpPhase = 'idle',
  analysisError,
  sessions = [],
  viewingHistory = false,
  viewSessionId = null,
  onSelectSession,
  onCloseHistory,
  onRefreshSessions,
  onRetrySegment,
  onPlaySegment,
  playingSegmentId,
  memoryResult = null,
  onRetryMemory,
  memoryRetryBusy = false,
  focusSegmentId = null,
  focusRequestId,
  onSaveSegmentText
}: Props) {
  const segmentRefs = useRef(new Map<string, HTMLDivElement>())
  const [highlightId, setHighlightId] = useState<string | null>(null)
  useEffect(() => {
    if (!focusSegmentId) return
    setHighlightId(focusSegmentId)
    segmentRefs.current
      .get(focusSegmentId)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const timer = setTimeout(() => setHighlightId(null), 2200)
    return () => clearTimeout(timer)
  }, [focusSegmentId, focusRequestId])
  const bottomRef = useRef<HTMLDivElement>(null)
  const segmentCount = session?.segments.length ?? 0
  const [historyOpen, setHistoryOpen] = useState(false)

  useEffect(() => {
    if (!viewingHistory && !focusSegmentId) bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [focusSegmentId, segmentCount, viewingHistory])

  const formatTime = (value: number): string => {
    const date = new Date(value)
    return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(
      date.getMinutes()
    ).padStart(2, '0')}`
  }
  const durationOf = (item: TranscriptSessionSummary): string => {
    if (!item.endTime) return '—'
    return formatMs(Math.max(0, item.endTime - item.startTime))
  }

  const transcribing = session?.segments.filter((item) => item.status === 'transcribing').length ?? 0
  const failedSegments = session?.segments.filter((item) => item.status === 'failed').length ?? 0
  const wrappingUp = wrapUpPhase !== 'idle'
  const wrapUpLabel =
    wrapUpPhase === 'stopping'
      ? '正在收尾…'
      : wrapUpPhase === 'waiting_transcript'
        ? `等待转写完成${transcribing > 0 ? `（剩余 ${transcribing} 段）` : ''}…`
        : ''
  const [skipMemory, setSkipMemory] = useState(false)
  const analysisStatus = session?.analysis?.status
  const analysisLabel =
    analysisStatus === 'done'
      ? '重新整理'
      : analysisStatus === 'failed' || analysisStatus === 'cancelled'
        ? '重试整理'
        : '整理这次录音'

  // === 整理结果区（默认收起；关闭状态落盘；删除单条写墓碑） ===
  const [resultOpen, setResultOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [clearConfirm, setClearConfirm] = useState(false)
  useEffect(() => {
    setResultOpen(false)
  }, [session?.id])
  const analysis = session?.analysis
  const fallback = analysis && analysis.status !== 'done' ? analysis.lastSuccess : undefined
  const shownSummary =
    analysis?.clearedAt
      ? ''
      : analysis?.status === 'done'
        ? analysis.summary
        : fallback?.summary || ''
  const shownFindings =
    analysis?.clearedAt
      ? []
      : analysis?.status === 'done'
        ? analysis.findings
        : fallback?.findings || []
  const shownGeneratedAt =
    analysis?.status === 'done' ? analysis.generatedAt : fallback?.generatedAt
  const dismissed = Boolean(analysis?.dismissedAt)
  const inputStale = Boolean(
    analysis?.inputFingerprint &&
      session &&
      analysis.inputFingerprint !== computeTranscriptInputSignature(session)
  )
  const hasResult = Boolean(
    analysis &&
      (analysis.summary ||
        analysis.findings.length ||
        fallback ||
        analysis.clearedAt ||
        analysis.dismissedAt)
  )
  const removedCount = analysis?.removedFindingIds?.length ?? 0
  const generatedLabel = shownGeneratedAt ? formatMonthDayTime(shownGeneratedAt) : ''
  const resultStatusLabel =
    analysis?.status === 'running'
      ? '整理中'
      : analysis?.status === 'failed'
        ? '整理失败'
        : analysis?.status === 'cancelled'
          ? '已取消'
          : analysis?.clearedAt
            ? '已清空'
            : ''

  // === 人工改稿：录音/收尾期间禁止编辑（保守策略），切换录音时确认草稿归属 ===
  const editingLocked = isRecording || wrappingUp
  const [edit, setEdit] = useState<{
    bookId: string
    sessionId: string
    segmentId: string
    original: string
    draft: string
  } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null)
  const [leaveSwitch, setLeaveSwitch] = useState(false)
  const editingSessionRef = useRef<string | null>(session?.id ?? null)

  useEffect(() => {
    const nextId = session?.id ?? null
    if (editingSessionRef.current === nextId) return
    editingSessionRef.current = nextId
    if (edit && edit.sessionId !== nextId) setLeaveSwitch(true)
  }, [edit, session?.id])

  const beginEdit = (segment: TranscriptSession['segments'][number]) => {
    if (!session || editingLocked || !onSaveSegmentText) return
    setEditError(null)
    setEdit({
      bookId: session.bookId,
      sessionId: session.id,
      segmentId: segment.id,
      original: resolveSegmentText(segment),
      draft: segment.editedText ?? ''
    })
  }

  /** text 为空 = 清除人工稿；target 缺省用当前编辑态（切换录音后仍写回原会话） */
  const saveEdit = async (text: string, target = edit): Promise<boolean> => {
    if (!target || !onSaveSegmentText) return false
    if (text.length > EDITED_TEXT_MAX) {
      setEditError(`人工稿最多 ${EDITED_TEXT_MAX} 字，当前 ${text.length} 字`)
      return false
    }
    setSavingEdit(true)
    setEditError(null)
    try {
      const ok = await onSaveSegmentText(
        { bookId: target.bookId, sessionId: target.sessionId, segmentId: target.segmentId },
        text.trim() ? text : null
      )
      if (!ok) {
        setEditError('保存失败，内容已保留，请重试')
        return false
      }
      setEdit(null)
      setLeaveSwitch(false)
      setRestoreTarget(null)
      return true
    } finally {
      setSavingEdit(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {viewingHistory && (
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-line bg-surface-muted/60 px-3 py-1.5 text-[10px] text-fg-subtle">
          <span className="truncate">正在回听历史录音</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onCloseHistory}
            className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg transition-colors hover:bg-surface"
          >
            返回实时
          </button>
        </div>
      )}
      <div className="flex-shrink-0 border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggle}
            disabled={isStarting || wrappingUp || viewingHistory || analysisBusy || memoryRetryBusy}
            className={`flex h-9 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-medium text-white transition-colors disabled:opacity-60 ${
              isRecording ? 'bg-red-500 hover:bg-red-600' : 'bg-primary hover:bg-primary/90'
            }`}
          >
            {wrappingUp || isStarting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isRecording ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
            {wrappingUp
              ? wrapUpLabel
              : isStarting
                ? '启动中…'
                : isRecording
                  ? `停止朗读（${formatMs(elapsedMs)}）`
                  : '开始朗读'}
          </button>
        </div>
        <div className="mt-2 flex items-center gap-2 text-[10px] text-fg-subtle">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              wrappingUp
                ? 'animate-pulse bg-primary'
                : isRecording
                  ? 'animate-pulse bg-red-500'
                  : 'bg-fg-subtle/40'
            }`}
          />
          <span className="truncate">
            {wrappingUp ? wrapUpLabel : isRecording ? deviceLabel || '正在录音' : '未录音'}
          </span>
          <span className="flex-1" />
          <span className="truncate">{engineName ? `引擎：${engineName}` : '引擎：未选择'}</span>
        </div>
        {isRecording && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-100"
              style={{ width: `${Math.min(100, level * 500)}%` }}
            />
          </div>
        )}
        {!engineReady && (
          <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-amber-600 dark:text-amber-400">
            当前转写引擎未配置：云端引擎需填 API Key，本地引擎需填模型目录（设置 → 模型 → 语音识别）。
          </div>
        )}
        {recordingError && (
          <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-red-600 dark:text-red-400">
            {recordingError.message}
          </div>
        )}
        <div className="mt-2 flex items-center gap-2 text-[10px]">
          <button
            type="button"
            onClick={() => {
              setHistoryOpen((open) => !open)
              onRefreshSessions?.()
            }}
            className="rounded border border-line px-1.5 py-0.5 text-fg-subtle transition-colors hover:bg-surface"
          >
            本书录音（{sessions.length}）
          </button>
          {viewingHistory && <span className="text-primary">历史回听中</span>}
        </div>
        {historyOpen && (
          <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
            {sessions.length === 0 ? (
              <p className="px-1 py-1.5 text-[10px] text-fg-subtle">本书还没有录音</p>
            ) : (
              sessions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectSession?.(item.id)
                    setHistoryOpen(false)
                  }}
                  className={`w-full rounded-lg border px-2 py-1.5 text-left text-[10px] transition-colors ${
                    viewSessionId === item.id
                      ? 'border-primary/50 bg-primary/10'
                      : 'border-line/70 hover:border-primary/40 hover:bg-primary/5'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-fg-subtle">
                    <span className="tabular-nums">{formatTime(item.startTime)}</span>
                    <span>{durationOf(item)}</span>
                    <span>{item.segmentCount} 段</span>
                    <span className="flex-1" />
                    {(() => {
                      const badge = historyBadge(item)
                      return <span className={badge.className}>{badge.label}</span>
                    })()}
                  </div>
                  <div className="mt-0.5 truncate text-fg">
                    {item.clearedAt ? '（结果已清空）' : item.summary || '（无小结）'}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {!session || session.segments.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[11px] leading-relaxed text-fg-subtle">
            <Mic className="h-6 w-6 opacity-40" />
            <p>选中章节后点「开始朗读」，对着电脑读原文，夹带自己的评论或提问。</p>
            <p>停录后会自动区分朗读/评论、对齐原文并生成发现。</p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {session.segments.map((segment, segmentIndex) => {
              const anchored = segment.anchor && segment.anchor !== 'pending' ? segment.anchor : null
              const active = anchored && activeSentenceIndex === anchored.sentenceIndex
              return (
                <div
                  key={segment.id}
                  ref={(node) => {
                    if (node) segmentRefs.current.set(segment.id, node)
                    else segmentRefs.current.delete(segment.id)
                  }}
                  role={anchored ? 'button' : undefined}
                  tabIndex={anchored ? 0 : undefined}
                  onClick={() => {
                    if (anchored) onJumpToSentence?.(anchored.sentenceIndex)
                  }}
                  onKeyDown={(event) => {
                    if (!anchored) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onJumpToSentence?.(anchored.sentenceIndex)
                    }
                  }}
                  className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    active || highlightId === segment.id
                      ? 'border-primary/50 bg-primary/10'
                      : 'border-line/70 bg-surface/60'
                  } ${
                    anchored ? 'hover:border-primary/40 hover:bg-primary/5' : 'cursor-default'
                  }`}
                  title={anchored ? '跳到原文对应句' : '停录分析后可跳回原文'}
                >
                  <div className="flex items-center gap-1.5 text-[10px] text-fg-subtle">
                    <span className="tabular-nums">{formatMs(segment.timeRange[0])}</span>
                    {segment.chapterTitle && <span className="truncate">{segment.chapterTitle}</span>}
                    <span className="flex-1" />
                    {segment.intent && (
                      <span className="rounded bg-surface-muted px-1 py-px">
                        {INTENT_LABEL[segment.intent] || segment.intent}
                      </span>
                    )}
                    {segment.shortSpeech && (
                      <span
                        className="rounded bg-amber-500/10 px-1 py-px text-amber-600 dark:text-amber-400"
                        title="这段有声时长很短（<800ms），识别结果可能不完整"
                      >
                        短语音
                      </span>
                    )}
                    {segment.editedText?.trim() && (
                      <span
                        className="rounded bg-primary/10 px-1 py-px text-primary"
                        title={
                          segment.editedAt
                            ? `人工改稿，最后保存于 ${formatHHmm(segment.editedAt)}`
                            : '人工改稿'
                        }
                      >
                        人工稿
                        {segment.editedAt ? ` · 已修改 ${formatHHmm(segment.editedAt)}` : ''}
                      </span>
                    )}
                    <span
                      className={
                        segment.status === 'failed'
                          ? 'text-red-500'
                          : segment.status === 'transcribing'
                            ? 'text-primary'
                            : segment.status === 'corrected' || segment.status === 'final'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : ''
                      }
                    >
                      {STATUS_LABEL[segment.status] || segment.status}
                    </span>
                  </div>
                  {edit?.segmentId === segment.id ? (
                    <div className="mt-1" onClick={(event) => event.stopPropagation()}>
                      <textarea
                        autoFocus
                        value={edit.draft}
                        aria-label={`第 ${segmentIndex + 1} 段人工改稿`}
                        onChange={(event) => {
                          setEdit({ ...edit, draft: event.target.value })
                          if (editError) setEditError(null)
                        }}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing) return
                          if (event.key === 'Escape') {
                            event.stopPropagation()
                            setEdit(null)
                            setEditError(null)
                          } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault()
                            void saveEdit(edit.draft)
                          }
                        }}
                        rows={Math.min(10, Math.max(3, edit.draft.split('\n').length + 1))}
                        className="w-full resize-y rounded border border-primary/40 bg-surface px-2 py-1 text-xs leading-relaxed text-fg outline-none focus:border-primary"
                      />
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-fg-subtle">
                        <span className="tabular-nums">
                          {edit.draft.length}/{EDITED_TEXT_MAX}
                        </span>
                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void saveEdit(edit.draft)}
                          className="inline-flex items-center gap-1 rounded border border-primary/40 px-1.5 py-0.5 text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          {savingEdit ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => {
                            setEdit(null)
                            setEditError(null)
                          }}
                          className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 transition-colors hover:bg-surface disabled:opacity-50"
                        >
                          <X className="h-3 w-3" />
                          取消
                        </button>
                        {segment.editedText?.trim() && (
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => setRestoreTarget(segment.id)}
                            className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 transition-colors hover:bg-surface disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            恢复识别稿
                          </button>
                        )}
                        <span className="flex-1" />
                        <span>Ctrl+Enter 保存 · Esc 取消</span>
                      </div>
                      {!edit.draft.trim() && (
                        <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                          留空保存会清除人工稿，显示回退到识别稿（或模型清洗稿）。
                        </p>
                      )}
                      {editError && (
                        <p className="mt-1 text-[10px] text-red-500">{editError}</p>
                      )}
                    </div>
                  ) : (
                    <div
                      className={`mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed ${
                        resolveSegmentText(segment).trim() ? 'text-fg' : 'text-fg-subtle'
                      }`}
                    >
                      {segmentText(segment)}
                    </div>
                  )}
                  {onSaveSegmentText && (
                    <button
                      type="button"
                      disabled={editingLocked || savingEdit || edit?.segmentId === segment.id}
                      title={
                        editingLocked
                          ? '录音或收尾中不能编辑，请先停止录音'
                          : '用键盘微调这段转写（不会影响识别稿）'
                      }
                      onClick={(event) => {
                        event.stopPropagation()
                        beginEdit(segment)
                      }}
                      className="mr-2 mt-1.5 inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface disabled:opacity-50"
                    >
                      <Pencil className="h-3 w-3" />
                      编辑
                    </button>
                  )}
                  {onPlaySegment && (
                    <button
                      type="button"
                      disabled={isRecording || wrappingUp}
                      onClick={(event) => {
                        event.stopPropagation()
                        onPlaySegment(segment.id)
                      }}
                      className="mr-2 mt-1.5 rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface disabled:opacity-50"
                    >
                      {playingSegmentId === segment.id ? '停止回听' : '回听本段'}
                    </button>
                  )}
                  {segment.status === 'failed' && onRetrySegment && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        onRetrySegment(segment.id)
                      }}
                      className="mt-1.5 rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface"
                    >
                      重转
                    </button>
                  )}
                </div>
              )
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      <div className="flex-shrink-0 border-t border-line px-3 py-2">
        {memoryResult && (
          <div className="mb-1.5 rounded-lg border border-line/70 bg-surface-muted/50 px-2 py-1.5 text-[10px] leading-relaxed text-fg-subtle">
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate">
                {memoryResult.status === 'failed'
                  ? `记忆整合失败：${memoryResult.error || '未知错误'}`
                  : memoryResult.status === 'partial'
                    ? `记忆部分更新（${memoryResult.applied} 条）：${memoryResult.error || '部分写入失败'}`
                    : memoryResult.status === 'skipped'
                      ? '记忆已是最新，本次未重复整合'
                      : memoryResult.applied > 0
                        ? `已更新认知记忆 ${memoryResult.applied} 条`
                        : '本轮无需更新认知记忆'}
              </span>
              {(memoryResult.status === 'failed' || memoryResult.outcomes?.book === 'failed' || memoryResult.outcomes?.global === 'failed') &&
                onRetryMemory && (
                  <button
                    type="button"
                    onClick={onRetryMemory}
                    disabled={memoryRetryBusy}
                    className="rounded border border-line px-1.5 py-0.5 transition-colors hover:bg-surface"
                  >
                    {memoryRetryBusy ? '补记忆中…' : '重试'}
                  </button>
                )}
            </div>
          </div>
        )}
        {transcribing > 0 && (
          <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-fg-subtle">
            <Loader2 className="h-3 w-3 animate-spin" />
            正在转写 {transcribing} 段…
          </div>
        )}
        {failedSegments > 0 && (
          <div className="mb-1.5 text-[10px] text-red-500">
            转写失败 {failedSegments} 段，可在对应段点「重转」重试
          </div>
        )}
        {diagnostics && (diagnostics.keptSegments > 0 || diagnostics.droppedShortSegments > 0) && (
          <details className="mb-1.5 rounded-lg border border-line/60 bg-surface-muted/40 px-2 py-1.5 text-[10px] leading-relaxed text-fg-subtle">
            <summary className="cursor-pointer">录音诊断（本场）</summary>
            <div className="mt-1 grid grid-cols-2 gap-x-2">
              <span>语音起点 {diagnostics.detectedSpeechStarts}</span>
              <span>已保留段 {diagnostics.keptSegments}</span>
              <span>过短丢弃 {diagnostics.droppedShortSegments}</span>
              <span>有声约 {Math.round(diagnostics.voicedMsTotal / 1000)} 秒</span>
              <span>上传尝试 {diagnostics.uploadAttempts}</span>
              <span>重试段 {diagnostics.retriedUploads}</span>
              <span>最终失败 {diagnostics.uploadFailures}</span>
              <span>空文本 {diagnostics.emptyTextSegments}</span>
            </div>
            <p className="mt-1">只记数字，不记正文与音频；用于排查漏句与丢段。</p>
          </details>
        )}
        {analysisError && (
          <div className="mb-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[10px] text-red-600 dark:text-red-400">
            {analysisError}
          </div>
        )}
        {session && !isRecording && (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => onRunAnalysis?.({ skipMemory })}
              disabled={!onRunAnalysis || analysisBusy || session.segments.length === 0}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/15 disabled:opacity-50"
            >
              {analysisBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {analysisBusy ? '整理中…' : analysisLabel}
            </button>
            {analysisBusy && onCancelAnalysis && (
              <button
                type="button"
                onClick={onCancelAnalysis}
                className="rounded-xl border border-line px-3 py-2 text-xs text-fg-muted hover:bg-surface-muted"
              >
                取消
              </button>
            )}
          </div>
        )}
        {session && !isRecording && memoryEnabled && !analysisBusy && (
          <label className="mt-1.5 flex items-start gap-1.5 text-[10px] leading-relaxed text-fg-subtle">
            <input
              type="checkbox"
              checked={skipMemory}
              onChange={(event) => setSkipMemory(event.target.checked)}
              className="mt-0.5"
            />
            <span>
              只整理，不更新伴读记忆
              {skipMemory
                ? ''
                : '（默认会同时更新本书记忆，额外 1 次模型调用；跨书知识由 LLM Wiki 负责）'}
            </span>
          </label>
        )}
        {session && !isRecording && onForceMemory && (
          <button
            type="button"
            onClick={onForceMemory}
            disabled={analysisBusy || memoryRetryBusy || wrappingUp || session.segments.length === 0}
            className="mt-1.5 w-full rounded-xl border border-line px-3 py-1.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-muted disabled:opacity-50"
          >
            重新整理并强制更新本书记忆…
          </button>
        )}
        {session && !isRecording && onExport && (
          <button
            type="button"
            onClick={onExport}
            disabled={exporting}
            className="mt-1.5 w-full rounded-xl border border-line px-3 py-1.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-muted disabled:opacity-50"
          >
            {exporting ? '导出中…' : '导出 Markdown'}
          </button>
        )}
        {session && !isRecording && onAskTranscript && (
          <button
            type="button"
            onClick={onAskTranscript}
            disabled={session.segments.length === 0}
            className="mt-1.5 w-full rounded-xl border border-line px-3 py-1.5 text-[11px] text-primary transition-colors hover:bg-surface-muted disabled:opacity-50"
          >
            问这次口述…
          </button>
        )}
        {session && hasResult && (
          <div className="mt-2 rounded-lg border border-line/70 bg-surface-muted/40 px-2.5 py-2 text-[11px] leading-relaxed text-fg">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-expanded={resultOpen && !dismissed}
                aria-controls="transcript-result"
                onClick={() => setResultOpen((open) => !open)}
                className="min-w-0 flex-1 truncate text-left font-medium text-fg-subtle hover:text-fg"
              >
                整理结果
                {shownFindings.length > 0 ? `（${shownFindings.length} 条）` : ''}
                {generatedLabel ? ` · ${generatedLabel}` : ''}
                {resultStatusLabel ? ` · ${resultStatusLabel}` : ''}
                {inputStale ? ' · 转写已修改' : ''}
              </button>
              {dismissed ? (
                <button
                  type="button"
                  onClick={() => onDismissAnalysis?.(false)}
                  className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg transition-colors hover:bg-surface"
                >
                  查看
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setResultOpen((open) => !open)}
                    className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface"
                  >
                    {resultOpen ? '收起' : '展开'}
                  </button>
                  {onDismissAnalysis && (
                    <button
                      type="button"
                      onClick={() => onDismissAnalysis(true)}
                      className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface"
                    >
                      关闭
                    </button>
                  )}
                </>
              )}
            </div>
            {dismissed ? (
              <p className="mt-1 text-[10px] text-fg-subtle">
                结果已关闭，内容仍保存在这次录音里；点「查看」重新打开。
              </p>
            ) : resultOpen ? (
              <div id="transcript-result" className="mt-1.5 max-h-64 overflow-y-auto">
                {inputStale && (
                  <p className="mb-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                    转写已修改，可重新整理；当前结果基于 {generatedLabel || '修改前'} 的版本。
                  </p>
                )}
                {analysis?.status === 'running' && (
                  <p className="mb-1.5 text-[10px] text-primary">
                    正在整理…
                    {fallback ? '上次成功结果仍可查看' : ''}
                  </p>
                )}
                {(analysis?.status === 'failed' || analysis?.status === 'cancelled') && (
                  <p className="mb-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                    {analysis.status === 'failed'
                      ? `本次整理失败：${analysis.error || '未知错误'}`
                      : '本次整理已取消'}
                    {fallback ? '；下面是上一次成功结果' : ''}
                  </p>
                )}
                {analysis?.clearedAt && !shownSummary && shownFindings.length === 0 && (
                  <p className="text-[10px] text-fg-subtle">
                    本次结果已清空（生成时间与删除记录仍保留）。
                  </p>
                )}
                {shownSummary && <div className="whitespace-pre-wrap">{shownSummary}</div>}
                {shownFindings.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {shownFindings.map((finding) => (
                      <div
                        key={finding.id}
                        className="rounded-md border border-line/60 bg-surface/70 px-2 py-1.5"
                      >
                        <div className="mb-0.5 flex items-center gap-1 text-[9px] text-fg-subtle">
                          <span className="rounded bg-surface-muted px-1 py-px">
                            {finding.kind === 'confusion'
                              ? '困惑'
                              : finding.kind === 'question'
                                ? '问题'
                                : '洞见'}
                          </span>
                          {finding.oralSource && (
                            <span className="truncate">
                              口述 {formatMs(finding.oralSource.timeRange[0])}
                            </span>
                          )}
                          {finding.textSource?.sentenceIndex !== undefined ? (
                            <span className="truncate">
                              书文 第 {finding.textSource.sentenceIndex + 1} 句
                            </span>
                          ) : finding.textSource ? (
                            <span className="truncate">
                              书文 {finding.textSource.chapterTitle || '未定位到句'}
                            </span>
                          ) : finding.anchor ? (
                            <span className="truncate">已锚定原文</span>
                          ) : null}
                        </div>
                        <div className="text-[11px] leading-relaxed text-fg">{finding.text}</div>
                        {onPushFinding && (
                          <button
                            type="button"
                            disabled={
                              (!finding.anchor && !finding.oralSource) ||
                              pushedFindingIds?.has(finding.id)
                            }
                            onClick={() => onPushFinding(finding.id)}
                            className="mt-1 text-[10px] text-primary hover:underline disabled:text-fg-subtle disabled:no-underline"
                          >
                            {pushedFindingIds?.has(finding.id) ? '已存为笔记' : '存为笔记'}
                          </button>
                        )}
                        {onDeepDive && (
                          <button
                            type="button"
                            onClick={() => onDeepDive(finding.id)}
                            className="ml-2 mt-1 text-[10px] text-primary hover:underline"
                          >
                            深挖
                          </button>
                        )}
                        {onDeleteFinding && !fallback && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(finding.id)}
                            className="ml-2 mt-1 text-[10px] text-fg-subtle hover:text-red-500"
                          >
                            删除
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {removedCount > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-fg-subtle">
                    <span>已删除 {removedCount} 条（重新整理不会恢复）</span>
                    {onRestoreRemovedFindings && (
                      <button
                        type="button"
                        onClick={onRestoreRemovedFindings}
                        className="text-primary hover:underline"
                      >
                        恢复已删条目
                      </button>
                    )}
                  </div>
                )}
                {analysis?.status === 'done' &&
                  (shownSummary || shownFindings.length > 0) &&
                  onClearAnalysis && (
                    <button
                      type="button"
                      onClick={() => setClearConfirm(true)}
                      className="mt-2 rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface"
                    >
                      清空本次结果
                    </button>
                  )}
                {analysis?.error && analysis.status === 'done' && (
                  <div className="mt-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                    {analysis.error}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这条整理结果"
        description="只影响本次整理结果：不会删除本书记忆与已存笔记。删除后即使重新整理也不会恢复（需显式「恢复已删条目」）。"
        confirmLabel="删除"
        danger
        onConfirm={() => {
          const findingId = deleteTarget
          setDeleteTarget(null)
          if (findingId) onDeleteFinding?.(findingId)
        }}
        onCancel={() => setDeleteTarget(null)}
      />
      <ConfirmDialog
        open={clearConfirm}
        title="清空本次整理结果"
        description="将清除本次小结与全部条目，保留生成时间与已删除记录；已存笔记与本书记忆不受影响。"
        confirmLabel="清空"
        danger
        onConfirm={() => {
          setClearConfirm(false)
          onClearAnalysis?.()
        }}
        onCancel={() => setClearConfirm(false)}
      />
      <ConfirmDialog
        open={leaveSwitch && !!edit}
        title="有未保存的人工改稿"
        description="已切换到其它录音。可以把修改保存到原录音，或放弃本次输入。"
        confirmLabel={savingEdit ? '保存中…' : '保存到原录音'}
        cancelLabel="放弃修改"
        onConfirm={() => {
          if (edit) void saveEdit(edit.draft)
        }}
        onCancel={() => {
          setLeaveSwitch(false)
          setEdit(null)
          setEditError(null)
        }}
      />
      <ConfirmDialog
        open={!!restoreTarget}
        title="恢复为识别稿"
        description="将清除这段的人工改稿，显示回退到识别稿（或模型清洗稿）。识别稿、音频与分析结果都不受影响。"
        confirmLabel="恢复识别稿"
        danger
        onConfirm={() => {
          const target = edit
          setRestoreTarget(null)
          if (target) void saveEdit('', target)
        }}
        onCancel={() => setRestoreTarget(null)}
      />
    </div>
  )
}
