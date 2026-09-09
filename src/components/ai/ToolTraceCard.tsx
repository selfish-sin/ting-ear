import { useState, type ReactNode } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Globe,
  GraduationCap,
  Loader2,
  Plug,
  X
} from 'lucide-react'
import type { AiSourceRef, AiToolTrace, AiWebSourceRef } from '../../global'
import { cn } from '../../utils/cn'

export function toolLabel(name: string): string {
  if (name === 'search_book') return '书内检索'
  if (name === 'search_nmem') return '知识库检索'
  if (name === 'web_search') return '联网搜索'
  if (name === 'academic_search') return '学术检索'
  if (name.startsWith('mcp_')) {
    const rest = name.slice(4)
    const idx = rest.indexOf('_')
    if (idx > 0) return `MCP·${rest.slice(0, idx)}·${rest.slice(idx + 1)}`
    return `MCP·${rest}`
  }
  return name
}

export function toolKind(name: string): 'book' | 'nmem' | 'web' | 'academic' | 'mcp' | 'other' {
  if (name === 'search_book') return 'book'
  if (name === 'search_nmem') return 'nmem'
  if (name === 'web_search') return 'web'
  if (name === 'academic_search') return 'academic'
  if (name.startsWith('mcp_')) return 'mcp'
  return 'other'
}

function ToolIcon({ name }: { name: string }) {
  const kind = toolKind(name)
  if (kind === 'mcp') return <Plug className="h-3.5 w-3.5 text-violet-600" />
  if (kind === 'web') return <Globe className="h-3.5 w-3.5 text-sky-600" />
  if (kind === 'academic') return <GraduationCap className="h-3.5 w-3.5 text-amber-600" />
  if (kind === 'nmem') return <Database className="h-3.5 w-3.5 text-indigo-500" />
  return <BookOpen className="h-3.5 w-3.5 text-emerald-600" />
}

function prettyBlock(raw?: string): string {
  if (!raw?.trim()) return ''
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

interface Props {
  index: number
  trace: AiToolTrace
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  academicSources?: AiWebSourceRef[]
  onNavigateSource?: (source: AiSourceRef) => void
  renderHits?: () => ReactNode
}

/**
 * Cherry Studio 风格：一步工具调用 = 名称 / 状态 / 参数 / 返回。
 * 默认收起（成功且已结束）；调用中或失败默认展开；用户点过之后听用户的。
 */
export default function ToolTraceCard({
  index,
  trace,
  renderHits
}: Props) {
  const running = trace.phase === 'running' || trace.summary === '调用中…'
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? (running || !trace.ok)
  const args = prettyBlock(trace.arguments)
  const result = prettyBlock(trace.result)
  const hasBody = Boolean(args || result || renderHits)

  return (
    <li className="rounded-lg border border-gray-200 bg-white/90 dark:border-dark-border dark:bg-dark-surface/70">
      <button
        type="button"
        onClick={() => hasBody && setUserOpen((v) => (v === null ? !open : !v))}
        className={cn(
          'flex w-full items-center gap-2 px-2.5 py-1.5 text-left',
          hasBody ? 'cursor-pointer' : 'cursor-default'
        )}
      >
        <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-gray-100 text-[10px] font-semibold text-gray-500 dark:bg-white/10">
          {index}
        </span>
        <ToolIcon name={trace.name} />
        <span className="text-xs font-medium text-gray-800 dark:text-gray-100">
          {toolLabel(trace.name)}
        </span>
        {running ? (
          <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
            <Loader2 className="h-3 w-3 animate-spin" />
            调用中
          </span>
        ) : (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px]',
              trace.ok
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300'
            )}
          >
            {trace.ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
            {trace.ok ? '完成' : '失败'}
          </span>
        )}
        {typeof trace.durationMs === 'number' && !running && (
          <span className="text-[10px] text-gray-400">{trace.durationMs}ms</span>
        )}
        {trace.summary && !running && (
          <span className="min-w-0 flex-1 truncate text-[10px] text-gray-500">{trace.summary}</span>
        )}
        {hasBody &&
          (open ? (
            <ChevronDown className="ml-auto h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
          ) : (
            <ChevronRight className="ml-auto h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
          ))}
      </button>
      {open && hasBody && (
        <div className="space-y-2 border-t border-gray-100 px-2.5 py-2 dark:border-dark-border">
          {args ? (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                如何调用
              </div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded-md bg-gray-950 px-2 py-1.5 text-[11px] leading-5 text-gray-100">
                {args}
              </pre>
            </div>
          ) : null}
          {result ? (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                返回结果
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-gray-50 px-2 py-1.5 text-[11px] leading-5 text-gray-700 dark:bg-black/30 dark:text-gray-200">
                {result}
              </pre>
            </div>
          ) : null}
          {renderHits ? <div>{renderHits()}</div> : null}
        </div>
      )}
    </li>
  )
}
