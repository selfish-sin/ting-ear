import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { useBookStore } from '../../stores/bookStore'

/**
 * 本地向量库状态条（书内 AI 侧栏）。
 *
 * 远程 nmem 知识库已停用：本组件只负责展示**本地向量库**的建立进度与部分完成提示；
 * 远程在线/离线、同步本书、远程索引进度等入口一律不再呈现（主进程能力保留，仅去 UI）。
 *
 * - 建立中：真实进度条 + ETA + 取消（分块/向量化/保存）
 * - 部分完成：留一条可关闭提示，说明哪些块检索不到
 * - 其余状态：不显示
 */
interface NmemBannerProps {
  /** 保留同名以兼容调用方，但不再用于渲染判断 */
  bookIngestStatus?: string | null
  /** AI 未配置时让位（未配置提示由 AiChatPanel 顶栏下渲染） */
  isConfigured?: boolean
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

export default function NmemBanner({
  isConfigured = true
}: NmemBannerProps) {
  const currentBookId = useBookStore((s) => s.currentBook?.id)
  const [vecProgress, setVecProgress] = useState<VecProgress | null>(null)
  const embedStartRef = useRef<number>(0)
  const [eta, setEta] = useState<string>('')
  const [vecPartial, setVecPartial] = useState<{ skipped: number; missing: number } | null>(null)

  useEffect(() => {
    setVecPartial(null)
  }, [currentBookId])

  useEffect(() => {
    const unsub = window.api.onVecProgress((p) => {
      if (p.bookId !== currentBookId) return
      if (p.phase === 'done' || p.phase === 'error') {
        setVecProgress(null)
        setEta('')
        embedStartRef.current = 0
        if (p.phase === 'done') {
          setVecPartial(
            p.skipped && p.skipped > 0
              ? { skipped: p.skipped, missing: p.skipped }
              : null
          )
        }
      } else {
        setVecPartial(null)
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

  useEffect(() => {
    embedStartRef.current = 0
    setEta('')
  }, [currentBookId])

  const vecBuilding = vecProgress !== null
  const vecPct = vecProgress && vecProgress.total > 0
    ? Math.round((vecProgress.current / vecProgress.total) * 100)
    : 0

  const handleCancel = () => {
    if (currentBookId) void window.api.aiVecCancel(currentBookId)
  }

  if (!vecBuilding && vecPartial) {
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

  if (vecBuilding && isConfigured) {
    const phaseLabel = vecProgress.phase === 'chunking'
      ? '分块'
      : vecProgress.phase === 'saving'
        ? '保存向量'
        : '向量化'
    const chunkInfo = vecProgress.totalChunks > 0
      ? vecProgress.phase === 'embedding'
        ? `${vecProgress.current}/${vecProgress.totalChunks} 块`
        : `共 ${vecProgress.totalChunks} 块`
      : ''
    return (
      <div className="border-b border-line bg-surface-muted px-3 py-2">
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
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-line">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${vecPct}%` }}
            />
          </div>
        )}
      </div>
    )
  }

  return null
}
