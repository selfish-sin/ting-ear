import { useState, useEffect, useCallback } from 'react'
import { RefreshCw, Trash2, AlertTriangle, XCircle, Loader2, Cloud, CloudOff, Database } from 'lucide-react'
import type { KbReconcileResult, KbBookRow, KbOverviewResult, KbOrphanSource } from '../../global'
import { useSettingsStore } from '../../stores/settingsStore'
import { ConfirmDialog } from '../ui/ConfirmDialog'

interface KbSettingsPanelProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

type SyncState = 'idle' | 'syncing' | 'removing'

/** 模块级缓存：切走再切回知识库 tab 时列表秒现，不空白、不重新等待 */
let cachedOverview: KbOverviewResult | null = null
let cachedData: KbReconcileResult | null = null

export default function KbSettingsPanel({ showToast }: KbSettingsPanelProps) {
  const [data, setData] = useState<KbReconcileResult | null>(cachedData)
  const [overview, setOverview] = useState<KbOverviewResult | null>(cachedOverview)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [syncState, setSyncState] = useState<SyncState>('idle')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [selectedOrphans, setSelectedOrphans] = useState<Set<string>>(new Set())
  const [expandedBook, setExpandedBook] = useState<string | null>(null)
  const [vecRunning, setVecRunning] = useState<Set<string>>(new Set())
  /** 移除远程源确认目标：书的 bookId；null=未打开 */
  const [removeBookTarget, setRemoveBookTarget] = useState<string | null>(null)
  /** 删除孤儿源确认；false=未打开 */
  const [deleteOrphansOpen, setDeleteOrphansOpen] = useState(false)
  const embedding = useSettingsStore((state) => state.settings.ai?.embedding)

  // 打开 tab（SWR）：先读落盘缓存秒现 → 本地即时层 overview → 后台 reconcile 刷新真实状态。
  // 缓存命中时每行直接显示上次对账的完整状态（无「远程检查中」转圈），角标「刷新中」透明告知后台在更新。
  // 无缓存（首次/重启后首次）回退到 overview+reconcile，行为与改造前一致。
  useEffect(() => {
    let cancelled = false
    // ① 磁盘缓存秒现（tab 切回时有内存缓存则跳过读盘）
    if (!cachedData) {
      void window.api.kbReconcileCached?.()
        .then((r) => {
          if (cancelled || !r) return
          cachedData = r
          setData(r)
        })
        .catch(() => {})
    }
    // ② 本地即时层（不打网络，给时间戳兜底；无缓存时也用于占位渲染）
    void window.api.kbOverview?.()
      .then((r) => {
        if (cancelled) return
        cachedOverview = r
        setOverview(r)
      })
      .catch(() => {})
    // ③ 后台刷新真实远程状态（命中缓存时不闪 loading）
    setRefreshing(true)
    void window.api.kbReconcile()
      .then((r) => {
        if (cancelled) return
        cachedData = r
        setData(r)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRefreshing(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 定时轮询：tab 打开期间每 10s 静默对账，状态随时更新（不闪 loading、不弹错）
  useEffect(() => {
    const timer = setInterval(() => {
      // 页面不可见时跳过：对账要读索引+打远程，隐藏期轮询纯属浪费
      if (document.hidden) return
      void window.api.kbReconcile()
        .then((r) => {
          cachedData = r
          setData(r)
        })
        .catch(() => {})
    }, 10000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    const unsub = window.api.onKbSyncProgress?.((p) => {
      setProgress({ done: p.done, total: p.total })
    }) ?? (() => undefined)
    return unsub
  }, [])

  // 向量化中状态：与 AI 助手按钮共享 ai:vec:progress 事件流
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
      const result = await window.api.kbReconcile()
      setData(result)
    } catch (e) {
      showToast('error', `对账失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [showToast])

  const handleSyncAll = async () => {
    // 批量同步基于 reconcile 结果：只有远程状态已知才能判断哪些书需要 force 重传
    if (!data || data.rows.length === 0) return
    setSyncState('syncing')
    setProgress({ done: 0, total: data.rows.length })
    try {
      // 远程缺失/状态未知/内容已变更 → force 重传（本地 hash 匹配会被非 force 跳过）；
      // 其余 → 非 force（hash 匹配自动 skipped）。两次调用合并结果。
      const isForceRow = (r: KbBookRow) =>
        r.remoteStatus === 'missing' ||
        r.remoteStatus === 'unknown' ||
        (r.remoteStatus === 'ready' && r.contentChanged)
      const forceRows = data.rows.filter(isForceRow)
      const normalRows = data.rows.filter((r) => !isForceRow(r))
      const results: Array<{ ok: boolean; skipped?: boolean }> = []
      if (forceRows.length > 0) {
        const r1 = await window.api.kbSyncBooks({ bookIds: forceRows.map((r) => r.bookId), force: true })
        results.push(...r1.results)
      }
      if (normalRows.length > 0) {
        const r2 = await window.api.kbSyncBooks({ bookIds: normalRows.map((r) => r.bookId), force: false })
        results.push(...r2.results)
      }
      // skipped 语义：ok+skipped = 已是最新，未发起上传；真上传与跳过现在可区分
      const synced = results.filter((r) => r.ok && !r.skipped).length
      const skipped = results.filter((r) => r.skipped).length
      const failed = results.filter((r) => !r.ok).length
      if (failed > 0) {
        showToast('warning', `同步完成：${synced} 本成功，${failed} 本失败${skipped ? `，${skipped} 本已最新` : ''}`)
      } else if (skipped === results.length) {
        showToast('info', '全部已是最新，无需同步')
      } else {
        showToast('success', `同步完成：${synced} 本成功${skipped ? `，${skipped} 本已最新` : ''}`)
      }
    } catch (e) {
      showToast('error', `同步失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncState('idle')
      setProgress(null)
      refresh()
    }
  }

  const handleSyncBook = async (bookId: string, force: boolean) => {
    setSyncState('syncing')
    setProgress({ done: 0, total: 1 })
    try {
      const result = await window.api.kbSyncBooks({ bookIds: [bookId], force })
      if (result.error) {
        showToast('error', result.error)
      } else {
        const r = result.results[0]
        if (r?.skipped) showToast('info', `「${r.title}」已是最新，无需同步`)
        else if (r?.ok) showToast('success', `「${r.title}」同步成功`)
        else showToast('error', `「${r?.title}」同步失败: ${r?.error}`)
      }
    } catch (e) {
      showToast('error', `同步失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncState('idle')
      setProgress(null)
      refresh()
    }
  }

  const requestRemoveBook = (bookId: string) => {
    setRemoveBookTarget(bookId)
  }

  const handleRemoveBook = async (bookId: string) => {
    setRemoveBookTarget(null)
    setSyncState('removing')
    try {
      const result = await window.api.kbRemoveBook(bookId)
      if (result.success) {
        showToast('success', `已移除 ${result.removed} 个远程源`)
      } else {
        showToast('error', result.error || '移除失败')
      }
    } catch (e) {
      showToast('error', `移除失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncState('idle')
      refresh()
    }
  }

  const requestDeleteOrphans = () => {
    if (selectedOrphans.size === 0) return
    setDeleteOrphansOpen(true)
  }

  const handleDeleteOrphans = async () => {
    setDeleteOrphansOpen(false)
    setSyncState('removing')
    try {
      const result = await window.api.kbDeleteSources([...selectedOrphans])
      showToast('success', `已删除 ${result.removed} 个源, ${result.failed} 个失败`)
      setSelectedOrphans(new Set())
    } catch (e) {
      showToast('error', `删除失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncState('idle')
      refresh()
    }
  }

  const handleVecIngest = async (bookId: string) => {
    setSyncState('syncing')
    try {
      const result = await window.api.kbVecIngest({ bookIds: [bookId] })
      const r = result.results[0]
      if (r?.ok) showToast('success', `「${r.title}」向量库建立成功`)
      else showToast('error', `向量库建立失败: ${r?.error}`)
    } catch (e) {
      showToast('error', `向量库建立失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncState('idle')
      refresh()
    }
  }

  const handleDedupe = async () => {
    try {
      const result = await window.api.aiNmemDedupe()
      if (result.success) {
        showToast('success', `去重完成: 扫描 ${result.scanned} 源, 移除 ${result.removed}, 保留 ${result.kept}`)
      } else {
        showToast('error', result.error || '去重失败')
      }
    } catch (e) {
      showToast('error', `去重失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      refresh()
    }
  }

  const toggleOrphan = (id: string) => {
    setSelectedOrphans((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // 远程在线状态：null = 对账还没返回（只有本地 overview）
  const online = data ? data.online : null
  const orphans = data?.orphans ?? []
  const unrecognized = data?.unrecognized ?? []
  // 展示行：reconcile 到达后以其为准；否则用 overview 本地行（远程段显示检查中）
  const rows: KbBookRow[] = data
    ? data.rows
    : overview
      ? overview.rows.map((r) => ({
          bookId: r.bookId,
          title: r.title,
          remoteStatus: 'unknown' as const,
          duplicateCount: 0,
          local: r.local,
          contentChanged: false,
          vector: r.vector
        }))
      : []

  return (
    <div className="space-y-4">
      {/* 头部状态 + 操作 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm">
          <span
            title="Nowledge Mem 远程知识库连接状态。绿=在线；黄=Nowledge Mem 离线（下方展示本地账本记录）；灰=对账进行中"
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            online === true
              ? 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300'
              : online === false
                ? 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'
                : 'bg-gray-50 text-gray-500 dark:bg-gray-700/30 dark:text-gray-400'
          }`}>
            {online === true ? (
              <Cloud className="h-3.5 w-3.5" aria-hidden />
            ) : online === false ? (
              <CloudOff className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            )}
            {online === true ? '远程在线' : online === false ? 'Nowledge Mem 离线' : '对账中…'}
          </span>
          {(data?.checkedAt || overview?.checkedAt) && (
            <span className="text-xs text-gray-400">
              {new Date(data?.checkedAt || overview?.checkedAt || '').toLocaleTimeString()}
              {refreshing && data && <span className="text-gray-300"> · 刷新中</span>}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDedupe}
            disabled={syncState !== 'idle'}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
          >
            全部去重
          </button>
          <button
            type="button"
            onClick={handleSyncAll}
            disabled={syncState !== 'idle' || rows.length === 0}
            className="rounded-md bg-primary px-3 py-1.5 text-xs text-white hover:bg-primary/90 disabled:opacity-50"
          >
            {syncState === 'syncing' && progress ? `同步中 ${progress.done}/${progress.total}` : '同步全部'}
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="rounded-md border border-gray-300 p-1.5 text-gray-500 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-700"
            title="重新对账：去 Nowledge Mem 查询每本书的最新远程状态 + 刷新孤儿/游离源列表"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 图标图例 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-100 pb-2 text-[10px] text-gray-400 dark:border-gray-700/50">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-green-500" />Nowledge Mem 已就绪</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-blue-500" />索引中/向量化中</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" />需重建/状态未知/离线</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-500" />同步失败</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-gray-300" />未上传/未建</span>
        <span className="inline-flex items-center gap-1 text-gray-400">账本=灰字历史记录</span>
      </div>

      {/* 书籍列表 */}
      <div className="space-y-1.5">
        {rows.length === 0 && !loading && (
          <div className="py-8 text-center text-sm text-gray-400">
            {data ? '书架为空' : '状态未加载 · 正在读取本地书架…'}
          </div>
        )}
        {rows.map((row) => (
          <BookRow
            key={row.bookId}
            row={row}
            online={online}
            vecRunning={vecRunning.has(row.bookId)}
            embeddingModel={embedding?.model || null}
            expanded={expandedBook === row.bookId}
            onToggleExpand={() => setExpandedBook(expandedBook === row.bookId ? null : row.bookId)}
            onSync={(force) => handleSyncBook(row.bookId, force)}
            onRemove={() => requestRemoveBook(row.bookId)}
            onVecIngest={() => handleVecIngest(row.bookId)}
            disabled={syncState !== 'idle'}
          />
        ))}
      </div>

      {/* 游离源：nmem 中不带 [bookId=] 标签的源 — 听伴识别不了，只能展示 + 提示用户去 nmem 处理 */}
      {unrecognized.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between border-t border-gray-200 pt-3 dark:border-gray-700"
            title="游离源 = 你在 Nowledge Mem web 界面直接添加、未带 [bookId=] 标签的源。听伴的对账靠 [bookId=] 来识别哪本书的源——没有这个标签就无法确定它属于谁，不会代为同步/删除。请去 Nowledge Mem 界面自行管理。">
            <div className="flex items-center gap-1.5 text-sm font-medium text-gray-500 dark:text-gray-400">
              <Cloud className="h-4 w-4" aria-hidden />
              游离源 ({unrecognized.length}) · 听伴未识别
            </div>
          </div>
          <div className="rounded bg-gray-50 px-3 py-1.5 text-xs text-gray-400 dark:bg-gray-700/30 dark:text-gray-500">
            这些源在 Nowledge Mem 远程里，但名字未带 [bookId=…] 标签（可能是你在 Nowledge Mem 网页直接加的资料）。听伴不会自动管理这类源——如需同步/删除请去 Nowledge Mem 界面手动操作。
          </div>
          <div className="space-y-1">
            {unrecognized.map((src) => (
              <div key={src.id} className="flex items-center gap-2 rounded px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700/30">
                <Cloud className="h-3.5 w-3.5 text-gray-400" aria-hidden />
                <span className="flex-1 truncate text-xs text-gray-500 dark:text-gray-400">{src.name}</span>
                <span className="text-xs text-gray-400">{src.status}</span>
                {src.version !== undefined && <span className="text-xs text-gray-400">v{src.version}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 孤儿源：默认折叠，展开后逐条勾选删除 */}
      {orphans.length > 0 && (
        <details className="group space-y-2">
          <summary className="flex cursor-pointer select-none items-center gap-1.5 border-t border-gray-200 pt-3 text-sm font-medium text-amber-600 hover:text-amber-500 dark:border-gray-700 dark:text-amber-400">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            孤儿源 ({orphans.length})
          </summary>
          <div className="space-y-2">
            {selectedOrphans.size > 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={requestDeleteOrphans}
                  disabled={syncState !== 'idle'}
                  className="flex items-center gap-1 rounded-md bg-red-500 px-2.5 py-1 text-xs text-white hover:bg-red-600 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除选中 ({selectedOrphans.size})
                </button>
              </div>
            )}
            <div className="space-y-1">
              {orphans.map((orphan) => (
                <OrphanRow
                  key={orphan.id}
                  orphan={orphan}
                  selected={selectedOrphans.has(orphan.id)}
                  onToggle={() => toggleOrphan(orphan.id)}
                />
              ))}
            </div>
          </div>
        </details>
      )}

      <ConfirmDialog
        open={removeBookTarget !== null}
        title="移除远程知识库源"
        description="确定要移除该书在远程知识库中的全部源吗？本地书籍不受影响。"
        danger
        confirmLabel="移除"
        onConfirm={() => {
          if (removeBookTarget) void handleRemoveBook(removeBookTarget)
        }}
        onCancel={() => setRemoveBookTarget(null)}
      />

      <ConfirmDialog
        open={deleteOrphansOpen}
        title="删除孤儿源"
        description={`确定要删除 ${selectedOrphans.size} 个孤儿源吗？删除后远程不再残留该书源。`}
        danger
        confirmLabel="删除"
        onConfirm={() => void handleDeleteOrphans()}
        onCancel={() => setDeleteOrphansOpen(false)}
      />
    </div>
  )
}

function BookRow({
  row,
  online,
  vecRunning,
  embeddingModel,
  expanded,
  onToggleExpand,
  onSync,
  onRemove,
  onVecIngest,
  disabled
}: {
  row: KbBookRow
  online: boolean | null
  vecRunning: boolean
  embeddingModel: string | null
  expanded: boolean
  onToggleExpand: () => void
  onSync: (force: boolean) => void
  onRemove: () => void
  onVecIngest: () => void
  disabled: boolean
}) {
  const checking = online === null
  const vecMismatch = Boolean(
    row.vector.exists && embeddingModel && row.vector.model && row.vector.model !== embeddingModel
  )

  // ── 远程点（云端知识库真实状态） ──
  const nmemDot = () => {
    if (checking) {
      return <span className="inline-flex items-center gap-1 text-gray-400"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />检查中</span>
    }
    if (!online) {
      return <span className="inline-flex items-center gap-1 text-amber-500" title="云端知识库离线，以下为本地记录"><CloudOff className="h-3 w-3" aria-hidden />离线</span>
    }
    switch (row.remoteStatus) {
      case 'ready':
        return <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400" title="远程已索引，可检索"><span className="h-2 w-2 rounded-full bg-green-500" aria-hidden />已就绪{row.remoteVersion !== undefined ? ` v${row.remoteVersion}` : ''}</span>
      case 'indexing':
        return <span className="inline-flex items-center gap-1 text-blue-500" title="远程正在处理，稍候刷新"><span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" aria-hidden />索引中</span>
      case 'failed':
        return <span className="inline-flex items-center gap-1 text-red-500" title={row.remoteError || '远程上次同步出错'}><span className="h-2 w-2 rounded-full bg-red-500" aria-hidden />失败</span>
      case 'missing':
        return <span className="inline-flex items-center gap-1 text-gray-400" title="远程没有这本书的源"><span className="h-2 w-2 rounded-full bg-gray-300" aria-hidden />未上传</span>
      default:
        return <span className="inline-flex items-center gap-1 text-amber-500" title="远程状态未知"><span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden />未知</span>
    }
  }

  // ── 本地向量点 ──
  const vecDot = () => {
    if (vecRunning) {
      return <span className="inline-flex items-center gap-1 text-blue-500"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />向量化中</span>
    }
    if (!row.vector.exists) {
      return <span className="inline-flex items-center gap-1 text-gray-400" title="本地向量库未建立，展开详情可建立"><span className="h-2 w-2 rounded-full bg-gray-300" aria-hidden />未建向量</span>
    }
    if (vecMismatch) {
      return <span className="inline-flex items-center gap-1 text-amber-500" title={`向量库用 ${row.vector.model} 建的，当前嵌入模型是 ${embeddingModel}，检索结果不可信，需重建`}><span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden />需重建</span>
    }
    return <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400" title={`模型 ${row.vector.model}，${row.vector.dimension ?? '?'} 维 · ${row.vector.chunkCount ?? '?'} 块`}><span className="h-2 w-2 rounded-full bg-green-500" aria-hidden />向量就绪</span>
  }

  // ── 主按钮：同步 / 已是最新 ──
  const syncAction = () => {
    const force =
      row.remoteStatus === 'missing' ||
      row.remoteStatus === 'unknown' ||
      (row.remoteStatus === 'ready' && row.contentChanged)
    if (online === true && row.remoteStatus === 'ready' && !row.contentChanged) {
      return (
        <button
          type="button"
          disabled
          className="cursor-default rounded-md border border-gray-200 px-2.5 py-1 text-xs text-gray-300 dark:border-gray-700 dark:text-gray-500"
          title="远程已是这本书的最新内容"
        >
          已是最新
        </button>
      )
    }
    return (
      <button
        type="button"
        onClick={() => onSync(force)}
        disabled={disabled || checking || !online}
        className="rounded-md bg-primary px-2.5 py-1 text-xs text-white hover:bg-primary/90 disabled:opacity-50"
        title={checking ? '正在对账，稍候再试' : !online ? '云端知识库离线，无法同步' : '同步到云端知识库'}
      >
        同步
      </button>
    )
  }

  return (
    <div className="rounded-lg border border-gray-100 dark:border-gray-700/50">
      {/* 紧凑行：书名 + 徽标 + 远程点 + 向量点 + 主按钮 + 详情 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200" title={row.title}>
          {row.title}
        </span>
        {row.duplicateCount > 0 && (
          <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-xs text-amber-600 dark:bg-amber-900/30 dark:text-amber-400" title={`远程存在 ${row.duplicateCount + 1} 个同 bookId 的源：一次同步历史残留或上传时未清旧源。点「全部去重」让听伴按 bookId 合并保留最新的一份。`}>
            重复×{row.duplicateCount + 1}
          </span>
        )}
        {row.contentChanged && (
          <span className="shrink-0 rounded-full bg-orange-50 px-1.5 py-0.5 text-xs text-orange-600 dark:bg-orange-900/30 dark:text-orange-400" title="本地书内容指纹与上次同步时不同（你改过文本/重新清洗）。远程仍是旧版的内容。点「同步」上传新版。">
            内容已变更
          </span>
        )}
        <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
          <Cloud className="h-3 w-3 text-gray-400" aria-hidden />
          {nmemDot()}
        </span>
        <span className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
          <Database className="h-3 w-3 text-gray-400" aria-hidden />
          {vecDot()}
        </span>
        {syncAction()}
      </div>

      {/* 详情：账本 hash / 强制重传 / 向量操作等全部折叠 */}
      <details
        open={expanded}
        className="group border-t border-gray-100 dark:border-gray-700/50"
      >
        <summary
          onClick={(e) => {
            // 阻止浏览器原生 toggle：open 完全由 React state 控制。
            // 若用 onToggle 监听，受控 open 变化引发的原生 toggle 事件会反馈回 state，
            // 多行互相顶掉时死循环（A 开→关 B→B 开→关 A…）。
            e.preventDefault()
            onToggleExpand()
          }}
          className="cursor-pointer select-none px-3 py-1.5 text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
        >
          <span className="group-open:hidden">▸ </span>
          <span className="hidden group-open:inline">▾ </span>
          详情
        </summary>
        <div className="space-y-2 px-3 pb-2.5">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
            <div>远程状态: <span className="font-medium">{online === true ? row.remoteStatus : online === false ? 'offline' : 'checking'}</span></div>
            {row.remoteVersion !== undefined && <div>远程版本: v{row.remoteVersion}</div>}
            {row.remoteError && <div className="col-span-2 text-red-500">错误: {row.remoteError}</div>}
            <div>本地账本: {row.local ? row.local.status : '无'}</div>
            {row.local?.updatedAt && <div>账本更新: {new Date(row.local.updatedAt).toLocaleString()}</div>}
            <div className="col-span-2">
              账本 hash: <code className="font-mono">{row.local ? row.local.contentHash.slice(0, 8) : '—'}</code>
              {row.local?.fingerprint ? <span className="text-gray-400"> · 指纹 <code className="font-mono">{row.local.fingerprint.slice(0, 8)}</code></span> : null}
            </div>
            {row.vector.exists && (
              <>
                <div>向量模型: {row.vector.model ?? '?'}</div>
                <div>向量块数: {row.vector.chunkCount ?? '?'}</div>
                <div>向量维度: {row.vector.dimension ?? '?'}</div>
                {row.vector.createdAt && <div>向量建立: {new Date(row.vector.createdAt).toLocaleString()}</div>}
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-2 dark:border-gray-700/50">
            <button
              type="button"
              onClick={() => onSync(true)}
              disabled={disabled}
              className="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700"
              title="忽略本地账本 hash，强制上传覆盖远程"
            >
              强制重传
            </button>
            {vecRunning ? (
              <button
                type="button"
                disabled
                className="cursor-default rounded border border-gray-200 px-2 py-1 text-xs text-gray-300 dark:border-gray-700 dark:text-gray-500"
              >
                向量化中…
              </button>
            ) : (
              <button
                type="button"
                onClick={onVecIngest}
                disabled={disabled}
                className={`rounded border px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700 ${
                  vecMismatch
                    ? 'border-amber-300 text-amber-600 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-400 dark:hover:bg-amber-900/30'
                    : 'border-gray-300 dark:border-gray-600'
                }`}
              >
                {row.vector.exists ? '重建向量库' : '建立向量库'}
              </button>
            )}
            {online === true && row.remoteStatus !== 'missing' && (
              <button
                type="button"
                onClick={onRemove}
                disabled={disabled}
                className="rounded border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-600 dark:text-red-400 dark:hover:bg-red-900/30"
              >
                移除远程
              </button>
            )}
          </div>
        </div>
      </details>
    </div>
  )
}

function OrphanRow({
  orphan,
  selected,
  onToggle
}: {
  orphan: KbOrphanSource
  selected: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-center gap-2 rounded px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700/30">
      <input
        type="checkbox"
        checked={selected}
        onChange={onToggle}
        className="h-4 w-4 rounded border-gray-300"
      />
      <span title="孤儿源：听伴书架已无此书，但 Nowledge Mem 远程仍残留它的源（可单条删除或勾选后「全部清理」）"><XCircle className="h-3.5 w-3.5 text-gray-400" aria-hidden /></span>
      <span className="flex-1 truncate text-xs text-gray-500 dark:text-gray-400">{orphan.name}</span>
      <span className="text-xs text-gray-400">{orphan.status}</span>
      {orphan.version !== undefined && <span className="text-xs text-gray-400">v{orphan.version}</span>}
    </div>
  )
}
