import { useEffect, useMemo, useState } from 'react'
import { History as HistoryIcon, Trash2, Play, BookOpen, FileText, Sparkles } from 'lucide-react'
import { useHistoryStore } from '../stores/historyStore'
import { useBookStore } from '../stores/bookStore'
import { PageToolbar } from './ui/PageToolbar'
import { EmptyState } from './ui/EmptyState'
import { SegmentedControl } from './ui/SegmentedControl'
import { AppSelect } from './ui/AppSelect'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { coverProtocolUrl, generateCoverDataUrl } from '../utils/coverGenerator'
import type { BookData, DreamStatus, HistoryEntry } from '../global'

interface HistoryViewProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
  onContinueReading: (
    book: BookData,
    sentenceIndex: number,
    range: { start: number; end: number } | null
  ) => void
}

type TimeRange = 'all' | 'today' | '7days' | '30days'

/** 某一天聚合后的后台记忆整理足迹 */
interface DreamDayFootprint {
  applied: number
  crossBook: number
  count: number
}

/** 记忆足迹读取结果：加载中 / 已启用 / 未启用或读取失败 */
interface DreamFootprintState {
  loading: boolean
  enabled: boolean
  error: string | null
  byDate: Map<string, DreamDayFootprint>
}

const EMPTY_DREAM_FOOTPRINT: DreamFootprintState = {
  loading: true,
  enabled: false,
  error: null,
  byDate: new Map()
}

export default function HistoryView({ showToast, onContinueReading }: HistoryViewProps) {
  const {
    history,
    loadHistory,
    clearHistory,
    deleteHistoryEntry,
    getTotalDurationSeconds,
    getActiveDays,
    getWeeklyStats
  } = useHistoryStore()
  const { books, setCurrentView } = useBookStore()
  const [timeRange, setTimeRange] = useState<TimeRange>('all')
  const [filterFormat, setFilterFormat] = useState<string>('all')
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<HistoryEntry | null>(null)
  const [dreamFootprint, setDreamFootprint] = useState<DreamFootprintState>(
    EMPTY_DREAM_FOOTPRINT
  )

  // Reload when navigating to this tab
  useEffect(() => {
    loadHistory()
  }, [loadHistory])

  // 进入页面拉一次后台记忆状态，并订阅后台整理完成事件实时刷新；卸载后不再写 state
  useEffect(() => {
    let active = true
    const applyStatus = (status: DreamStatus | null | undefined) => {
      if (!active) return
      if (!status || status.enabled === false) {
        setDreamFootprint({ loading: false, enabled: false, error: null, byDate: new Map() })
        return
      }
      const byDate = new Map<string, DreamDayFootprint>()
      for (const run of status.recentRuns ?? []) {
        const day = new Date(run.startedAt).toDateString()
        const acc = byDate.get(day) ?? { applied: 0, crossBook: 0, count: 0 }
        acc.applied += run.applied || 0
        acc.crossBook += run.crossBook || 0
        acc.count += 1
        byDate.set(day, acc)
      }
      setDreamFootprint({ loading: false, enabled: true, error: null, byDate })
    }
    const loadDreamFootprint = async () => {
      try {
        applyStatus(await window.api?.memoryDreamStatus())
      } catch (error) {
        if (!active) return
        setDreamFootprint({
          loading: false,
          enabled: false,
          error: error instanceof Error ? error.message : String(error),
          byDate: new Map()
        })
      }
    }
    void loadDreamFootprint()
    const unsubscribe = window.api?.onMemoryDreamChanged((status) => applyStatus(status))
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [loadHistory])

  // Available formats from books with history
  const historyFormats = useMemo(() => {
    const fmts = new Set<string>()
    history.forEach((h) => {
      const b = books.find((bk) => bk.id === h.bookId)
      if (b?.format) fmts.add(b.format)
    })
    return Array.from(fmts)
  }, [history, books])

  // 筛选的格式已不存在于历史时回退到「全部格式」，避免删除最后一条记录后出现空白列表
  const effectiveFilterFormat = historyFormats.includes(filterFormat) ? filterFormat : 'all'

  // Filter
  const filtered = useMemo(() => {
    let result = history
    const now = Date.now()
    if (timeRange === 'today') {
      const start = new Date().setHours(0, 0, 0, 0)
      result = result.filter((h) => new Date(h.startTime).getTime() >= start)
    } else if (timeRange === '7days') {
      result = result.filter((h) => new Date(h.startTime).getTime() >= now - 7 * 86400000)
    } else if (timeRange === '30days') {
      result = result.filter((h) => new Date(h.startTime).getTime() >= now - 30 * 86400000)
    }
    if (effectiveFilterFormat !== 'all') {
      result = result.filter((h) => {
        const book = books.find((b) => b.id === h.bookId)
        return book?.format === effectiveFilterFormat
      })
    }
    return result
  }, [history, timeRange, effectiveFilterFormat, books])

  // Group by date
  const grouped = useMemo(() => {
    const map = new Map<string, HistoryEntry[]>()
    for (const h of filtered) {
      const d = new Date(h.startTime)
      const today = new Date()
      const yesterday = new Date(today)
      yesterday.setDate(today.getDate() - 1)
      let label: string
      if (d.toDateString() === today.toDateString()) label = '今天'
      else if (d.toDateString() === yesterday.toDateString()) label = '昨天'
      else label = `${d.getMonth() + 1}月${d.getDate()}日`
      if (!map.has(label)) map.set(label, [])
      map.get(label)!.push(h)
    }
    return Array.from(map.entries())
  }, [filtered])

  const totalSec = getTotalDurationSeconds()
  const activeDays = getActiveDays()
  const hasData = history.length > 0

  // 近 7 日足迹：听书分钟柱 + 同日后台记忆整理汇总
  const weeklyDays = useMemo(() => {
    // history 变化（loadHistory 异步完成）时触发重算，getWeeklyStats 从 store 读取最新数据
    void history
    const stats = getWeeklyStats()
    const maxDayMin = Math.max(10, ...stats.map((d) => d.minutes))
    return stats.map((d) => {
      const dt = new Date(d.date)
      const label = `${dt.getMonth() + 1}/${dt.getDate()}`
      const footprint = dreamFootprint.byDate.get(d.date)
      return {
        date: d.date,
        label,
        minutes: d.minutes,
        heightPct: Math.round((d.minutes / maxDayMin) * 100),
        footprint
      }
    })
  }, [history, getWeeklyStats, dreamFootprint])

  const fmtDuration = (s: number) => {
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    if (h > 0 && m > 0) return `${h}h${m}m`
    if (h > 0) return `${h}h`
    return `${m}m`
  }

  /** HH:mm · N 分钟：本地 24h，不显示秒 */
  const fmtTime = (iso: string) => {
    const d = new Date(iso)
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }

  const fmtMinutes = (seconds: number) => {
    const m = Math.max(1, Math.round((seconds || 0) / 60))
    return `${m} 分钟`
  }

  const handleContinue = (entry: HistoryEntry) => {
    const book = books.find((b) => b.id === entry.bookId)
    if (!book) {
      showToast('error', '找不到对应书籍')
      return
    }
    const idx = entry.endSentenceIndex ?? entry.startSentenceIndex
    // 继续听时保留用户当前引擎选择，不强制切离线
    onContinueReading(book, idx, entry.sentenceRange ?? null)
  }

  const handleClear = () => {
    setClearConfirmOpen(true)
  }

  const confirmDeleteEntry = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await deleteHistoryEntry(target.id)
    showToast('success', '历史记录已删除')
  }

  return (
    <div className="flex-1 flex flex-col bg-transparent overflow-hidden">
      {/* Stats + filter toolbar */}
      <PageToolbar
        left={
          <div className="flex items-center gap-5 min-w-0">
            <div className="flex-shrink-0">
              <p className="text-xs text-fg-muted">累计收听</p>
              <p className="text-lg font-bold text-primary">{fmtDuration(totalSec)}</p>
            </div>
            <div className="flex-shrink-0">
              <p className="text-xs text-fg-muted">活跃天数</p>
              <p className="text-lg font-bold text-fg">{activeDays} 天</p>
            </div>
            {hasData && (
              <div className="flex items-center gap-2 ml-2 min-w-0">
                <SegmentedControl<TimeRange>
                  value={timeRange}
                  onChange={setTimeRange}
                  ariaLabel="时间范围"
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'today', label: '今天' },
                    { value: '7days', label: '7天' },
                    { value: '30days', label: '30天' }
                  ]}
                />
                {historyFormats.length > 0 && (
                  <AppSelect<string>
                    value={effectiveFilterFormat}
                    onChange={setFilterFormat}
                    ariaLabel="筛选格式"
                    options={[
                      { value: 'all', label: '全部格式' },
                      ...historyFormats.map((f) => ({ value: f, label: f.toUpperCase() }))
                    ]}
                  />
                )}
              </div>
            )}
          </div>
        }
        right={
          <button
            onClick={handleClear}
            disabled={!hasData}
            title={hasData ? '清空历史' : '暂无历史记录，无需清空'}
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空历史
          </button>
        }
      />

      {/* 近 7 日足迹：听书分钟 + 后台记忆整理 */}
      <div className="mx-4 mt-3 mb-1 panel-surface border border-line rounded-lg bg-surface/80 px-4 py-3">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-sm font-medium text-fg">近 7 日足迹</h2>
            <div className="flex items-center gap-3 text-[10px] text-fg-muted">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-sm bg-primary" />
                听书分钟
              </span>
              <span className="flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-primary" />
                记忆整理
              </span>
            </div>
          </div>
          {dreamFootprint.loading ? (
            <span className="text-[10px] text-fg-subtle">正在读取后台记忆足迹…</span>
          ) : dreamFootprint.error ? (
            <span className="text-[10px] text-fg-muted" title={dreamFootprint.error}>
              记忆足迹读取失败：{dreamFootprint.error}
            </span>
          ) : !dreamFootprint.enabled ? (
            <span className="text-[10px] text-fg-subtle">后台记忆未启用，暂无记忆足迹</span>
          ) : null}
        </div>
        <div className="flex items-end gap-2">
          {weeklyDays.map((d) => (
            <div key={d.date} className="flex-1 min-w-0 flex flex-col items-center gap-1">
              <span className="text-[10px] text-fg-subtle tabular-nums">{d.minutes}m</span>
              <div className="w-full h-16 flex items-end bg-surface-muted/40 rounded">
                <div
                  className="w-full bg-primary rounded-t"
                  style={{ height: `${d.heightPct}%` }}
                  title={`${d.label} · 听书 ${d.minutes} 分钟`}
                />
              </div>
              <span className="text-[10px] text-fg-muted whitespace-nowrap">{d.label}</span>
              <span
                className={`text-[10px] whitespace-nowrap ${
                  d.footprint ? 'text-primary' : 'text-fg-subtle'
                }`}
                title={
                  d.footprint
                    ? `${d.footprint.count} 次整理 · 整合 ${d.footprint.applied} 条 · 跨书 ${d.footprint.crossBook} 条`
                    : '当日无记忆整理足迹'
                }
              >
                {d.footprint
                  ? `整理${d.footprint.applied}·跨书${d.footprint.crossBook}`
                  : '无足迹'}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {!hasData ? (
          <div className="h-full flex items-center justify-center">
            <EmptyState
              icon={<HistoryIcon className="w-6 h-6" />}
              title="还没有收听记录"
              description="开始朗读一本书，或导入文本生成记录"
              action={
                <div className="flex gap-3">
                  <button
                    onClick={() => setCurrentView('shelf')}
                    className="btn-primary px-6 py-2.5"
                  >
                    <BookOpen className="w-4 h-4" /> 去书架
                  </button>
                  <button
                    onClick={() => setCurrentView('quicktext')}
                    className="btn-secondary px-6 py-2.5"
                  >
                    <FileText className="w-4 h-4" /> 快速文本
                  </button>
                </div>
              }
            />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {grouped.map(([day, entries]) => (
              <div key={day}>
                <div className="flex items-center gap-2 mb-2">
                  <div className="flex-1 h-px bg-line" />
                  <span className="text-xs text-fg-subtle px-2">{day}</span>
                  <div className="flex-1 h-px bg-line" />
                </div>
                <div className="flex flex-col gap-2">
                  {entries.map((e) => {
                    const book = books.find((b) => b.id === e.bookId)
                    return (
                      <div
                        key={e.id}
                        className="panel-surface flex items-start gap-3 px-4 py-3 border border-line rounded-lg hover:shadow-sm transition-shadow bg-surface/80"
                      >
                        <img
                          src={coverProtocolUrl(e.bookId)}
                          onError={(ev) => {
                            // 协议封面 404 时回退为按标题生成的占位图
                            ev.currentTarget.src = generateCoverDataUrl(
                              book?.title || e.bookTitle || '',
                              book?.author || ''
                            )
                          }}
                          alt=""
                          className="w-8 h-10 rounded flex-shrink-0 object-cover border border-line"
                        />
                        <div className="flex-shrink-0 text-xs text-fg-subtle whitespace-nowrap w-32">
                          {fmtTime(e.startTime)} · {fmtMinutes(e.durationSeconds)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-0.5">
                            <span className="text-sm font-medium text-fg truncate">
                              {e.bookTitle}
                            </span>
                            <span className="text-xs text-fg-subtle truncate">{e.chapterTitle}</span>
                          </div>
                          <p className="text-xs text-fg-muted line-clamp-1">
                            {e.contentPreview}
                          </p>
                          <p className="text-[10px] text-fg-subtle mt-1">
                            第 {e.startSentenceIndex + 1} →{' '}
                            {e.endSentenceIndex != null ? e.endSentenceIndex + 1 : '?'} 句
                          </p>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <button
                            onClick={() => handleContinue(e)}
                            className="p-1.5 text-primary hover:bg-primary/10 rounded"
                            title="继续播放"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => setDeleteTarget(e)}
                            className="p-1.5 text-fg-subtle hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                            title="删除此条记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这条记录"
        description="仅删除这条收听记录，不会影响书籍或进度。"
        danger
        onConfirm={() => void confirmDeleteEntry()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={clearConfirmOpen}
        title="清空收听历史"
        description="此操作不可撤销。"
        danger
        onConfirm={() => {
          setClearConfirmOpen(false)
          void clearHistory()
          showToast('success', '历史记录已清空')
        }}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </div>
  )
}
