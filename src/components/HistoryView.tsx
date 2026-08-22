import { useEffect, useMemo, useState } from 'react'
import { History as HistoryIcon, Trash2, Play, BookOpen, FileText } from 'lucide-react'
import { useHistoryStore } from '../stores/historyStore'
import { useBookStore } from '../stores/bookStore'
import { PageToolbar } from './ui/PageToolbar'
import { EmptyState } from './ui/EmptyState'
import { SegmentedControl } from './ui/SegmentedControl'
import { AppSelect } from './ui/AppSelect'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { coverProtocolUrl, generateCoverDataUrl } from '../utils/coverGenerator'
import type { BookData, HistoryEntry } from '../global'

interface HistoryViewProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
  onContinueReading: (
    book: BookData,
    sentenceIndex: number,
    range: { start: number; end: number } | null
  ) => void
}

type TimeRange = 'all' | 'today' | '7days' | '30days'

export default function HistoryView({ showToast, onContinueReading }: HistoryViewProps) {
  const {
    history,
    loadHistory,
    clearHistory,
    deleteHistoryEntry,
    getTotalDurationSeconds,
    getActiveDays
  } = useHistoryStore()
  const { books, setCurrentView } = useBookStore()
  const [timeRange, setTimeRange] = useState<TimeRange>('all')
  const [filterFormat, setFilterFormat] = useState<string>('all')
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<HistoryEntry | null>(null)

  // Reload when navigating to this tab
  useEffect(() => {
    loadHistory()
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
              <p className="text-xs text-gray-500 dark:text-gray-400">累计收听</p>
              <p className="text-lg font-bold text-primary">{fmtDuration(totalSec)}</p>
            </div>
            <div className="flex-shrink-0">
              <p className="text-xs text-gray-500 dark:text-gray-400">活跃天数</p>
              <p className="text-lg font-bold text-gray-700 dark:text-gray-200">{activeDays} 天</p>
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
                  <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
                  <span className="text-xs text-gray-400 px-2">{day}</span>
                  <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
                </div>
                <div className="flex flex-col gap-2">
                  {entries.map((e) => {
                    const book = books.find((b) => b.id === e.bookId)
                    return (
                      <div
                        key={e.id}
                        className="panel-surface flex items-start gap-3 px-4 py-3 border border-gray-200 dark:border-gray-700 rounded-lg hover:shadow-sm transition-shadow bg-white/80 dark:bg-dark-surface/80"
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
                          className="w-8 h-10 rounded flex-shrink-0 object-cover border border-gray-100 dark:border-gray-800"
                        />
                        <div className="flex-shrink-0 text-xs text-gray-400 whitespace-nowrap w-32">
                          {fmtTime(e.startTime)} · {fmtMinutes(e.durationSeconds)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-0.5">
                            <span className="text-sm font-medium text-gray-700 dark:text-gray-200 truncate">
                              {e.bookTitle}
                            </span>
                            <span className="text-xs text-gray-400 truncate">{e.chapterTitle}</span>
                          </div>
                          <p className="text-xs text-gray-500 dark:text-gray-400 line-clamp-1">
                            {e.contentPreview}
                          </p>
                          <p className="text-[10px] text-gray-400 mt-1">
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
                            className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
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
