import { useEffect, useRef, useState } from 'react'
import { Loader2, Mic, MicOff, Sparkles } from 'lucide-react'
import type {
  TranscriptMemoryResult,
  TranscriptSession,
  TranscriptSessionSummary
} from '../../global'
import type { RecorderError } from '../../hooks/useRecorder'
import { resolveSegmentText } from '../../utils/transcriptText'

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
  onRunAnalysis?: () => void
  onForceMemory?: () => void
  onCancelAnalysis?: () => void
  onPushFinding?: (findingId: string) => void
  onDeepDive?: (findingId: string) => void
  pushedFindingIds?: Set<string>
  onExport?: () => void
  exporting?: boolean
  analysisBusy?: boolean
  analysisError?: string
  /** 停录收尾阶段：界面显示进度并禁用重复操作 */
  wrapUpPhase?: 'idle' | 'stopping' | 'waiting_transcript' | 'analyzing'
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
  focusRequestId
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
  const wrappingUp = wrapUpPhase !== 'idle'
  const wrapUpLabel =
    wrapUpPhase === 'stopping'
      ? '正在收尾…'
      : wrapUpPhase === 'waiting_transcript'
        ? `等待转写完成${transcribing > 0 ? `（剩余 ${transcribing} 段）` : ''}…`
        : wrapUpPhase === 'analyzing'
          ? '正在分析…'
          : ''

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
            当前转写引擎未配置 API Key。请到「设置 → 模型 → 语音识别」填写后再录音。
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
                    {item.summary ? (
                      <span className="text-emerald-600 dark:text-emerald-400">已分析</span>
                    ) : (
                      <span>未分析</span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-fg">{item.summary || '（无小结）'}</div>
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
            {session.segments.map((segment) => {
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
                  <div
                    className={`mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed ${
                      resolveSegmentText(segment).trim() ? 'text-fg' : 'text-fg-subtle'
                    }`}
                  >
                    {segmentText(segment)}
                  </div>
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
        {memoryResult && !viewingHistory && (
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
        {analysisError && (
          <div className="mb-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[10px] text-red-600 dark:text-red-400">
            {analysisError}
          </div>
        )}
        {session && !isRecording && (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={onRunAnalysis}
              disabled={!onRunAnalysis || analysisBusy || viewingHistory || session.segments.length === 0}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/15 disabled:opacity-50"
            >
              {analysisBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {analysisBusy ? '分析中…' : session.analysis?.status === 'done' ? '重新分析' : '停录分析'}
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
        {session && !isRecording && !viewingHistory && onForceMemory && (
          <button
            type="button"
            onClick={onForceMemory}
            disabled={analysisBusy || memoryRetryBusy || wrappingUp || session.segments.length === 0}
            className="mt-1.5 w-full rounded-xl border border-line px-3 py-1.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-muted disabled:opacity-50"
          >
            重新分析并整合记忆…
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
        {session &&
          session.analysis?.status === 'done' &&
          (session.analysis.summary || session.analysis.findings.length > 0) && (
          <div className="mt-2 rounded-lg border border-line/70 bg-surface-muted/40 px-2.5 py-2 text-[11px] leading-relaxed text-fg">
            <div className="mb-1 font-medium text-fg-subtle">本次发现</div>
            {session.analysis.summary}
            {session.analysis.findings.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {session.analysis.findings.map((finding) => (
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
                  </div>
                ))}
              </div>
            )}
            {session.analysis.error && (
              <div className="mt-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                {session.analysis.error}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
