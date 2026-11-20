import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { AppSelect } from '../ui/AppSelect'
import type {
  MemoryClaim,
  MemoryClaimKind,
  MemoryClaimStatus,
  MemoryFile,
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
  /** 书文证据：只定位来源章，quote 属于口述 */
  onOpenTextEvidence?: (evidence: TextEvidence) => void
  /** 口述证据：打开对应历史会话并聚焦段 */
  onOpenOralEvidence?: (evidence: OralEvidence) => void
  /** 带上当前范围的记忆去对话里提问（book=本书，global=不分书的全局记忆）；claimIds 限单条 */
  onAskMemory?: (scope: 'book' | 'global', claimIds?: string[]) => void
  /** 外部要求定位某条记忆（回答里的 [K1] 回跳） */
  focusClaimRequest?: {
    claimId: string
    scope: 'book' | 'global'
    requestId: number
  } | null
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
  onOpenOralEvidence,
  onAskMemory,
  focusClaimRequest = null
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
  const [confirmClearBook, setConfirmClearBook] = useState(false)
  const [keepEditedOnClear, setKeepEditedOnClear] = useState(true)
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<MemoryClaimStatus | 'all'>('all')
  const [chapterFilter, setChapterFilter] = useState<string | null>(null)
  const [mutationBusy, setMutationBusy] = useState(false)
  const mutationRef = useRef(false)
  const loadRequestRef = useRef(0)
  const bookIdRef = useRef(bookId)
  bookIdRef.current = bookId
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const load = useCallback(async () => {
    const request = ++loadRequestRef.current
    if (bookId !== bookIdRef.current) return
    setLoading(true)
    setError('')
    setWarning('')
    try {
      const [bookResult, globalResult] = await Promise.all([
        bookId ? window.api.transcriptMemoryGet(bookId) : Promise.resolve(null),
        window.api.transcriptMemoryGet(null)
      ])
      if (request !== loadRequestRef.current || bookId !== bookIdRef.current) return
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
      if (request !== loadRequestRef.current || bookId !== bookIdRef.current) return
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      showToast?.('error', `读取记忆失败：${message}`)
    } finally {
      if (request === loadRequestRef.current && bookId === bookIdRef.current) setLoading(false)
    }
  }, [bookId, showToast])

  useEffect(() => {
    void load()
    return () => { loadRequestRef.current += 1 }
  }, [load, refreshToken])

  /** 写操作统一收口：失败可见、成功重拉文件，避免本地状态与磁盘漂移 */
  const runMutation = useCallback(
    async (
      label: string,
      action: () => Promise<{ success: boolean; warning?: string; error?: string }>,
      successMessage?: string
    ): Promise<boolean> => {
      if (mutationRef.current) return false
      mutationRef.current = true
      setMutationBusy(true)
      const sourceBookId = bookId
      try {
        const result = await action()
        if (!result.success) {
          showToast?.('error', `${label}失败：${result.error}`)
          return false
        }
        if (result.warning) showToast?.('warning', result.warning)
        else showToast?.('success', successMessage || `${label}已保存`)
        if (bookIdRef.current === sourceBookId) await load()
        return true
      } catch (cause) {
        showToast?.(
          'error',
          `${label}失败：${cause instanceof Error ? cause.message : String(cause)}`
        )
        return false
      } finally {
        mutationRef.current = false
        setMutationBusy(false)
      }
    },
    [bookId, load, showToast]
  )

  useEffect(() => {
    // 换书时回到本书视图；无书（全库页）时只能看跨书
    setScope(bookId ? 'book' : 'global')
  }, [bookId])

  const scopeBookId = scope === 'book' ? bookId : null
  const currentFile = scope === 'book' ? (files.book?.bookId === bookId ? files.book : null) : files.global
  const groups = useMemo(() => groupClaims((currentFile?.claims || [])
    .filter((claim) => statusFilter === 'all' || claim.status === statusFilter)
    .filter((claim) => chapterFilter === null || (claim.chapterKey || '') === chapterFilter)),
  [chapterFilter, currentFile, statusFilter])
  const gapChapters = useMemo(() => {
    const chapters = new Map<string, { title: string; count: number }>()
    for (const claim of currentFile?.claims || []) {
      if (claim.status !== 'needs_review' &&
        !(claim.status === 'active' && (claim.kind === 'confusion' || claim.kind === 'question'))) continue
      const key = claim.chapterKey || ''
      const entry = chapters.get(key) || {
        title: claim.evidence.find((evidence) => evidence.chapterKey === key)?.chapterTitle ||
          key || (scope === 'book' ? '未分章' : '跨书 / 一般倾向'),
        count: 0
      }
      entry.count += 1
      chapters.set(key, entry)
    }
    return chapters
  }, [currentFile, scope])
  const retiredCount = groups.retired.length
  useEffect(() => {
    setEditingId(null)
    setStatusMenuId(null)
    setConfirmDeleteId(null)
    setMergeSourceId(null)
    setStatusFilter('all')
    setChapterFilter(null)
  }, [bookId, scope])

  const focusClaim = useCallback((claimId: string) => {
    // 前驱可能在「已退役」折叠区：先展开，等一帧渲染后再滚动
    setExpandedRetired(true)
    setStatusFilter('all')
    setChapterFilter(null)
    setTimeout(() => {
      rowRefs.current.get(claimId)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
  }, [])

  // 回答 [K1] 回跳：先切到对应范围，再滚动到该条
  useEffect(() => {
    if (!focusClaimRequest) return
    if (focusClaimRequest.scope === 'book' && !bookId) return
    setScope(focusClaimRequest.scope === 'book' ? 'book' : 'global')
    const timer = setTimeout(() => focusClaim(focusClaimRequest.claimId), 80)
    return () => clearTimeout(timer)
  }, [bookId, focusClaim, focusClaimRequest])

  const renderEvolution = (claim: MemoryClaim): ReactElement | null => {
    const claims = currentFile?.claims || []
    const byId = new Map(claims.map((item) => [item.id, item]))
    const chain: MemoryClaim[] = [claim]
    const visited = new Set([claim.id])
    let predecessor = claim.predecessor
    while (predecessor && !visited.has(predecessor)) {
      visited.add(predecessor)
      const previous = byId.get(predecessor)
      if (!previous) break
      chain.unshift(previous)
      predecessor = previous.predecessor
    }
    const successors = claims.filter((item) => item.predecessor === claim.id && !visited.has(item.id))
    chain.push(...successors)
    if (chain.length < 2) return null
    return (
      <details className="mt-1 text-[9px] text-fg-subtle">
        <summary className="cursor-pointer">理解演进（{chain.length}）</summary>
        <div className="mt-1 space-y-1 border-l border-line pl-2">
          {chain.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => focusClaim(item.id)}
              className={`block w-full text-left hover:text-primary ${item.id === claim.id ? 'text-primary' : ''}`}
            >
              {STATUS_LABEL[item.status]} · {item.text}
            </button>
          ))}
        </div>
      </details>
    )
  }

  const renderEvidence = (claim: MemoryClaim): ReactElement[] => {
    const items: JSX.Element[] = []
    claim.evidence.slice(0, 3).forEach((evidence, index) => {
      const sourceBook = evidence.bookId
      const chapterLabel = evidence.chapterTitle || evidence.chapterKey || ''
      // 跨书洞见的证据来自不同书：必须标出短 id，不能只显示「第一章」
      const crossBook = sourceBook !== bookId
      const bookLabel = crossBook ? `书 ${sourceBook.slice(0, 6)}` : ''
      const textLabel = [bookLabel, chapterLabel].filter(Boolean).join(' · ') || '书文'
      items.push(
        <button
          key={`text-${index}`}
          type="button"
          onClick={() =>
            onOpenTextEvidence?.({
              bookId: sourceBook,
              chapterKey: evidence.chapterKey,
              chapterTitle: evidence.chapterTitle,
            })
          }
          className="rounded border border-line/70 px-1 py-px text-[9px] text-fg-subtle transition-colors hover:border-primary/40 hover:text-primary"
          title="打开来源章；口述引文请到录音原段核对"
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
          口述 · {bookLabel ? `${bookLabel} · ` : ''}
          {evidence.segmentIds.length} 段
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
        <span title={claim.userEdited ? '已人工编辑' : undefined}>
          {claim.origin === 'user_stated'
            ? `用户陈述${claim.userEdited ? ' · 已编辑' : ''}`
            : claim.userEdited ? '模型推断 · 已人工背书' : '模型推断'}
        </span>
      </div>
      <div className="text-[11px] leading-relaxed text-fg">{claim.text}</div>
      {renderEvolution(claim)}
      <div className="mt-1 flex flex-wrap gap-1">{renderEvidence(claim)}</div>
      {claim.evidence.some((evidence) => evidence.possiblyStale) && (
        <div className="mt-1 text-[9px] text-amber-600">正文已变化，出处可能漂移</div>
      )}
      {claim.evidence.some((evidence) => evidence.quoteSource === 'corrected') && (
        <div className="mt-1 text-[9px] text-fg-subtle">口述引文含校对文本</div>
      )}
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
          <button
            type="button"
            onClick={() => setConfirmDeleteId(claim.id)}
            className="text-fg-subtle hover:text-primary"
          >
            删除
          </button>
          <button
            type="button"
            onClick={() => setMergeSourceId(mergeSourceId === claim.id ? null : claim.id)}
            className="text-fg-subtle hover:text-primary"
          >
            合并到…
          </button>
          {onAskMemory && scope === 'book' && (
            <button
              type="button"
              onClick={() => onAskMemory(scope, [claim.id])}
              className="text-primary hover:underline"
              title="只带这一条记忆去对话里提问"
            >
              问这条
            </button>
          )}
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
    <>
    <fieldset className="flex h-full min-h-0 min-w-0 flex-col" disabled={mutationBusy} aria-busy={mutationBusy}>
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
          title="后台做梦把多本书的综述与书的记忆整合成跨书洞见，主要供浏览了解，也可被回答引用"
          className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
            scope === 'global' ? 'bg-surface-muted text-fg' : 'text-fg-subtle hover:text-fg'
          }`}
        >
          跨书 · Dream
        </button>
        <span className="ml-auto text-[9px] text-fg-subtle">
          {currentFile ? `${currentFile.claims.length} 条 · r${currentFile.revision}` : ''}
        </span>
        {onAskMemory && scope === 'book' && (
          <button
            type="button"
            onClick={() => onAskMemory(scope)}
            className="rounded border border-line px-1.5 py-0.5 text-[9px] text-primary hover:bg-surface-muted"
            title="带上这一范围的记忆去对话里提问"
          >
            问这些
          </button>
        )}
        {bookId && scope === 'book' && currentFile && currentFile.claims.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmClearBook(true)}
            className="rounded border border-danger/25 px-1.5 py-0.5 text-[9px] text-danger hover:bg-danger/5"
            title="清空本书记忆，可保留你手动编辑过的条目"
          >
            清空
          </button>
        )}
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-line px-1.5 py-0.5 text-[9px] text-fg-subtle hover:bg-surface-muted"
        >
          刷新
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <AppSelect
          value={statusFilter}
          onChange={(value) => {
            setStatusFilter(value as MemoryClaimStatus | 'all')
            setExpandedRetired(true)
          }}
          options={[
            { value: 'all', label: '全部状态' },
            ...Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))
          ]}
        />
        {gapChapters.size > 0 && (
          <details className="my-2 text-[10px] text-fg-subtle">
            <summary className="cursor-pointer">按章节查看理解缺口（含待复核）</summary>
            <div className="mt-1 flex flex-wrap gap-1">
              {Array.from(gapChapters, ([key, entry]) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => {
                    setChapterFilter(key)
                    setStatusFilter('all')
                  }}
                  className="rounded border border-line px-1.5 py-0.5 hover:text-primary"
                >
                  {entry.title} · {entry.count}
                </button>
              ))}
            </div>
          </details>
        )}
        {chapterFilter !== null && (
          <button type="button" className="my-1 text-[10px] text-primary" onClick={() => setChapterFilter(null)}>
            返回全部章节
          </button>
        )}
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
            {scope === 'global' ? (
              <>
                还没有跨书洞见。
                <br />
                读过多本书后，后台做梦会把各书综述与书的记忆放在一起找共同主题与张力。
              </>
            ) : (
              <>
                还没有认知记忆。
                <br />
                开启「伴读记忆」后，停录分析会自动提炼你的理解与疑问。
              </>
            )}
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
    </fieldset>
    <ConfirmDialog
      open={confirmDeleteId !== null}
      title="删除这条认知记忆"
      description="将永久删除此条，并移除前提引用。后续演进节点会接回前驱，其它记忆条目会保留。"
      danger
      confirmLabel="删除"
      onConfirm={() => {
        const claimId = confirmDeleteId
        setConfirmDeleteId(null)
        if (claimId) void runMutation('删除', () => window.api.transcriptMemoryDelete(scopeBookId, claimId))
      }}
      onCancel={() => setConfirmDeleteId(null)}
    />
    <ConfirmDialog
      open={confirmClearBook}
      title="清空本书记忆？"
      description="会删除这本书的认知记忆；默认保留你手动编辑过的条目。书文、录音和跨书洞见不受影响。"
      danger
      confirmLabel="清空"
      checkboxLabel="保留人工编辑过的条目"
      checkboxChecked={keepEditedOnClear}
      onCheckboxChange={setKeepEditedOnClear}
      onConfirm={() => {
        setConfirmClearBook(false)
        if (!bookId) return
        void runMutation(
          '清空本书记忆',
          () => window.api.transcriptMemoryClearBook(bookId, keepEditedOnClear),
          '本书记忆已清空'
        )
      }}
      onCancel={() => setConfirmClearBook(false)}
    />
    </>
  )
}
