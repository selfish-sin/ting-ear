import { useState, useEffect, useCallback } from 'react'
import { Database, Loader2, RefreshCw } from 'lucide-react'
import type { KbOverviewResult } from '../../global'
import { useSettingsStore } from '../../stores/settingsStore'

interface KbSettingsPanelProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 模块级缓存：切走再切回知识库 tab 时列表秒现 */
let cachedOverview: KbOverviewResult | null = null

/**
 * 知识库看板（本地向量库）。
 *
 * 远程 nmem 知识库已停用：本页只展示每本书的本地向量库状态与建立/重建操作；
 * 不再打远程对账、不显示同步/去重/孤儿源/游离源（主进程 IPC 保留，仅去 UI）。
 */
export default function KbSettingsPanel({ showToast }: KbSettingsPanelProps) {
  const [overview, setOverview] = useState<KbOverviewResult | null>(cachedOverview)
  const [loading, setLoading] = useState(false)
  const [expandedBook, setExpandedBook] = useState<string | null>(null)
  const [vecRunning, setVecRunning] = useState<Set<string>>(new Set())
  const embedding = useSettingsStore((state) => state.settings.ai?.embedding)

  const load = useCallback(async () => {
    const r = await window.api.kbOverview()
    cachedOverview = r
    setOverview(r)
  }, [])

  useEffect(() => {
    void load().catch(() => undefined)
  }, [load])

  useEffect(() => {
    const unsub = window.api.onVecProgress((p) => {
      setVecRunning((prev) => {
        const next = new Set(prev)
        if (p.phase === 'done' || p.phase === 'error') next.delete(p.bookId)
        else next.add(p.bookId)
        return next
      })
    })
    return unsub
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      await load()
    } catch (e) {
      showToast('error', `刷新失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [load, showToast])

  const handleVecIngest = async (bookId: string) => {
    try {
      const result = await window.api.kbVecIngest({ bookIds: [bookId] })
      const r = result.results[0]
      if (r?.ok) showToast('success', `「${r.title}」向量库建立成功`)
      else showToast('error', `向量库建立失败: ${r?.error}`)
    } catch (e) {
      showToast('error', `向量库建立失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      await load().catch(() => undefined)
    }
  }

  const rows = overview?.rows ?? []

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-fg-muted">
          <Database className="h-4 w-4" aria-hidden />
          本地向量库 · 共 {rows.length} 本
          {overview?.checkedAt && (
            <span className="text-xs text-fg-subtle">
              {new Date(overview.checkedAt).toLocaleTimeString()}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-md border border-line-strong p-1.5 text-fg-muted hover:bg-surface-muted disabled:opacity-50 dark:hover:bg-surface-raised"
          title="刷新本地向量库状态"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-[10px] text-fg-subtle">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-green-500" />向量就绪</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-blue-500" />向量化中</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" />需重建</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-line-strong" />未建向量</span>
      </div>

      <div className="space-y-1.5">
        {rows.length === 0 && !loading && (
          <div className="py-8 text-center text-sm text-fg-subtle">书架为空</div>
        )}
        {rows.map((row) => (
          <BookRow
            key={row.bookId}
            row={row}
            vecRunning={vecRunning.has(row.bookId)}
            embeddingModel={embedding?.model || null}
            expanded={expandedBook === row.bookId}
            onToggleExpand={() => setExpandedBook(expandedBook === row.bookId ? null : row.bookId)}
            onVecIngest={() => handleVecIngest(row.bookId)}
          />
        ))}
      </div>
    </div>
  )
}

function BookRow({
  row,
  vecRunning,
  embeddingModel,
  expanded,
  onToggleExpand,
  onVecIngest
}: {
  row: KbOverviewResult['rows'][number]
  vecRunning: boolean
  embeddingModel: string | null
  expanded: boolean
  onToggleExpand: () => void
  onVecIngest: () => void
}) {
  const vecMismatch = Boolean(
    row.vector.exists && embeddingModel && row.vector.model && row.vector.model !== embeddingModel
  )

  const vecDot = () => {
    if (vecRunning) {
      return <span className="inline-flex items-center gap-1 text-blue-500"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />向量化中</span>
    }
    if (!row.vector.exists) {
      return <span className="inline-flex items-center gap-1 text-fg-subtle" title="本地向量库未建立，展开详情可建立"><span className="h-2 w-2 rounded-full bg-line-strong" aria-hidden />未建向量</span>
    }
    if (vecMismatch) {
      return <span className="inline-flex items-center gap-1 text-amber-500" title={`向量库用 ${row.vector.model} 建的，当前嵌入模型是 ${embeddingModel}，检索结果不可信，需重建`}><span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden />需重建</span>
    }
    return <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400" title={`模型 ${row.vector.model}，${row.vector.dimension ?? '?'} 维 · ${row.vector.chunkCount ?? '?'} 块`}><span className="h-2 w-2 rounded-full bg-green-500" aria-hidden />向量就绪</span>
  }

  return (
    <div className="rounded-lg border border-line">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm text-fg" title={row.title}>
          {row.title}
        </span>
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
          <Database className="h-3 w-3 text-fg-subtle" aria-hidden />
          {vecDot()}
        </span>
        {!row.vector.exists && (
          <button
            type="button"
            onClick={onVecIngest}
            disabled={vecRunning}
            className="rounded-md bg-primary px-2.5 py-1 text-xs text-white hover:bg-primary/90 disabled:opacity-50"
            title="为这本书建立本地向量库"
          >
            {vecRunning ? '建立中…' : '建立向量库'}
          </button>
        )}
      </div>

      <details open={expanded} className="group border-t border-line">
        <summary
          onClick={(e) => {
            e.preventDefault()
            onToggleExpand()
          }}
          className="cursor-pointer select-none px-3 py-1.5 text-xs text-fg-muted hover:text-fg dark:hover:text-fg-subtle"
        >
          <span className="group-open:hidden">▸ </span>
          <span className="hidden group-open:inline">▾ </span>
          详情
        </summary>
        <div className="space-y-2 px-3 pb-2.5">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-fg-muted">
            {row.vector.exists && (
              <>
                <div>向量模型: {row.vector.model ?? '?'}</div>
                <div>向量块数: {row.vector.chunkCount ?? '?'}</div>
                <div>向量维度: {row.vector.dimension ?? '?'}</div>
                {row.vector.createdAt && <div>向量建立: {new Date(row.vector.createdAt).toLocaleString()}</div>}
              </>
            )}
          </div>
          {row.vector.exists && (
            <div className="flex flex-wrap gap-2 border-t border-line pt-2">
              {vecRunning ? (
                <button
                  type="button"
                  disabled
                  className="cursor-default rounded border border-line px-2 py-1 text-xs text-fg-subtle"
                >
                  向量化中…
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onVecIngest}
                  className={`rounded border px-2 py-1 text-xs hover:bg-surface-muted dark:hover:bg-surface-raised ${
                    vecMismatch
                      ? 'border-amber-300 text-amber-600 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-400 dark:hover:bg-amber-900/30'
                      : 'border-line-strong'
                  }`}
                >
                  重建向量库
                </button>
              )}
            </div>
          )}
        </div>
      </details>
    </div>
  )
}
