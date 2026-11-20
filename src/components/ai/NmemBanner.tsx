import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CloudOff, Database, Loader2, RefreshCw, Upload, X } from 'lucide-react'
import type { AiBookIngestStatus } from '../../global'
import { useBookStore } from '../../stores/bookStore'

interface NmemBannerProps {
  status: 'checking' | 'online' | 'offline'
  error?: string | null
  bookIngestStatus?: AiBookIngestStatus['status'] | 'checking'
  bookIngestError?: string | null
  /** 仅在用户主动点「同步本书」时为 true，自动后台 ingest 不显示远程进度条 */
  nmemManualSyncing?: boolean
  /** AI 未配置时本横幅让位（未配置提示由 AiChatPanel 顶栏下渲染），进行中进度条除外 */
  isConfigured?: boolean
  /** global：全库对话页字样；且书中同步类状态无意义，一律按「已就绪」抑制 */
  variant?: 'book' | 'global'
  onRetry: () => Promise<void>
  onSyncBook?: () => Promise<boolean>
}

interface VecProgress {
  bookId: string
  phase: 'chunking' | 'embedding' | 'saving' | 'done' | 'error'
  current: number
  total: number
  totalChunks: number
  skipped?: number
  error?: string
}

function formatEta(ms: number): string {
  const s = Math.ceil(ms / 1000)
  if (s < 60) return `约 ${s}s`
  const m = Math.floor(s / 60)
  return `约 ${m}m${s % 60 ? ` ${s % 60}s` : ''}`
}

/**
 * 知识库横幅（统一 nmem + 本地向量）：
 * - 服务离线且无本地向量 → 提示
 * - 本书未同步 → 同步本书按钮（同时触发 nmem + 本地向量）
 * - 同步中 / 本地向量化中 → 组合进度（真实进度条 + 不确定进度条 + ETA + 取消）
 * - 本地向量库已建立 → 全书检索本地可用，未同步提示不再打扰（失败提示除外）
 * 全部就绪时不显示。离线/未同步/失败/未知提示可 ✕ 关闭（切书或状态变化后恢复）。
 */
export default function NmemBanner({
  status,
  error,
  bookIngestStatus = 'none',
  bookIngestError = null,
  nmemManualSyncing = false,
  isConfigured = true,
  variant = 'book',
  onRetry,
  onSyncBook
}: NmemBannerProps) {
  // 全库页无「本书」概念：同步类状态（未同步/失败/远程未知）一律抑制，
  // 只保留 nmem 在线/离线/检查中的信号
  const effectiveBookStatus: NmemBannerProps['bookIngestStatus'] =
    variant === 'global' ? 'searchable' : bookIngestStatus
  const currentBookId = useBookStore((s) => s.currentBook?.id)
  const [vecProgress, setVecProgress] = useState<VecProgress | null>(null)
  const embedStartRef = useRef<number>(0)
  const [eta, setEta] = useState<string>('')
  /** 本书本地向量库是否已建立（全书检索可走本地，横幅不必再催同步） */
  const [vecExists, setVecExists] = useState(false)
  /** 用户 ✕ 关闭了未同步/失败提示（切书或状态变化时恢复显示） */
  const [dismissed, setDismissed] = useState(false)
  /** 上次建库只建成一部分：完成后仍要留一条可见提示，不能静默当作全部建立 */
  const [vecPartial, setVecPartial] = useState<{ skipped: number; missing: number } | null>(null)

  useEffect(() => {
    setDismissed(false)
    setVecPartial(null)
    if (!currentBookId) {
      setVecExists(false)
      return
    }
    let cancelled = false
    window.api
      ?.aiVecStatus?.(currentBookId)
      .then((s) => {
        if (!cancelled) setVecExists(Boolean(s?.exists))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [currentBookId])

  useEffect(() => {
    const unsub = window.api.onVecProgress((p) => {
      if (p.bookId !== currentBookId) return
      if (p.phase === 'done' || p.phase === 'error') {
        setVecProgress(null)
        setEta('')
        embedStartRef.current = 0
        // 完成 → 向量库已存在；出错 → 回查真实状态（可能此前已建成）
        if (p.phase === 'done') {
          setVecExists(true)
          // 部分完成：块被跳过，检索覆盖不到这些内容，必须留提示
          setVecPartial(
            p.skipped && p.skipped > 0
              ? { skipped: p.skipped, missing: p.skipped }
              : null
          )
        } else if (currentBookId) {
          window.api
            .aiVecStatus(currentBookId)
            .then((s) => setVecExists(Boolean(s?.exists)))
            .catch(() => undefined)
        }
      } else {
        // 新一轮建立开始：上一条「部分完成」提示作废
        setVecPartial(null)
        // embedding 阶段计算 ETA
        if (p.phase === 'embedding' && p.total > 0) {
          if (!embedStartRef.current) embedStartRef.current = Date.now()
          const elapsed = Date.now() - embedStartRef.current
          if (p.current > 0 && elapsed > 2000) {
            const remaining = (elapsed / p.current) * (p.total - p.current)
            setEta(formatEta(remaining))
          }
        } else {
          setEta('')
        }
        setVecProgress(p)
      }
    })
    return unsub
  }, [currentBookId])

  // 切书时重置 ETA
  useEffect(() => {
    embedStartRef.current = 0
    setEta('')
  }, [currentBookId])

  // 状态变化（如 none → failed，或重试后离线 → checking → 离线）时重新显示被 ✕ 关闭的提示
  useEffect(() => {
    setDismissed(false)
  }, [bookIngestStatus, status])

  const vecBuilding = vecProgress !== null
  const vecPct = vecProgress && vecProgress.total > 0
    ? Math.round((vecProgress.current / vecProgress.total) * 100)
    : 0
  // nmem 远程索引进度条只在用户「主动」同步时显示。
  // 自动后台 ingest（导入时 autoIngestBook / 探针 catchUp）虽会让 bookIngestStatus
  // 变 submitting/indexing，但不显示进度条——否则用户没点向量化按钮也会看到一个
  // 假加载界面，无法辨识是否真正向量化过。
  const nmemActive = nmemManualSyncing && (bookIngestStatus === 'submitting' || bookIngestStatus === 'indexing')

  const handleCancel = () => {
    if (currentBookId) void window.api.aiVecCancel(currentBookId)
  }

  // 部分完成提示：建库结束了但没建全，检索覆盖不到被跳过的块。
  // 只提醒一次（可 ✕ 关掉），不假装一切正常。
  if (!vecBuilding && !nmemActive && vecPartial) {
    return (
      <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-900/40 dark:bg-amber-950/20">
        <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1 leading-relaxed">
            本地知识库只建成一部分：{vecPartial.missing} 块因嵌入服务错误未入库，这些内容检索不到。
            可点 AI 助手头部的数据库按钮重建。
          </span>
          <button
            type="button"
            onClick={() => setVecPartial(null)}
            title="知道了"
            className="flex-shrink-0 rounded p-0.5 text-amber-700/70 hover:bg-amber-100 hover:text-amber-800 dark:text-amber-400/70 dark:hover:bg-amber-900/40 dark:hover:text-amber-300"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
    )
  }

  // 进行中优先显示：本地向量化（真实进度）+ nmem 远程索引（不确定进度）组合
  // 必须在 checking / 未配置 / offline / failed / none 之前——进度条永远不能被横幅优先级截胡。
  if (vecBuilding || nmemActive) {
    const phaseLabel = vecBuilding
      ? vecProgress.phase === 'chunking' ? '分块'
        : vecProgress.phase === 'saving' ? '保存向量'
        : '向量化'
      : null
    const chunkInfo = vecBuilding && vecProgress.totalChunks > 0
      ? vecProgress.phase === 'embedding'
        ? `${vecProgress.current}/${vecProgress.totalChunks} 块`
        : `共 ${vecProgress.totalChunks} 块`
      : ''

    return (
      <div className="border-b border-line bg-surface-muted px-3 py-2">
        {/* 本地向量化：真实进度条 */}
        {vecBuilding && (
          <div className={nmemActive ? 'mb-1.5' : ''}>
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin flex-shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                本地知识库 · {phaseLabel}
                {chunkInfo ? ` · ${chunkInfo}` : ''}
                {eta ? ` · ${eta}` : ''}
              </span>
              {vecProgress.total > 0 && (
                <span className="flex-shrink-0 font-medium text-primary">{vecPct}%</span>
              )}
              <button
                type="button"
                onClick={handleCancel}
                title="取消本地索引"
                className="flex-shrink-0 rounded p-0.5 text-fg-subtle hover:bg-line hover:text-fg-muted dark:hover:bg-surface-raised dark:hover:text-fg-subtle"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            {vecProgress.total > 0 && (
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-line">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-300"
                  style={{ width: `${vecPct}%` }}
                />
              </div>
            )}
          </div>
        )}
        {/* nmem 远程索引：不确定进度条 */}
        {nmemActive && (
          <div>
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              {!vecBuilding && <Loader2 className="h-3.5 w-3.5 animate-spin flex-shrink-0" />}
              <span className="min-w-0 flex-1">
                {bookIngestStatus === 'submitting' ? '正在上传到远程知识库…' : '远程知识库索引中…'}
              </span>
            </div>
            {!vecBuilding && (
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-line">
                <div className="h-full w-1/3 animate-pulse rounded-full bg-line-strong" />
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  // 未配置 AI：横幅优先级最高，其余提示一律让位（「请先配置 AI」由 AiChatPanel 渲染）
  if (!isConfigured) return null

  if (status === 'checking' || effectiveBookStatus === 'checking') {
    return (
      <div className="flex items-center gap-2 border-b border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted ">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在检查知识库…
      </div>
    )
  }

  // 同步失败优先级高于离线：同一时刻只显示最高优先级一条
  if (effectiveBookStatus === 'failed') {
    if (dismissed) return null
    return (
      <div className="flex items-center gap-2 border-b border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-200">
        <Database className="h-3.5 w-3.5 flex-shrink-0" />
        <span className="min-w-0 flex-1" title={bookIngestError || undefined}>
          本书同步失败{bookIngestError ? `：${bookIngestError}` : ''}，检索可能为空
        </span>
        {onSyncBook && (
          <button
            type="button"
            onClick={() => void onSyncBook()}
            className="inline-flex flex-shrink-0 items-center gap-1 font-medium hover:text-sky-700 dark:hover:text-sky-100"
          >
            <Upload className="h-3 w-3" />
            同步本书
          </button>
        )}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          title="关闭提示"
          className="flex-shrink-0 rounded p-0.5 text-sky-400 hover:bg-sky-100 hover:text-sky-700 dark:hover:bg-sky-900/40 dark:hover:text-sky-100"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  if (status === 'offline') {
    if (dismissed) return null
    return (
      <div
        className={`flex items-center gap-2 text-xs ${
          variant === 'global'
            ? 'mx-1 mt-2 rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-amber-900 shadow-soft dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200'
            : 'border-b border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200'
        }`}
      >
        <CloudOff className="h-3.5 w-3.5 flex-shrink-0" />
        <span className="min-w-0 flex-1" title={error || undefined}>
          {variant === 'global'
            ? '知识库未连接，仅用本地向量库检索（跨书召回降级）'
            : '知识库未连接，当前仅用本章正文 + 对话历史（无全书检索）'}
        </span>
        <button
          type="button"
          onClick={() => void onRetry()}
          className="inline-flex flex-shrink-0 items-center gap-1 font-medium hover:text-amber-700 dark:hover:text-amber-100"
        >
          <RefreshCw className="h-3 w-3" />
          重试
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          title="关闭提示"
          className="flex-shrink-0 rounded p-0.5 text-amber-400 hover:bg-amber-100 hover:text-amber-700 dark:hover:bg-amber-900/40 dark:hover:text-amber-100"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  // 服务在线，但本书未入库 / 远程核对不上
  if (effectiveBookStatus === 'none' || effectiveBookStatus === 'unknown') {
    // 本地向量库已建成 → 全书检索本地可用，不再催同步
    if (vecExists) return null
    if (dismissed) return null
    return (
      <div className="flex items-center gap-2 border-b border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-200">
        <Database className="h-3.5 w-3.5 flex-shrink-0" />
        <span className="min-w-0 flex-1" title={bookIngestError || undefined}>
          {bookIngestStatus === 'unknown'
            ? '远程知识库状态未知（该书源可能已被删除），重新同步可恢复全书检索'
            : '本书尚未同步到知识库，全书检索会返回 0 条；可先同步，或依赖本章正文作答'}
        </span>
        {onSyncBook && (
          <button
            type="button"
            onClick={() => void onSyncBook()}
            className="inline-flex flex-shrink-0 items-center gap-1 font-medium hover:text-sky-700 dark:hover:text-sky-100"
          >
            <Upload className="h-3 w-3" />
            同步本书
          </button>
        )}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          title="关闭提示"
          className="flex-shrink-0 rounded p-0.5 text-sky-400 hover:bg-sky-100 hover:text-sky-700 dark:hover:bg-sky-900/40 dark:hover:text-sky-100"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  return null
}
