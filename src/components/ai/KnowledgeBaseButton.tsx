import { useCallback, useEffect, useState } from 'react'
import { Database, Loader2, RotateCw, Trash2 } from 'lucide-react'
import { useBookStore } from '../../stores/bookStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { describeEmbeddingReadiness } from '../../aiSettings'
import { describeVectorStatus, type VectorMetaLike } from '../../vectorStatus'
import { bookContentFingerprint } from '../../utils/contentHash'

/**
 * AI 助手头部「每书固定」的本地知识库按钮（自取当前书与 embedding 配置）：
 * - 未建：灰色 DB 图标 → 点击建库 aiVecIngest
 * - 建中：旋转图标 → 点击取消 aiVecCancel
 * - 已建：绿色 DB 图标 → 点击展开「重建 / 删除」
 * - 部分完成 / 正文已改 / 模型已换：琥珀色，title 说明原因（不能只凭「文件存在」当已建立）
 *
 * 状态来源：ai:vec:status（exists/running + 覆盖率/正文指纹）+ ai:vec:progress 事件流。
 * 判定逻辑在 src/vectorStatus.ts，与主进程共用，避免两边各写一套。
 */
export default function KnowledgeBaseButton() {
  const book = useBookStore((state) => state.currentBook)
  const embedding = useSettingsStore((state) => state.settings.ai?.embedding)
  const readiness = describeEmbeddingReadiness(embedding)

  const [meta, setMeta] = useState<VectorMetaLike | null>(null)
  const [running, setRunning] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const bookId = book?.id

  const refresh = useCallback(async (id: string) => {
    const s = await window.api.aiVecStatus(id)
    setMeta({
      exists: s.exists,
      model: s.model,
      chunkCount: s.chunkCount,
      totalChunks: s.totalChunks,
      skippedChunks: s.skippedChunks,
      sourceFingerprint: s.sourceFingerprint
    })
    setRunning(s.running)
  }, [])

  // 拉取初始状态（切书时重算）
  useEffect(() => {
    let cancelled = false
    setMenuOpen(false)
    setError(null)
    setMeta(null)
    setRunning(false)
    if (!bookId) return
    void refresh(bookId).catch(() => {
      // IPC 异常按「未建」降级展示，不弹 unhandled rejection
      if (!cancelled) setMeta({ exists: false })
    })
    return () => {
      cancelled = true
    }
  }, [bookId, refresh])

  // 订阅进度事件：实时反映 building 态；done 后回读状态（覆盖率要落盘后才准）
  useEffect(() => {
    if (!bookId) return
    const unsub = window.api.onVecProgress((p) => {
      if (p.bookId !== bookId) return
      if (p.phase === 'done') {
        setRunning(false)
        // 部分完成时 done 也带 skipped：靠回读 meta 显示「缺 N 块」，而不是一律 built
        void refresh(bookId).catch(() => setRunning(false))
      } else if (p.phase === 'error') {
        setRunning(false)
        if (p.error && p.error !== '已取消') setError(p.error)
      } else {
        setRunning(true)
      }
    })
    return unsub
  }, [bookId, refresh])

  const status = describeVectorStatus({
    meta,
    currentModel: embedding?.model,
    currentFingerprint: book ? bookContentFingerprint(book) : undefined
  })

  const handleBuild = () => {
    if (!book) return
    // 配置没就绪就别发请求，直接把原因显示在 title 上（本地模式只要模型文件）
    if (!readiness.ready) {
      setError(readiness.reason)
      return
    }
    setError(null)
    setRunning(true)
    void window.api.aiVecIngest(book).then((r) => {
      if (!r.success) {
        setRunning(false)
        setError(r.error || '建立失败')
        return
      }
      // 成功也要回读：可能只是部分完成
      void refresh(book.id).catch(() => setRunning(false))
    }).catch(() => {
      setRunning(false)
      setError('建立失败（IPC 异常）')
    })
  }

  const handleCancel = () => {
    if (!bookId) return
    void window.api.aiVecCancel(bookId)
    setRunning(false)
  }

  const handleDelete = () => {
    if (!bookId) return
    setMenuOpen(false)
    setDeleteConfirmOpen(true)
  }

  const handleDeleteConfirmed = () => {
    if (!bookId) return
    setDeleteConfirmOpen(false)
    void window.api.aiVecDelete(bookId).then(() => {
      setMeta({ exists: false })
      setRunning(false)
    }).catch(() => {
      setRunning(false)
      setError('删除失败（IPC 异常）')
    })
  }

  const handleRebuild = () => {
    setMenuOpen(false)
    handleBuild()
  }

  if (!book) return null

  const warn = status.freshness === 'partial' || status.freshness === 'stale-content' || status.freshness === 'stale-model'
  const disabled = !running && status.freshness === 'missing' && !readiness.ready
  const title = running
    ? '正在建立本地知识库，点击取消'
    : status.freshness === 'missing'
      ? readiness.ready
        ? error
          ? `上次失败：${error}（点击重试）`
          : '建立本书本地知识库（用于全书检索）'
        : readiness.reason
      : status.freshness === 'ready'
        ? '本地知识库已建立，点击重建或删除'
        : status.description

  return (
    <div className="relative flex-shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (running) handleCancel()
          else if (status.freshness === 'missing') handleBuild()
          else setMenuOpen((v) => !v)
        }}
        className={
          running || warn
            ? 'flex h-7 w-7 items-center justify-center rounded-md bg-amber-50 text-amber-600 transition-colors hover:bg-amber-100 disabled:opacity-40 dark:bg-amber-900/30 dark:text-amber-400'
            : status.freshness === 'ready'
              ? 'flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary transition-colors hover:bg-primary/15 disabled:opacity-40'
              : 'flex h-7 w-7 items-center justify-center rounded-md text-primary/70 transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-40 dark:text-primary-300/80 dark:hover:bg-primary/15'
        }
        title={title}
      >
        {running ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        ) : (
          <Database
            className={`h-3.5 w-3.5 ${
              warn
                ? 'text-amber-600 dark:text-amber-400'
                : status.freshness === 'ready'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : ''
            }`}
          />
        )}
      </button>

      {menuOpen && status.freshness !== 'missing' && (
        <>
          {/* 点击外部关闭 */}
          <button
            type="button"
            className="fixed inset-0 z-40 cursor-default"
            aria-hidden
            onClick={() => setMenuOpen(false)}
          />
          <div className="absolute right-0 top-9 z-50 w-60 overflow-hidden rounded-lg border border-line bg-surface py-1 text-xs shadow-lg">
            <p className="px-3 py-1.5 text-[11px] leading-relaxed text-fg-subtle">
              {status.description}
            </p>
            <button
              type="button"
              onClick={handleRebuild}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-fg hover:bg-surface-muted dark:hover:bg-surface-raised"
            >
              <RotateCw className="h-3.5 w-3.5" />
              {status.needsRebuild ? '重建（更新索引）' : '重建'}
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </button>
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleteConfirmOpen}
        title="删除本书本地知识库"
        description="删除后全书检索将返回 0 条，可随时重建。"
        danger
        confirmLabel="删除"
        onConfirm={handleDeleteConfirmed}
        onCancel={() => setDeleteConfirmOpen(false)}
      />
    </div>
  )
}
