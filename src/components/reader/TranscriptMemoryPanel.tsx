import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  MemoryClaim,
  MemoryClaimKind,
  MemoryClaimStatus,
  MemoryFile,
  MemoryMutationResult,
  ToastItem
} from '../../global'

const KIND_LABEL: Record<MemoryClaimKind, string> = {
  understanding: '理解',
  confusion: '困惑',
  stance: '立场',
  question: '问题'
}

const STATUS_LABEL: Record<MemoryClaim['status'], string> = {
  active: '现役',
  needs_review: '待复核',
  superseded: '已被修正',
  retracted: '已撤回',
  resolved: '已解决'
}

interface TextEvidence {
  bookId: string
  chapterKey?: string
  chapterTitle?: string
  quote?: string
}

interface OralEvidence {
  bookId: string
  sessionId: string
  segmentIds: string[]
}

interface Props {
  /** 当前书；null 时只能查看全局 */
  bookId: string | null
  bookTitle?: string
  /** 变化时重新拉取（分析完成、手动编辑后） */
  refreshToken?: number
  showToast?: (type: ToastItem['type'], message: string, duration?: number) => void
  /** 书文证据：命中 quote 跳句，否则由调用方退到章 */
  onOpenTextEvidence?: (evidence: TextEvidence) => void
  /** 口述证据：打开对应历史会话并聚焦段 */
  onOpenOralEvidence?: (evidence: OralEvidence) => void
}

interface LoadedFiles {
  book: MemoryFile | null
  global: MemoryFile | null
}

function groupClaims(claims: MemoryClaim[]): {
  gaps: MemoryClaim[]
  active: MemoryClaim[]
  review: MemoryClaim[]
  retired: MemoryClaim[]
} {
  const active = claims.filter((claim) => claim.status === 'active')
  return {
    gaps: active.filter((claim) => claim.kind === 'confusion' || claim.kind === 'question'),
    active: active.filter((claim) => claim.kind !== 'confusion' && claim.kind !== 'question'),
    review: claims.filter((claim) => claim.status === 'needs_review'),
    retired: claims.filter(
      (claim) =>
        claim.status === 'superseded' ||
        claim.status === 'retracted' ||
        claim.status === 'resolved'
    )
  }
}

function ConfidenceDots({ value }: { value: number }): ReactElement {
  const level = value >= 0.7 ? 3 : value >= 0.5 ? 2 : 1
  return (
    <span className="inline-flex items-center gap-0.5" title={`置信度 ${value.toFixed(2)}`}>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className={`h-1 w-1 rounded-full ${index < level ? 'bg-primary/70' : 'bg-line'}`}
        />
      ))}
    </span>
  )
}

export function TranscriptMemoryPanel({
  bookId,
  bookTitle,
  refreshToken = 0,
  showToast,
  onOpenTextEvidence,
  onOpenOralEvidence
}: Props): ReactElement {
  const [scope, setScope] = useState<'book' | 'global'>(bookId ? 'book' : 'global')
  const [files, setFiles] = useState<LoadedFiles>({ book: null, global: null })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [expandedRetired, setExpandedRetired] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [statusMenuId, setStatusMenuId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setWarning('')
    try {
      const [bookResult, globalResult] = await Promise.all([
        bookId ? window.api.transcriptMemoryGet(bookId) : Promise.resolve(null),
        window.api.transcriptMemoryGet(null)
      ])
      const warnings: string[] = []
      let bookFile: MemoryFile | null = null
      let globalFile: MemoryFile | null = null
      if (bookResult) {
        if (bookResult.success) {
          bookFile = bookResult.file
          if (bookResult.warning) warnings.push(bookResult.warning)
        } else {
          setError(bookResult.error)
        }
      }
      if (globalResult.success) {
        globalFile = globalResult.file
        if (globalResult.warning) warnings.push(globalResult.warning)
      } else if (!bookResult || bookResult.success) {
        setError(globalResult.error)
      }
      setFiles({ book: bookFile, global: globalFile })
      if (warnings.length > 0) setWarning(warnings.join('；'))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      showToast?.('error', `读取记忆失败：${message}`)
    } finally {
      setLoading(false)
    }
  }, [bookId, showToast])

  useEffect(() => {
    void load()
  }, [load, refreshToken])

  /** 写操作统一收口：失败可见、成功重拉文件，避免本地状态与磁盘漂移 */
  const runMutation = useCallback(
    async (label: string, action: () => Promise<MemoryMutationResult>): Promise<boolean> => {
      try {
        const result = await action()
        if (!result.success) {
          showToast?.('error', `${label}失败：${result.error}`)
          return false
        }
        if (result.warning) showToast?.('warning', result.warning)
        else showToast?.('success', `${label}已保存`)
        await load()
        return true
      } catch (cause) {
        showToast?.(
          'error',
          `${label}失败：${cause instanceof Error ? cause.message : String(cause)}`
        )
        return false
      }
    },
    [load, showToast]
  )

  useEffect(() => {
    // 换书时回到本书视图；无书（全库页）时只能看跨书
    setScope(bookId ? 'book' : 'global')
  }, [bookId])

  const scopeBookId = scope === 'book' ? bookId : null
  const currentFile = scope === 'book' ? files.book : files.global
  const groups = useMemo(() => groupClaims(currentFile?.claims || []), [currentFile])
  const retiredCount = groups.retired.length

  const focusClaim = useCallback((claimId: string) => {
    // 前驱可能在「已退役」折叠区：先展开，等一帧渲染后再滚动
    setExpandedRetired(true)
    setTimeout(() => {
      rowRefs.current.get(claimId)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
  }, [])

  const renderEvidence = (claim: MemoryClaim): ReactElement[] => {
    const items: JSX.Element[] = []
    claim.evidence.slice(0, 3).forEach((evidence, index) => {
      const sourceBook = evidence.bookId
      const textLabel = evidence.chapterTitle || evidence.chapterKey || '书文'
      items.push(
        <button
          key={`text-${index}`}
          type="button"
          onClick={() =>
            onOpenTextEvidence?.({
              bookId: sourceBook,
              chapterKey: evidence.chapterKey,
              chapterTitle: evidence.chapterTitle,
              quote: evidence.quote
            })
          }
          className="rounded border border-line/70 px-1 py-px text-[9px] text-fg-subtle transition-colors hover:border-primary/40 hover:text-primary"
          title={evidence.quote || '定位原文'}
        >
          书文 · {textLabel}
        </button>
      )
      items.push(
        <button
          key={`oral-${index}`}
          type="button"
          onClick={() =>
            onOpenOralEvidence?.({
              bookId: sourceBook,
              sessionId: evidence.sessionId,
              segmentIds: evidence.segmentIds
            })
          }
          className="rounded border border-line/70 px-1 py-px text-[9px] text-fg-subtle transition-colors hover:border-primary/40 hover:text-primary"
          title="打开录音会话并定位到该段"
        >
          口述 · {evidence.segmentIds.length} 段
        </button>
      )
    })
    return items
  }

  const renderClaim = (claim: MemoryClaim): ReactElement => (
    <div
      key={claim.id}
      ref={(node) => {
        if (node) rowRefs.current.set(claim.id, node)
        else rowRefs.current.delete(claim.id)
      }}
      className="rounded-lg border border-line/60 bg-surface/70 px-2 py-1.5"
    >
      <div className="mb-0.5 flex flex-wrap items-center gap-1 text-[9px] text-fg-subtle">
        <span className="rounded bg-surface-muted px-1 py-px">{KIND_LABEL[claim.kind]}</span>
        <span
          className={
            claim.status === 'needs_review' ? 'text-amber-500/90' : 'text-fg-subtle'
          }
        >
          {STATUS_LABEL[claim.status]}
        </span>
        <ConfidenceDots value={claim.confidence} />
        {claim.userEdited && <span title="用户编辑过">✎</span>}
        {claim.origin === 'model_inferred' && (
          <span className="text-fg-subtle/80" title="模型推断，未经用户确认">
            推断
          </span>
        )}
      </div>
      <div className="text-[11px] leading-relaxed text-fg">{claim.text}</div>
      {claim.predecessor && (
        <button
          type="button"
          onClick={() => focusClaim(claim.predecessor as string)}
          className="mt-0.5 text-[9px] text-fg-subtle hover:text-primary"
        >
          ↳ 承接自更早的判断
        </button>
      )}
      <div className="mt-1 flex flex-wrap gap-1">{renderEvidence(claim)}</div>
      {editingId === claim.id ? (
        <div className="mt-1">
          <textarea
            value={editText}
            onChange={(event) => setEditText(event.target.value)}
            maxLength={500}
            rows={2}
            className="w-full resize-none rounded border border-line bg-surface px-1.5 py-1 text-[11px] text-fg outline-none focus:border-primary/50"
          />
          <div className="mt-1 flex gap-1 text-[9px]">
            <button
              type="button"
              onClick={() =>
                void runMutation('编辑', () =>
                  window.api.transcriptMemoryUpdate(scopeBookId, claim.id, editText)
                ).then((ok) => {
                  if (ok) setEditingId(null)
                })
              }
              className="rounded border border-primary/40 px-1.5 py-0.5 text-primary hover:bg-primary/10"
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className="rounded border border-line px-1.5 py-0.5 text-fg-subtle hover:bg-surface-muted"
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-1 text-[9px]">
          <button
            type="button"
            onClick={() => {
              setEditingId(claim.id)
              setEditText(claim.text)
              setStatusMenuId(null)
            }}
            className="text-fg-subtle hover:text-primary"
          >
            编辑
          </button>
          <button
            type="button"
            onClick={() => setStatusMenuId(statusMenuId === claim.id ? null : claim.id)}
            className="text-fg-subtle hover:text-primary"
          >
            状态
          </button>
          {confirmDeleteId === claim.id ? (
            <>
              <button
                type="button"
                onClick={() =>
                  void runMutation('删除', () =>
                    window.api.transcriptMemoryDelete(scopeBookId, claim.id)
                  ).then(() => setConfirmDeleteId(null))
                }
                className="text-red-500 hover:underline"
              >
                确认删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="text-fg-subtle hover:text-fg"
              >
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDeleteId(claim.id)}
              className="text-fg-subtle hover:text-primary"
            >
              删除
            </button>
          )}
          <button
            type="button"
            onClick={() => setMergeSourceId(mergeSourceId === claim.id ? null : claim.id)}
            className="text-fg-subtle hover:text-primary"
          >
            合并到…
          </button>
        </div>
      )}
      {statusMenuId === claim.id && (
        <div className="mt-1 flex flex-wrap gap-1">
          {(['active', 'needs_review', 'resolved', 'retracted', 'superseded'] as MemoryClaimStatus[])
            .filter((status) => status !== claim.status)
            .filter(
              (status) =>
                status !== 'resolved' || claim.kind === 'confusion' || claim.kind === 'question'
            )
            .map((status) => (
              <button
                key={status}
                type="button"
                onClick={() =>
                  void runMutation('改状态', () =>
                    window.api.transcriptMemoryChangeStatus(scopeBookId, claim.id, status)
                  ).then(() => setStatusMenuId(null))
                }
                className="rounded border border-line px-1 py-px text-[9px] text-fg-subtle hover:border-primary/40 hover:text-primary"
              >
                改为{STATUS_LABEL[status]}
              </button>
            ))}
        </div>
      )}
      {mergeSourceId && mergeSourceId !== claim.id && (
        <button
          type="button"
          onClick={() =>
            void runMutation('合并', () =>
              window.api.transcriptMemoryMerge(scopeBookId, claim.id, mergeSourceId)
            ).then(() => setMergeSourceId(null))
          }
          className="mt-1 rounded border border-primary/40 px-1.5 py-0.5 text-[9px] text-primary hover:bg-primary/10"
        >
          保留这条，合并「{mergeSourceId.slice(-6)}」
        </button>
      )}
    </div>
  )

  const empty = !currentFile || currentFile.claims.length === 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
        <button
          type="button"
          disabled={!bookId}
          onClick={() => setScope('book')}
          className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
            scope === 'book' ? 'bg-surface-muted text-fg' : 'text-fg-subtle hover:text-fg'
          } disabled:opacity-40`}
        >
          本书{bookTitle ? `·${bookTitle.slice(0, 6)}` : ''}
        </button>
        <button
          type="button"
          onClick={() => setScope('global')}
          className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
            scope === 'global' ? 'bg-surface-muted text-fg' : 'text-fg-subtle hover:text-fg'
          }`}
        >
          跨书
        </button>
        <span className="ml-auto text-[9px] text-fg-subtle">
          {currentFile ? `${currentFile.claims.length} 条 · r${currentFile.revision}` : ''}
        </span>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-line px-1.5 py-0.5 text-[9px] text-fg-subtle hover:bg-surface-muted"
        >
          刷新
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading && <div className="py-6 text-center text-[10px] text-fg-subtle">读取中…</div>}
        {!loading && error && (
          <div className="rounded-lg border border-line/70 bg-surface-muted/40 px-2 py-2 text-[10px] text-fg-subtle">
            读取记忆失败：{error}
            <button
              type="button"
              onClick={() => void load()}
              className="ml-1 text-primary hover:underline"
            >
              重试
            </button>
          </div>
        )}
        {!loading && warning && (
          <div className="mb-1.5 rounded-lg border border-line/70 bg-surface-muted/40 px-2 py-1.5 text-[9px] text-fg-subtle">
            {warning}
          </div>
        )}
        {mergeSourceId && (
          <div className="mb-1.5 flex items-center justify-between rounded-lg border border-primary/30 bg-primary/5 px-2 py-1 text-[9px] text-primary">
            <span>选择要保留的条目，另一条会并入它</span>
            <button type="button" onClick={() => setMergeSourceId(null)}>
              取消
            </button>
          </div>
        )}
        {!loading && !error && empty && (
          <div className="px-1 py-6 text-center text-[10px] leading-relaxed text-fg-subtle">
            还没有认知记忆。
            <br />
            开启「伴读记忆」后，停录分析会自动提炼你的理解与疑问。
          </div>
        )}

        {groups.gaps.length > 0 && (
          <div className="mb-2">
            <div className="mb-1 text-[9px] font-medium text-fg-subtle">
              理解缺口（还没解决的困惑/问题）
            </div>
            <div className="space-y-1.5">{groups.gaps.map(renderClaim)}</div>
          </div>
        )}

        {groups.active.length > 0 && (
          <div className="mb-2">
            <div className="mb-1 text-[9px] font-medium text-fg-subtle">当前认知</div>
            <div className="space-y-1.5">{groups.active.map(renderClaim)}</div>
          </div>
        )}

        {groups.review.length > 0 && (
          <div className="mb-2">
            <div className="mb-1 text-[9px] font-medium text-fg-subtle">
              待复核（前提变化后需要你确认）
            </div>
            <div className="space-y-1.5">{groups.review.map(renderClaim)}</div>
          </div>
        )}

        {retiredCount > 0 && (
          <div className="mb-2">
            <button
              type="button"
              onClick={() => setExpandedRetired((value) => !value)}
              className="mb-1 text-[9px] font-medium text-fg-subtle hover:text-fg"
            >
              {expandedRetired ? '▾' : '▸'} 已退役（{retiredCount}）
            </button>
            {expandedRetired && (
              <div className="space-y-1.5 opacity-80">{groups.retired.map(renderClaim)}</div>
            )}
          </div>
        )}

        {!loading && !error && !empty && currentFile && currentFile.consolidationReceipts?.length ? (
          <div className="px-1 py-2 text-[9px] text-fg-subtle/70">
            最近整合：{currentFile.consolidationReceipts[currentFile.consolidationReceipts.length - 1].at.slice(0, 16).replace('T', ' ')}
          </div>
        ) : null}
      </div>

      <div className="flex-shrink-0 border-t border-line px-2 py-1 text-[9px] leading-relaxed text-fg-subtle/80">
        记忆来自你的口述，可能过时；以书文与你当前判断为准。
      </div>
    </div>
  )
}
