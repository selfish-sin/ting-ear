import { useState, type ReactNode } from 'react'
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Globe,
  GraduationCap,
  Loader2,
  Plug,
  Search,
  Wrench
} from 'lucide-react'
import type { AiChatMessage, AiSourceRef, AiToolTrace, AiWebSourceRef } from '../../global'
import CitationPopover from './CitationPopover'
import ReasoningBlock from './ReasoningBlock'
import ToolTraceCard, { toolKind } from './ToolTraceCard'
import { useSettingsStore } from '../../stores/settingsStore'
import { cn } from '../../utils/cn'
import { openExternalUrl } from '../../utils/openExternalUrl'
import { shouldShowEvidenceChips } from '../../utils/evidenceChips'

interface EvidencePanelProps {
  status?: AiChatMessage['retrievalStatus']
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  webSearchUsed?: boolean
  toolTraces?: AiToolTrace[]
  error?: string
  reasoning?: string
  streaming?: boolean
  /** card=完整过程卡；chips=只保留摘要胶囊 */
  variant?: 'card' | 'chips'
  onNavigateSource?: (source: AiSourceRef) => void
}

const ACADEMIC_PROVIDERS = new Set(['semantic-scholar', 'sciverse'])

function isAcademic(s: AiWebSourceRef): boolean {
  if (ACADEMIC_PROVIDERS.has(s.provider)) return true
  const t = (s.sourceType || '').toLowerCase()
  return t.includes('学术') || t.includes('论文') || t.includes('scholar')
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
 * 本轮过程：思考 → 工具调用（参数/结果）→ 引用摘要。
 */
export default function EvidencePanel({
  status,
  sources = [],
  webSources = [],
  webSearchUsed = false,
  toolTraces = [],
  error,
  reasoning,
  streaming = false,
  variant = 'card',
  onNavigateSource = () => undefined
}: EvidencePanelProps) {
  const academicSources = webSources.filter(isAcademic)
  const plainWebSources = webSources.filter((s) => !isAcademic(s))
  const mcpTraces = toolTraces.filter((t) => toolKind(t.name) === 'mcp')
  const otherTraces = toolTraces.filter((t) => toolKind(t.name) !== 'mcp')
  /** 联网开关状态：开关开着但本轮未调用 ≠ 未联网，文案要区分 */
  const webEnabled = useSettingsStore((s) => s.settings.ai?.webSearch?.enabled ?? false)

  const isSearching = status === 'searching'
  const hasError = status === 'error' || status === 'offline'
  const hasBook = sources.length > 0
  const hasWeb = plainWebSources.length > 0
  const hasAcademic = academicSources.length > 0
  const hasMcp = mcpTraces.length > 0
  const hasAnyTrace = toolTraces.length > 0
  const hasReasoning = Boolean(reasoning?.trim())
  const hasAnyEvidence = hasBook || hasWeb || hasAcademic || hasMcp || hasAnyTrace || webSearchUsed || hasReasoning

  // 完全无检索/工具/思考时不占位（纯闲聊）
  if (!isSearching && !hasError && !hasAnyEvidence && status !== 'done' && status !== 'skipped') {
    return null
  }
  if (!isSearching && !hasError && !hasAnyEvidence && !status) {
    return null
  }

  const [expanded, setExpanded] = useState(
    hasBook || hasWeb || hasAcademic || hasMcp || (hasAnyTrace && toolTraces.some((t) => !t.ok))
  )

  // chips 模式：纯闲聊 0 命中时不画「书内 0 / 未调用」，在构建胶囊前就提前隐藏
  const showChips = shouldShowEvidenceChips({
    sourceCount: sources.length,
    webSourceCount: webSources.length,
    toolTraceCount: toolTraces.length,
    webSearchUsed,
    retrievalStatus: status
  })
  if (variant === 'chips' && !showChips) {
    return null
  }

  const chips: Array<{ key: string; label: string; tone: string; icon: ReactNode; title?: string }> = []
  if (isSearching) {
    chips.push({
      key: 'searching',
      label: '检索中…',
      tone: 'bg-primary/10 text-primary',
      icon: <Loader2 className="h-3 w-3 animate-spin" />
    })
  }
  chips.push({
    key: 'book',
    label: hasBook ? `书内 ${sources.length}` : status === 'offline' ? '书内·离线' : '书内 0',
    tone: hasBook
      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
      : 'bg-gray-100 text-gray-500 dark:bg-dark-muted dark:text-gray-400',
    icon: <BookOpen className="h-3 w-3" />
  })
  chips.push({
    key: 'web',
    label: hasWeb
      ? `联网 ${plainWebSources.length}`
      : webSearchUsed
        ? '联网 0'
        : webEnabled
          ? '未调用'
          : '未联网',
    title: hasWeb
      ? `本轮用了联网搜索，命中 ${plainWebSources.length} 条`
      : webSearchUsed
        ? '本轮调用了联网搜索，但无可用结果'
        : webEnabled
          ? '联网开关已开启，本轮模型未调用联网工具'
          : '联网开关已关闭',
    tone:
      hasWeb || webSearchUsed
        ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300'
        : 'bg-gray-100 text-gray-500 dark:bg-dark-muted dark:text-gray-400',
    icon: <Globe className="h-3 w-3" />
  })
  if (hasAcademic || otherTraces.some((t) => toolKind(t.name) === 'academic')) {
    chips.push({
      key: 'academic',
      label: hasAcademic ? `学术 ${academicSources.length}` : '学术 0',
      tone: hasAcademic
        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-300'
        : 'bg-gray-100 text-gray-500 dark:bg-dark-muted dark:text-gray-400',
      icon: <GraduationCap className="h-3 w-3" />
    })
  }
  if (hasMcp || mcpTraces.length > 0) {
    chips.push({
      key: 'mcp',
      label: hasMcp ? `MCP ${mcpTraces.length}` : 'MCP 0',
      tone: hasMcp
        ? 'bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-300'
        : 'bg-gray-100 text-gray-500 dark:bg-dark-muted dark:text-gray-400',
      icon: <Plug className="h-3 w-3" />
    })
  }
  if (otherTraces.length > 0 && !hasBook && !webSearchUsed) {
    // 有工具痕迹但上面没盖住时补一条
  }
  if (toolTraces.length > 0) {
    chips.push({
      key: 'tools',
      label: `工具 ${toolTraces.length}`,
      tone: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300',
      icon: <Wrench className="h-3 w-3" />
    })
  }

  const canExpand =
    hasBook || hasWeb || hasAcademic || hasMcp || toolTraces.length > 0 || Boolean(error)

  if (variant === 'chips') {
    return (
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {chips.map((c) => (
          <span
            key={c.key}
            title={c.title}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${c.tone}`}
          >
            {c.icon}
            {c.label}
          </span>
        ))}
      </div>
    )
  }

  return (
    <div className="mb-2 rounded-md border border-gray-200 bg-gray-50 text-xs text-gray-600 dark:border-dark-border dark:bg-dark-muted dark:text-gray-300">
      <div className="flex items-start gap-2 px-2.5 py-2">
        {isSearching ? (
          <Loader2 className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 animate-spin text-primary" />
        ) : hasError ? (
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-red-500" />
        ) : (
          <Search className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-600" />
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1">
            <span className="font-medium text-gray-700 dark:text-gray-200">本轮过程</span>
            {hasError && (
              <span className="text-[10px] text-red-500">
                {error || (status === 'offline' ? '知识库离线' : '检索异常')}
              </span>
            )}
            {!isSearching && !hasBook && !hasWeb && !hasAcademic && !hasMcp && (
              <span className="text-[10px] text-gray-400">
                {webSearchUsed
                  ? '已检索但无命中片段'
                  : '未引用外部片段（可能仅用本章正文）'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {chips.map((c) => (
              <span
                key={c.key}
                title={c.title}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${c.tone}`}
              >
                {c.icon}
                {c.label}
              </span>
            ))}
            {canExpand && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex flex-shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10"
                title={expanded ? '收起详情' : '展开引用详情'}
              >
                {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                {expanded ? '收起' : '展开详情'}
              </button>
            )}
          </div>
        </div>
      </div>

      {(hasReasoning || toolTraces.length > 0) && (
        <div className="space-y-2 border-t border-gray-200 px-2.5 py-2 dark:border-dark-border">
          {hasReasoning ? (
            <ReasoningBlock reasoning={reasoning || ''} defaultOpen={streaming} />
          ) : null}
          {toolTraces.length > 0 && (
            <ol className="space-y-1.5">
              {toolTraces.map((t, i) => (
                <ToolTraceCard
                  key={`trace-${i}-${t.name}-${t.phase || 'done'}`}
                  index={i + 1}
                  trace={t}
                  renderHits={
                      (t.name === 'search_book' || t.name === 'search_nmem') && sources.length > 0
                      ? () => (
                          <ul className="space-y-1">
                            {sources.map((source) => (
                              <li
                                key={`book-src-${source.index}-${source.memoryId}`}
                                className="flex items-start gap-1.5"
                              >
                                <BookOpen className="mt-0.5 h-3 w-3 flex-shrink-0 text-emerald-600" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <CitationPopover source={source} onNavigate={onNavigateSource} />
                                    <span className="font-medium text-gray-800 dark:text-gray-100">
                                      {source.chapterTitle ||
                                        (source.chapterIndex < 0
                                          ? '全书'
                                          : `第 ${source.chapterIndex + 1} 章`)}
                                    </span>
                                    {Number.isFinite(source.score) && source.score > 0 && (
                                      <span className="text-[10px] text-gray-400">
                                        相关度 {(source.score * 100).toFixed(0)}%
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-0.5 line-clamp-2 text-[11px] leading-5 text-gray-500 dark:text-gray-400">
                                    {source.content}
                                  </p>
                                  <button
                                    type="button"
                                    onClick={() => onNavigateSource(source)}
                                    className="mt-1 text-[10px] font-medium text-primary hover:opacity-80"
                                  >
                                    定位原文
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )
                      : t.name === 'web_search' && plainWebSources.length > 0
                        ? () => <WebSourceList sources={plainWebSources} />
                        : t.name === 'academic_search' && academicSources.length > 0
                          ? () => <WebSourceList sources={academicSources} academic />
                          : undefined
                  }
                />
              ))}
            </ol>
          )}
        </div>
      )}

      {expanded && canExpand && toolTraces.length === 0 && (
        <div className="space-y-2.5 border-t border-gray-200 px-2.5 py-2 dark:border-dark-border">

          {/* 书内（无工具痕迹时的旧块保留，避免行为回退） */}
          {hasBook && toolTraces.length === 0 && (
            <section>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                书内记忆（Nowledge Mem / 本地向量）
              </div>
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
                          <CitationPopover source={source} onNavigate={onNavigateSource} />
                          <span className="font-medium text-gray-800 dark:text-gray-100">
                            {source.chapterTitle ||
                              (source.chapterIndex < 0
                                ? '全书'
                                : `第 ${source.chapterIndex + 1} 章`)}
                          </span>
                          {Number.isFinite(source.score) && source.score > 0 && (
                            <span className="text-[10px] text-gray-400">
                              相关度 {(source.score * 100).toFixed(0)}%
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] leading-5 text-gray-500 dark:text-gray-400">
                          {source.content}
                        </p>
                        <button
                          type="button"
                          onClick={() => onNavigateSource(source)}
                          className="mt-1 text-[10px] font-medium text-primary hover:opacity-80"
                        >
                          定位原文
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 联网（无工具痕迹时兜底） */}
          {(hasWeb || webSearchUsed) && toolTraces.length === 0 && (
            <section>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                联网搜索
              </div>
              {plainWebSources.length === 0 ? (
                <p className="text-[10px] text-gray-400">已调用联网，但未命中可用结果</p>
              ) : (
                <WebSourceList sources={plainWebSources} />
              )}
            </section>
          )}

          {/* 学术（无工具痕迹时兜底） */}
          {hasAcademic && toolTraces.length === 0 && (
            <section>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                学术检索
              </div>
              <WebSourceList sources={academicSources} academic />
            </section>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 联网/学术来源**逐条列表**（替代原胶囊）：编号与回答正文里的 [W1]/[A1] 对齐，
 * 标题 + 摘要 + 域名/类型 + 打开链接一眼看清「本轮是哪几条」。
 * 展开详情与工具痕迹命中区共用，避免"看得到计数、看不到内容"。
 */
function WebSourceList({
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
