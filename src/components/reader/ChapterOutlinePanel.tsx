import { memo, useEffect, useRef, useState } from 'react'
import { Loader2, PanelLeftClose, PanelLeftOpen, RotateCw, Check, Copy } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import { MarkdownTable } from '../ui/MarkdownTable'
import { normalizeMathDelimiters } from '../../utils/mathDelimiters'
import type { ChapterOutlineRecord } from '../../global'
import type { StructuredChapter } from '../../global'

/** 字数选择器选项：自动 = 按章节字符数智能路由；其余为手动覆盖 */
const LENGTH_OPTIONS = [
  { value: 0, label: '自动' },
  { value: 100, label: '100' },
  { value: 500, label: '500' },
  { value: 1000, label: '1000' },
  { value: 2000, label: '2000' },
  { value: 5000, label: '5000' }
] as const

interface ChapterOutlinePanelProps {
  chapter: StructuredChapter
  record?: ChapterOutlineRecord
  loading?: boolean
  generating?: boolean
  /** 0–100 生成进度（伪进度或完成时的 100） */
  progress?: number
  error?: string | null
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** 生成大纲；force=true 覆盖已有缓存（重新生成）；summaryLength=0 自动，>0 手动覆盖 */
  onGenerate: (force: boolean, summaryLength?: number) => void
  /** 顶部插槽（当前用于「人物与概念」面板），避免再开一列侧栏 */
  extra?: React.ReactNode
}

function ChapterOutlinePanelImpl({
  chapter,
  record,
  loading = false,
  generating = false,
  progress,
  error,
  collapsed = false,
  onCollapsedChange,
  onGenerate,
  extra
}: ChapterOutlinePanelProps) {
  const [elapsed, setElapsed] = useState(0)
  const [selectedLength, setSelectedLength] = useState(0) // 0 = 自动
  const timerRef = useRef<ReturnType<typeof setInterval>>()

  useEffect(() => {
    if (!generating) {
      if (timerRef.current) clearInterval(timerRef.current)
      return
    }
    setElapsed(0)
    timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [generating])

  if (collapsed) {
    return (
      <aside className="panel-surface flex h-full w-7 flex-shrink-0 flex-col items-center border-r border-line bg-surface/80 pt-2">
        <button type="button" className="icon-btn h-6 w-6" title="展开本章简述" onClick={() => onCollapsedChange?.(false)}>
          <PanelLeftOpen className="h-3.5 w-3.5" />
        </button>
        {(loading || generating) && <Loader2 className="mt-2 h-3 w-3 animate-spin text-primary" />}
      </aside>
    )
  }

  void chapter // 保留参数以兼容调用方签名

  const hasRecord = Boolean(
    record && (record.status === 'generated' || record.status === 'short_chapter')
  )
  const regenerate = () => {
    if (generating) return
    // 有缓存 → force=true（重新生成）；无缓存 → force=false（缓存 miss 才生成，不浪费）
    // 选了手动字数时，summaryLength 透传到生成器覆盖智能路由
    onGenerate(hasRecord, selectedLength || undefined)
  }

  const progressPct = Math.max(0, Math.min(100, progress ?? (generating ? 8 : 0)))
  const busy = generating

  return (
    <aside className="outline-panel panel-surface flex h-full w-56 flex-shrink-0 flex-col border-r border-line bg-surface/80 sm:w-60">
      {/* Header */}
      <div className="flex min-h-9 items-center justify-between border-b border-line">
        <span className="px-3 text-[11px] font-medium text-fg-muted">本章简述</span>
        <div className="flex items-center">
          {record?.summary && (
            <button
              type="button"
              className="icon-btn h-7 w-7"
              title="复制简述原文"
              onClick={() => {
                void navigator.clipboard.writeText(record.summary ?? '')
              }}
            >
              <Copy className="h-3 w-3" />
            </button>
          )}
          <button type="button" className="icon-btn h-7 w-7 mx-0.5" title="收起本章简述" onClick={() => onCollapsedChange?.(true)}><PanelLeftClose className="h-3 w-3" /></button>
        </div>
      </div>

      {extra && <div className="px-2 pt-2">{extra}</div>}

      <div className="flex min-h-0 flex-1 flex-col">
        {/* 字数选择器 */}
        <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
          <span className="shrink-0 text-[10px] text-fg-subtle">字数</span>
          <div className="flex flex-wrap gap-0.5">
            {LENGTH_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={
                  'rounded px-1.5 py-0.5 text-[10px] transition-colors ' +
                  (selectedLength === opt.value
                    ? 'bg-primary text-white'
                    : 'text-fg-muted hover:bg-surface-muted dark:hover:bg-surface/5')
                }
                onClick={() => setSelectedLength(opt.value)}
                disabled={busy}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        {generating && (
          <div className="border-b border-line px-3 py-2" data-outline-progress="true">
            <div className="flex items-center justify-between text-[10px] text-fg-muted">
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
                正在生成本章简述
              </span>
              <span className="tabular-nums">{Math.round(progressPct)}% · {elapsed}s</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <p className="mt-1 text-[9px] leading-snug text-fg-subtle">
              生成仍在后台进行，可继续阅读；完成后会自动显示结果
            </p>
          </div>
        )}
        {/* 仅首次无缓存时显示加载条，避免已有简述时闪烁 */}
        {!generating && loading && !record?.summary && (
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[10px] text-fg-subtle">
            <Loader2 className="h-3 w-3 animate-spin" />
            加载简述缓存…
          </div>
        )}
        {error && (
          <div className="border-b border-red-100 px-3 py-2 text-[10px] leading-relaxed text-red-500 dark:border-red-900/40">
            {error}
          </div>
        )}
        {record?.status === 'short_chapter' && (
          <div className="border-b border-line px-3 py-2 text-[10px] text-fg-muted">
            本章较短，无需简述
          </div>
        )}
        {record?.summary ? (
          <div
            className="min-h-0 flex-1 select-text overflow-y-auto px-3 py-2"
            onDragStart={(event) => event.preventDefault()}
          >
            <div className="ai-markdown text-[13px] leading-relaxed text-fg">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
                components={{ table: MarkdownTable }}
              >
                {normalizeMathDelimiters(record.summary)}
              </ReactMarkdown>
            </div>
          </div>
        ) : (
          !generating && !loading && !error && record?.status !== 'short_chapter' && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-[10px] text-fg-subtle">
              <p>本章尚未生成简述</p>
              <p className="text-fg-subtle">展开时自动生成</p>
            </div>
          )
        )}
        <button
          type="button"
          className="mx-2 mb-2 inline-flex items-center justify-center gap-1.5 rounded border border-line px-2 py-1.5 text-[10px] text-fg-muted hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50  dark:hover:bg-surface/5"
          onClick={regenerate}
          disabled={busy}
        >
          {busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : record?.status === 'generated' || record?.status === 'short_chapter' ? (
            <RotateCw className="h-3 w-3" />
          ) : (
            <Check className="h-3 w-3" />
          )}
          {busy
            ? `生成中 ${Math.round(progressPct)}%`
            : record?.status === 'generated' || record?.status === 'short_chapter'
              ? '重新生成'
              : '生成简述'}
        </button>
      </div>
    </aside>
  )
}

/**
 * memo：AiReaderView 订阅 currentSentenceIndex（朗读/点句每句变化都会重渲染整棵阅读器树），
 * 简述面板 props 不含句子索引，包 memo 后 ReactMarkdown 不再被无谓重 parse。
 */
const ChapterOutlinePanel = memo(ChapterOutlinePanelImpl)
export default ChapterOutlinePanel
