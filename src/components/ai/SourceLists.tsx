/**
 * 来源列表渲染（渲染层单点）：联网/学术逐条编号列表 + 书内片段列表。
 *
 * 供 `ToolTraceCard`（聊天区时间线工具卡）与 `EvidencePanel`（本轮过程卡）共用——
 * 曾出现「同一种命中内容两套渲染」：EvidencePanel 内部有列表，而聊天区实际走
 * `ChatMessages → TimelineStep → ToolTraceCard` 那条路径，导致展开后只剩裸 JSON。
 */
import { BookOpen, ExternalLink, GraduationCap, Globe } from 'lucide-react'
import type { AiSourceRef, AiWebSourceRef } from '../../global'
import CitationPopover from './CitationPopover'
import { cn } from '../../utils/cn'
import { openExternalUrl } from '../../utils/openExternalUrl'

/** 学术来源判定（渲染层单点）：kind / provider / sourceType 三选一命中 */
export function isAcademicWebSourceRef(source: AiWebSourceRef): boolean {
  if (source.kind === 'academic') return true
  if (source.provider === 'semantic-scholar' || source.provider === 'sciverse') return true
  const type = (source.sourceType || '').toLowerCase()
  return type.includes('学术') || type.includes('论文') || type.includes('scholar')
}

function hostLabel(url: string, title: string): string {
  if (!url) return title || '未知来源'
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return title || url
  }
}

/**
 * 联网/学术来源逐条列表：`[W1]` 编号与回答正文引用对齐 + 标题 + 摘要 + 域名/类型 + 打开链接。
 * 一眼看清「本轮是哪几条、各是什么」。
 */
export function WebSourceList({
  sources,
  academic = false
}: {
  sources: AiWebSourceRef[]
  academic?: boolean
}) {
  if (sources.length === 0) return null
  const badgeTone = academic
    ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
    : 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300'
  return (
    <ol className="space-y-1.5">
      {sources.map((source) => (
        <li
          key={`web-src-${source.index}-${source.url || source.title}`}
          className="rounded-md border border-gray-100 bg-white/80 px-2 py-1.5 dark:border-dark-border dark:bg-dark-surface/60"
        >
          <div className="flex items-start gap-1.5">
            <span
              className={cn(
                'mt-0.5 inline-flex flex-shrink-0 items-center rounded border px-1 text-[9px] font-semibold',
                badgeTone
              )}
            >
              {source.citeKey || `W${source.index}`}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                {academic ? (
                  <GraduationCap className="h-3 w-3 flex-shrink-0 text-amber-600" />
                ) : (
                  <Globe className="h-3 w-3 flex-shrink-0 text-sky-600" />
                )}
                <span className="text-[11px] font-medium text-gray-800 dark:text-gray-100">
                  {source.title}
                </span>
                <span className="text-[10px] text-gray-400">
                  {hostLabel(source.url, source.title)}
                </span>
                <span className="text-[10px] text-gray-400">· {source.sourceType}</span>
                {source.provider && (
                  <span className="text-[10px] text-gray-400">· {source.provider}</span>
                )}
              </div>
              {source.snippet && (
                <p className="mt-0.5 max-h-24 overflow-y-auto whitespace-pre-wrap text-[11px] leading-5 text-gray-500 dark:text-gray-400">
                  {source.snippet}
                </p>
              )}
              {source.url && (
                <button
                  type="button"
                  onClick={() => openExternalUrl(source.url)}
                  className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-primary hover:opacity-80"
                >
                  <ExternalLink className="h-3 w-3" />
                  打开原始链接
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** 书内片段列表（nmem / 本地向量）：章节 + 相关度 + 片段正文 + 定位原文 */
export function BookSourceList({
  sources,
  onNavigate
}: {
  sources: AiSourceRef[]
  onNavigate?: (source: AiSourceRef) => void
}) {
  if (sources.length === 0) return null
  return (
    <ul className="space-y-1.5">
      {sources.map((source) => (
        <li
          key={`book-src-${source.index}-${source.memoryId}`}
          className="rounded-md border border-gray-100 bg-white/80 px-2 py-1.5 dark:border-dark-border dark:bg-dark-surface/60"
        >
          <div className="flex items-start gap-1.5">
            <BookOpen className="mt-0.5 h-3 w-3 flex-shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1">
                <CitationPopover source={source} onNavigate={onNavigate ?? (() => undefined)} />
                <span className="font-medium text-gray-800 dark:text-gray-100">
                  {source.chapterTitle ||
                    (source.chapterIndex < 0 ? '全书' : `第 ${source.chapterIndex + 1} 章`)}
                </span>
                {Number.isFinite(source.score) && source.score > 0 && (
                  <span className="text-[10px] text-gray-400">
                    相关度 {(source.score * 100).toFixed(0)}%
                  </span>
                )}
              </div>
              <p className="mt-0.5 line-clamp-3 text-[11px] leading-5 text-gray-500 dark:text-gray-400">
                {source.content}
              </p>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate(source)}
                  className="mt-1 text-[10px] font-medium text-primary hover:opacity-80"
                >
                  定位原文
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}
