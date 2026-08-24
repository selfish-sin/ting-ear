import { useEffect, useMemo, useState, useRef } from 'react'
import {
  ScrollText,
  Trash2,
  Search,
  ChevronDown
} from 'lucide-react'
import { useLogStore } from '../stores/logStore'
import type { LogEntry } from '../global'
import { EmptyState } from './ui/EmptyState'
import { PageToolbar } from './ui/PageToolbar'
import { SegmentedControl } from './ui/SegmentedControl'
import { Switch } from './ui/Switch'
import { ConfirmDialog } from './ui/ConfirmDialog'

type LogLevelFilter = 'ALL' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'

interface LogsViewProps {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

const LEVEL_CSS = {
  ERROR: 'text-red-600 dark:text-red-400',
  WARN: 'text-yellow-600 dark:text-yellow-400',
  INFO: 'text-blue-500 dark:text-blue-400',
  DEBUG: 'text-gray-400 dark:text-gray-500'
}

/** 原始即时日志行：HH:mm:ss.SSS [LEVEL] source: message | details */
export function formatRawLogLine(log: LogEntry): string {
  const d = new Date(log.timestamp)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  const ms = String(d.getMilliseconds()).padStart(3, '0')
  let line = `${hh}:${mm}:${ss}.${ms} [${log.level}] ${log.source}: ${log.message}`
  if (log.details) line += ` | ${log.details}`
  if (log.context && Object.keys(log.context).length > 0) {
    try {
      line += ` | ${JSON.stringify(log.context)}`
    } catch {
      /* ignore */
    }
  }
  return line
}

export default function LogsView({ showToast }: LogsViewProps) {
  const { logs, loadLogs, clearLogs, levelFilter, setLevelFilter, searchKeyword, setSearchKeyword, getFilteredLogs } =
    useLogStore()
  const [autoScroll, setAutoScroll] = useState(true)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const prevLenRef = useRef(0)

  // 进入页时拉一次磁盘快照；之后只靠主进程实时推送 appendLog
  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  // 新日志到达时滚到底（原始 tail -f 体验）
  useEffect(() => {
    if (!autoScroll || !scrollRef.current) return
    if (logs.length === prevLenRef.current && prevLenRef.current !== 0) return
    prevLenRef.current = logs.length
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [logs, autoScroll])

  const handleScroll = () => {
    if (!scrollRef.current) return
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current
    setAutoScroll(scrollHeight - scrollTop - clientHeight < 40)
  }

  const filteredLogs = getFilteredLogs()
  // store 新→旧；显示改为旧→新（底部最新，像终端）
  const displayLogs = useMemo(() => [...filteredLogs].reverse(), [filteredLogs])

  const stats = useMemo(() => {
    const counts = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0 }
    const sourceCounts = new Map<string, number>()
    logs.forEach((l) => {
      counts[l.level]++
      sourceCounts.set(l.source, (sourceCounts.get(l.source) || 0) + 1)
    })
    const topSources = Array.from(sourceCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4)
    return { counts, total: logs.length, topSources }
  }, [logs])

  const handleClear = () => {
    setClearConfirmOpen(true)
  }

  const handleClearConfirmed = () => {
    setClearConfirmOpen(false)
    void clearLogs()
    showToast('success', '日志已清空')
  }

  const levels: Array<{ value: LogLevelFilter; label: string }> = [
    { value: 'ALL', label: '全部' },
    { value: 'ERROR', label: '错误' },
    { value: 'WARN', label: '警告' },
    { value: 'INFO', label: '信息' },
    { value: 'DEBUG', label: '调试' }
  ]

  return (
    <div className="flex-1 flex flex-col bg-transparent overflow-hidden">
      <PageToolbar
        left={
          <div className="flex items-center gap-2 min-w-0">
            <SegmentedControl
              value={levelFilter}
              onChange={setLevelFilter}
              ariaLabel="日志级别筛选"
              options={levels}
            />
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
              <input
                type="text"
                placeholder="搜索日志"
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                className="field-input pl-9 pr-3 py-1.5"
              />
            </div>
          </div>
        }
        right={
          <>
            <span className="text-[10px] text-emerald-600 dark:text-emerald-400 tabular-nums" title="主进程实时推送">
              ● LIVE
            </span>
            <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
              <Switch on={autoScroll} onChange={setAutoScroll} label="自动滚动" />
              <span>自动滚动</span>
            </div>
            <button
              type="button"
              onClick={handleClear}
              className="p-1.5 text-gray-400 hover:text-red-500 rounded"
              title="清空日志"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </>
        }
      />

      {/* 原始即时日志：纯文本行，新日志实时追加 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-raw-log-stream="true"
        className="panel-surface flex-1 overflow-y-auto font-mono text-[11px] leading-relaxed px-3 py-2 select-text bg-gray-50/50 dark:bg-black/20"
        style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
      >
        {displayLogs.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <EmptyState
              icon={<ScrollText className="w-6 h-6" />}
              title="暂无日志"
              description="新日志会即时出现在这里"
            />
          </div>
        ) : (
          displayLogs.map((log) => (
            <div key={log.id} className={LEVEL_CSS[log.level]} data-log-id={log.id}>
              {formatRawLogLine(log)}
            </div>
          ))
        )}
      </div>

      {/* Bottom stats bar */}
      <div className="panel-chrome flex items-center gap-4 px-4 py-2 border-t border-gray-100 dark:border-gray-800 bg-gray-50 dark:bg-gray-900 text-[11px] flex-shrink-0">
        <span className="text-gray-400">
          共 <b className="text-gray-600 dark:text-gray-300">{stats.total}</b> 条
        </span>
        <span className={LEVEL_CSS.ERROR}>错误 {stats.counts.ERROR}</span>
        <span className={LEVEL_CSS.WARN}>警告 {stats.counts.WARN}</span>
        <span className={LEVEL_CSS.INFO}>信息 {stats.counts.INFO}</span>
        <span className={LEVEL_CSS.DEBUG}>调试 {stats.counts.DEBUG}</span>
        <span className="text-gray-300 dark:text-gray-600 mx-1">|</span>
        {stats.topSources.map(([src, n]) => (
          <span key={src} className="text-gray-400">{src}:{n}</span>
        ))}
        <div className="flex-1" />
        <button
          onClick={() => {
            setAutoScroll(true)
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
          }}
          className={`flex items-center gap-1 hover:text-primary transition-colors ${autoScroll ? 'text-primary' : 'text-gray-400'}`}
          title={autoScroll ? '自动滚动中' : '点击滚动到底部'}
        >
          <ChevronDown className="w-3 h-3" />
          {autoScroll ? '自动' : '底部'}
        </button>
      </div>

      <ConfirmDialog
        open={clearConfirmOpen}
        title="清空所有日志"
        description="确定要清空所有日志吗？此操作不可撤销。"
        danger
        confirmLabel="清空"
        onConfirm={handleClearConfirmed}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </div>
  )
}
