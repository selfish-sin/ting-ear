import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  Library,
  Pencil,
  RefreshCw,
  Square,
  Trash2,
  Volume2
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  AiAskContextSummary,
  AiChatMessage,
  AiChatNoteRef,
  AiSourceRef,
  AiTurnStep,
  AiWebSourceRef
} from '../../global'
import { GLOBAL_CHAT_BOOK_ID } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { cn } from '../../utils/cn'
import { findWebSource, withCitationLinks } from '../../utils/aiCitations'
import { normalizeMathDelimiters } from '../../utils/mathDelimiters'
import { hydrateTurnSteps } from '../../utils/aiTurnSteps'
import { openExternalUrl } from '../../utils/openExternalUrl'
import { EmptyState } from '../ui/EmptyState'
import { MarkdownTable } from '../ui/MarkdownTable'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import CitationPopover from './CitationPopover'
import EvidencePanel from './EvidencePanel'
import ReasoningBlock from './ReasoningBlock'
import ToolTraceCard from './ToolTraceCard'
import WebCitationPopover from './WebCitationPopover'

/** 首屏只画最近若干条，避免打开侧栏时 markdown 全量提交卡成未响应 */
export const CHAT_INITIAL_VISIBLE = 40

/** 空状态里的启动提问芯片 */
const STARTER_PROMPTS = ['这一章在讲什么？', '有哪些关键概念或人物？', '用更简单的话解释这一章']

/** 全库对话页的启动提问芯片：不带「这一章」类书内指代，直接发送也能得到有意义的全库检索回答 */
const GLOBAL_STARTER_PROMPTS = [
  '总结一下我全部藏书各自的主题',
  '我的书里有哪些互相冲突的观点？',
  '在所有书里找一找反复出现的概念或母题'
]

/** 全库页专属欢迎区：与书内侧栏的紧凑空态区分，避免整页只剩中央一小块内容 */
function GlobalChatWelcome({ onStarter }: { onStarter?: (text: string) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center py-5 text-center">
      <div className="relative mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary shadow-soft">
        <div className="pointer-events-none absolute inset-0 rounded-xl bg-primary/10 blur-lg" />
        <Library className="relative h-5 w-5" />
      </div>
      <p className="text-[10px] font-medium tracking-[0.2em] text-primary">全库问答 · 跨书检索</p>
      <h2 className="mt-1.5 text-xl font-semibold text-fg">和整座书架聊一聊</h2>
      <p className="mt-1.5 max-w-md text-[13px] leading-5 text-fg-muted">
        一次提问检索全部藏书，跨书比对观点；回答里的引用可以点开，直接跳回原书位置。
      </p>
      <div className="mt-5 w-full space-y-1.5 text-left">
        <p className="px-1 text-[11px] font-medium text-fg-subtle">试试这样问</p>
        {GLOBAL_STARTER_PROMPTS.map((text, index) => (
          <button
            key={text}
            type="button"
            onClick={() => onStarter?.(text)}
            className="group flex w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-left text-[13px] text-fg transition-colors duration-150 hover:border-primary/40 hover:bg-primary/5"
          >
            <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-primary/10 text-[10px] font-semibold text-primary">
              0{index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate">{text}</span>
            <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0 text-fg-subtle transition-colors group-hover:text-primary" />
          </button>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-fg-subtle">也可以直接在下方输入问题</p>
    </div>
  )
}

interface ChatMessagesProps {
  messages: AiChatMessage[]
  isStreaming: boolean
  onNavigateSource?: (source: AiSourceRef) => void
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
  onCopy?: (messageId: string, text?: string) => Promise<boolean>
  onDelete?: (messageId: string) => Promise<void>
  onEdit?: (messageId: string, newText: string) => Promise<boolean>
  onRegenerate?: (messageId: string) => Promise<boolean>
  onRetry?: (messageId: string) => Promise<boolean>
  /** 空状态启动芯片点击回调（由 panel 传入 sendMessage） */
  onStarter?: (text: string) => void
  /** 推荐跟进问题点击回调（由 Panel 传入：填入输入框，不直接发送） */
  onSuggestion?: (text: string) => void
  /** 换一批：重新生成最后一条助手消息的推荐追问 */
  onRegenerateSuggestions?: (assistantMessageId: string) => void
  /** 每条助手消息当前选中的回答版本（0=最新，>=1 对应 versions[i-1]） */
  selectedVersionMap?: Record<string, number>
  /** 切换某条助手消息的展示版本 */
  onSelectVersion?: (messageId: string, versionIndex: number) => void
  /** 页面形态变体：global=全库对话页（空态用全库文案与全库向示例问题） */
  variant?: 'book' | 'global'
  /**
   * [T]/[K] 回跳：kind=transcript 时 index 是口述段编号（0=整场），
   * kind=memory 时是记忆编号；summary 是这条提问落盘的范围。
   */
  onNavigateAsk?: (kind: 'transcript' | 'memory', index: number, summary: AiAskContextSummary) => void
}

const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  sources,
  webSources,
  notes,
  askContext,
  onNavigateSource,
  onNavigateAsk
}: {
  content: string
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  /** 本轮注入的笔记：用于把 [M1] 渲染成带原文提示的角标 */
  notes?: AiChatNoteRef[]
  /** 本轮提问带的口述/记忆范围：[T1]/[K1] 转成可点编号 */
  askContext?: AiAskContextSummary
  onNavigateSource: (source: AiSourceRef) => void
  onNavigateAsk?: (kind: 'transcript' | 'memory', index: number, summary: AiAskContextSummary) => void
}) {
  // 缓存引用链接转换结果：content/sources/webSources/notes/askContext 不变时不重算
  const markedContent = useMemo(
    () =>
      normalizeMathDelimiters(
        withCitationLinks(content, sources || [], webSources || [], notes?.length ?? 0, {
          transcriptCount: askContext?.transcriptRefs?.length ?? 0,
          memoryCount: askContext?.memoryRefs?.length ?? 0
        })
      ),
    [content, sources, webSources, notes, askContext]
  )
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
      components={{
        a: ({ href, children }) => {
          const bookMatch = /^#ting-ear-citation-(\d+)$/.exec(href || '')
          if (bookMatch) {
            const source = sources?.find((item) => item.index === Number(bookMatch[1]))
            return source ? (
              <CitationPopover source={source} onNavigate={onNavigateSource} />
            ) : (
              <span>{children}</span>
            )
          }
          const webMatch = /^#ting-ear-web-([WA]\d+)$/.exec(href || '')
          if (webMatch) {
            const source = findWebSource(webSources, webMatch[1])
            return source ? <WebCitationPopover source={source} /> : <span>{children}</span>
          }
          // 笔记引用：轻量角标 + 悬浮显示笔记原文与批注（不做弹层，避免与选区/滚动冲突）
          const noteMatch = /^#ting-ear-note-M(\d+)$/.exec(href || '')
          if (noteMatch) {
            const note = notes?.[Number(noteMatch[1]) - 1]
            if (!note) return <span>{children}</span>
            const tip = `第 ${note.sentenceIndex + 1} 句：${note.quote}${note.note ? `\n我的批注：${note.note}` : ''}`
            return (
              <span
                className="mx-0.5 cursor-help rounded bg-primary/10 px-1 py-0.5 align-baseline text-[0.85em] text-primary"
                title={tip}
              >
                {children}
              </span>
            )
          }
          // 本次口述 [T1]：点击回听/定位到对应录音段
          const oralMatch = /^#ting-ear-oral-T(\d+)$/.exec(href || '')
          if (oralMatch) {
            const index = Number(oralMatch[1])
            const ref = askContext?.transcriptRefs?.find((item) => item.index === index)
            if (!ref || !askContext || !onNavigateAsk) return <span>{children}</span>
            return (
              <button
                type="button"
                onClick={() => onNavigateAsk('transcript', index, askContext)}
                title={`口述 ${formatAskClock(ref.startTime)}${ref.edited ? '（人工改稿）' : ''}：点击定位该段`}
                className="mx-0.5 cursor-pointer rounded bg-primary/10 px-1 py-0.5 align-baseline text-[0.85em] text-primary hover:bg-primary/20"
              >
                {children}
              </button>
            )
          }
          // 认知记忆 [K1]：点击打开记忆面板并定位该条
          const memoryMatch = /^#ting-ear-memory-K(\d+)$/.exec(href || '')
          if (memoryMatch) {
            const index = Number(memoryMatch[1])
            const ref = askContext?.memoryRefs?.find((item) => item.index === index)
            if (!ref || !askContext || !onNavigateAsk) return <span>{children}</span>
            return (
              <button
                type="button"
                onClick={() => onNavigateAsk('memory', index, askContext)}
                title="认知记忆：点击定位该条"
                className="mx-0.5 cursor-pointer rounded bg-primary/10 px-1 py-0.5 align-baseline text-[0.85em] text-primary hover:bg-primary/20"
              >
                {children}
              </button>
            )
          }
          // 普通 http(s) 链接：点开用系统浏览器；非法协议渲染成普通文本，不做成假链接
          if (!/^https?:\/\//i.test(href || '')) {
            return <span>{children}</span>
          }
          return (
            <a
              href={href}
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              onClick={(event) => {
                event.preventDefault()
                openExternalUrl(href || '')
              }}
            >
              {children}
            </a>
          )
        },
        img: ({ src, alt }) => (
          <img
            src={src}
            alt={alt || ''}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
          />
        ),
        table: MarkdownTable
      }}
    >
      {markedContent}
    </ReactMarkdown>
  )
})

function TimelineStep({
  step,
  message,
  askContext,
  onNavigateSource,
  onNavigateAsk
}: {
  step: AiTurnStep
  message: AiChatMessage
  /** 这条回答对应的提问范围（自身没有时沿用同一轮前面的用户消息） */
  askContext?: AiAskContextSummary
  onNavigateSource: (source: AiSourceRef) => void
  onNavigateAsk?: (kind: 'transcript' | 'memory', index: number, summary: AiAskContextSummary) => void
}) {
  if (step.type === 'reasoning') {
    return (
      <ReasoningBlock
        reasoning={step.text}
        defaultOpen={message.status === 'streaming'}
      />
    )
  }
  if (step.type === 'tool') {
    return (
      <ToolTraceCard
        index={1}
        trace={step.trace}
        bookSources={message.sources}
        webSources={message.webSources}
        onNavigateSource={onNavigateSource}
      />
    )
  }
  if (!step.text) return null
  return (
    <AssistantMarkdown
      content={step.text}
      sources={message.sources}
      webSources={message.webSources}
      notes={message.notes}
      askContext={askContext}
      onNavigateSource={onNavigateSource}
      onNavigateAsk={onNavigateAsk}
    />
  )
}

function ActionButton({
  label,
  onClick,
  children,
  danger = false
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center justify-center rounded px-1.5 text-fg-muted transition-colors hover:bg-surface-muted hover:text-primary  dark:hover:bg-surface/5',
        danger &&
          'hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400'
      )}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  )
}

const ignoreNavigation = () => undefined

/** 会话内毫秒时钟 → mm:ss（口述编号的悬浮提示用） */
function formatAskClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

type MessageRowProps = Pick<ChatMessagesProps,
  'onNavigateSource' | 'onSpeakRaw' | 'onCopy' | 'onDelete' | 'onEdit' | 'onRegenerate' | 'onRetry' |
  'onSuggestion' | 'onRegenerateSuggestions' | 'onSelectVersion' | 'onNavigateAsk'> & {
  message: AiChatMessage
  versionIndex: number
  isStreaming: boolean
  isLastAssistant: boolean
  variant: 'book' | 'global'
  shelfTitleById: Map<string, string>
  isEditing: boolean
  isCopied: boolean
  isSpeaking: boolean
  /** 这条消息对应的提问范围（助手消息自身没存时沿用同轮用户消息） */
  askContext?: AiAskContextSummary
  editDraft: string
  setEditDraft: (text: string) => void
  setEditingId: (id: string | null) => void
  handleCopy: (id: string, text?: string) => Promise<void>
  startEdit: (id: string, content: string) => void
  submitEdit: (id: string) => Promise<void>
  toggleSpeech: (id: string, content: string) => void
}

const MessageRow = memo(function MessageRow({
  message, versionIndex, isStreaming, isLastAssistant, variant, shelfTitleById,
  isEditing, isCopied, isSpeaking, askContext, editDraft, setEditDraft, setEditingId,
  handleCopy, startEdit, submitEdit, toggleSpeech,
  onNavigateSource = ignoreNavigation, onSpeakRaw, onCopy, onDelete, onEdit,
  onRegenerate, onRetry, onSuggestion, onRegenerateSuggestions, onSelectVersion,
  onNavigateAsk
}: MessageRowProps) {

          const content = message.parts.map((part) => part.text).join('')
          const isUser = message.role === 'user'
          // 版本展示：0=消息体（最新）；>=1 回看 versions[i-1]
          const selectedVersion =
            versionIndex > 0 ? message.versions?.[versionIndex - 1] : undefined
          // 展示数据源：选中旧版本时用版本快照（正文/引用/思考链整体切），否则消息体
          const display = useMemo(() => selectedVersion
            ? {
                ...message,
                parts: [{ type: 'text' as const, text: selectedVersion.content }],
                status:
                  selectedVersion.status === 'error'
                    ? ('error' as const)
                    : ('complete' as const),
                error: selectedVersion.error,
                sources: selectedVersion.sources,
                webSources: selectedVersion.webSources,
                toolTraces: selectedVersion.toolTraces,
                steps: selectedVersion.steps,
                reasoning: selectedVersion.reasoning,
                retrievalStatus: selectedVersion.retrievalStatus ?? 'done',
                cancelled: selectedVersion.status === 'cancelled'
              }
            : message, [message, selectedVersion])
          const timeline = useMemo(() => hydrateTurnSteps(display), [display])
          // 展示正文：随版本切换（用户消息无版本，display 即 message）
          const displayContent = display.parts.map((part) => part.text).join('')
          const showActions =
            !isStreaming &&
            message.status !== 'streaming' &&
            (message.status === 'complete' || message.status === 'error')
          // 全库变体：本轮检索涉及的书（按来源首次出现序去重；无书来源跳过）
          const involvedBooks =
            variant === 'global' && !isUser
              ? (() => {
                  const seen = new Set<string>()
                  const out: string[] = []
                  for (const s of display.sources ?? []) {
                    if (!s.bookId || s.bookId === GLOBAL_CHAT_BOOK_ID || seen.has(s.bookId)) continue
                    seen.add(s.bookId)
                    out.push(shelfTitleById.get(s.bookId) ?? '未知书名')
                  }
                  return out
                })()
              : []

          return (
            <div
              key={message.id}
              id={`ai-msg-${message.id}`}
              className="group/turn relative flex flex-col scroll-mt-3"
            >
              <div
                className={cn(
                  'min-w-0 max-w-[92%] select-text text-sm leading-6',
                  isUser ? 'ml-auto' : 'mr-auto',
                  isUser && isEditing && 'w-[min(480px,92%)]',
                  isUser
                    ? 'rounded-lg bg-primary/10 px-3 py-2 text-fg'
                    : 'rounded-lg bg-black/[0.03] px-3 py-2 text-fg shadow-sm'
                )}
              >
                {isUser ? (
                  isEditing ? (
                    <div className="space-y-2">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={4}
                        autoFocus
                        className="max-h-72 w-full resize-y overflow-auto rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-primary/50 "
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null)
                            setEditDraft('')
                          }}
                          className="rounded px-2 py-1 text-xs text-fg-muted hover:bg-surface-muted dark:hover:bg-surface/5"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => void submitEdit(message.id)}
                          disabled={!editDraft.trim()}
                          className="rounded bg-primary px-2 py-1 text-xs font-medium text-white hover:bg-primary/90 disabled:opacity-50"
                        >
                          保存并重发
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="whitespace-pre-wrap break-words">{content}</p>
                      {message.askContext && (message.askContext.transcriptRefs?.length ||
                        message.askContext.memoryRefs?.length) ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-fg-subtle">
                          {message.askContext.transcriptRefs?.length ? (
                            <button
                              type="button"
                              onClick={() =>
                                onNavigateAsk?.('transcript', 0, message.askContext!)
                              }
                              disabled={!onNavigateAsk}
                              className="rounded border border-line px-1.5 py-0.5 text-fg-subtle transition-colors hover:bg-surface disabled:opacity-60"
                              title="打开这次录音（含提问时使用的转写范围）"
                            >
                              依据：本次口述 {message.askContext.transcriptRefs.length} 段
                              {message.askContext.omittedSegments
                                ? `（省略 ${message.askContext.omittedSegments}）`
                                : ''}
                            </button>
                          ) : null}
                          {message.askContext.memoryRefs?.length ? (
                            <button
                              type="button"
                              onClick={() => onNavigateAsk?.('memory', 0, message.askContext!)}
                              disabled={!onNavigateAsk}
                              className="rounded border border-line px-1.5 py-0.5 text-fg-subtle transition-colors hover:bg-surface disabled:opacity-60"
                              title="打开伴读记忆面板"
                            >
                              {message.askContext.memoryScope === 'global'
                                ? '全局（不分书）记忆'
                                : '本书记忆'}{' '}
                              {message.askContext.memoryRefs.length} 条
                              {message.askContext.omittedMemory
                                ? `（省略 ${message.askContext.omittedMemory}）`
                                : ''}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  )
                ) : (
                  <div className="ai-markdown break-words">
                    {/* 版本角标：存在历史版本时显示 <1> 2 3…，当前选中高亮，未完成版带 ⇋ */}
                    {message.versions && message.versions.length > 0 && (
                      <div className="mb-1.5 flex flex-wrap items-center gap-1">
                        {message.versions.map((version, versionIndexInList) => {
                          const number = versionIndexInList + 1
                          const active = versionIndex === number
                          const unfinished = version.status !== 'complete'
                          return (
                            <button
                              key={number}
                              type="button"
                              onClick={() => onSelectVersion?.(message.id, number)}
                              className={cn(
                                'inline-flex h-5 items-center gap-0.5 rounded px-1.5 font-mono text-[10px] transition-colors',
                                active
                                  ? 'bg-primary text-white'
                                  : 'bg-surface-muted text-fg-muted hover:bg-line hover:text-primary dark:hover:bg-surface/15',
                                unfinished && active && 'bg-amber-500'
                              )}
                              title={
                                unfinished
                                  ? `第 ${number} 版${version.status === 'error' ? '（生成失败）' : '（未完成）'}`
                                  : `第 ${number} 版`
                              }
                            >
                              <span>{number}</span>
                              {unfinished && <span className="text-[8px]">⇋</span>}
                            </button>
                          )
                        })}
                        <button
                          type="button"
                          onClick={() => onSelectVersion?.(message.id, 0)}
                          className={cn(
                            'inline-flex h-5 items-center rounded px-1.5 font-mono text-[10px] transition-colors',
                            versionIndex === 0
                              ? 'bg-primary text-white'
                              : 'bg-surface-muted text-fg-muted hover:bg-line hover:text-primary dark:hover:bg-surface/15'
                          )}
                          title="最新版"
                        >
                          <span>{message.versions.length + 1}</span>
                        </button>
                      </div>
                    )}
                    <EvidencePanel
                      variant="chips"
                      status={display.retrievalStatus}
                      sources={display.sources}
                      webSources={display.webSources}
                      webSearchUsed={display.webSearchUsed}
                      toolTraces={display.toolTraces}
                      error={display.retrievalError}
                      streaming={display.status === 'streaming'}
                      onNavigateSource={onNavigateSource}
                    />
                    {involvedBooks.length > 0 && (
                      <p className="mt-1 text-[10px] leading-4 text-fg-subtle">
                        本轮涉及 {involvedBooks.length} 本：{involvedBooks.join('、')}
                      </p>
                    )}
                    <div className="space-y-2">
                      {timeline.map((step) => (
                        <TimelineStep
                          key={step.id}
                          step={step}
                          message={display}
                          askContext={askContext}
                          onNavigateSource={onNavigateSource}
                          onNavigateAsk={onNavigateAsk}
                        />
                      ))}
                    </div>
                    {display.status === 'streaming' && (
                      <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-primary align-middle" />
                    )}
                    {display.status === 'error' && (
                      <p className="mt-2 text-xs text-red-600 dark:text-red-400">{display.error}</p>
                    )}
                    {display.cancelled && (
                      <p className="mt-2 text-xs text-amber-600/80 dark:text-amber-400/70">
                        已停止生成（半截回答，可重新生成）
                      </p>
                    )}
                  </div>
                )}

                {showActions && (
                  <div
                    className={cn(
                      'mt-1.5 flex flex-wrap items-center gap-0.5 opacity-0 transition-opacity group-hover/turn:opacity-100 focus-within:opacity-100',
                      isUser && 'justify-end'
                    )}
                  >
                    {onCopy && displayContent && message.status === 'complete' && (
                      <ActionButton
                        label={isCopied ? '已复制' : '复制'}
                        onClick={() => void handleCopy(message.id, displayContent)}
                      >
                        {isCopied ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </ActionButton>
                    )}

                    {isUser && onEdit && !isEditing && (
                      <ActionButton
                        label="编辑"
                        onClick={() => startEdit(message.id, content)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </ActionButton>
                    )}

                    {!isUser && message.status === 'complete' && displayContent && onSpeakRaw && (
                      <ActionButton
                        label={isSpeaking ? '停止' : '朗读'}
                        onClick={() => toggleSpeech(message.id, displayContent)}
                      >
                        {isSpeaking ? (
                          <Square className="h-3.5 w-3.5 fill-current" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                      </ActionButton>
                    )}

                    {!isUser &&
                      isLastAssistant &&
                      message.status === 'complete' &&
                      onRegenerate && (
                        <ActionButton label="重新生成" onClick={() => void onRegenerate(message.id)}>
                          <RefreshCw className="h-3.5 w-3.5" />
                        </ActionButton>
                      )}

                    {!isUser && message.status === 'error' && onRetry && (
                      <ActionButton label="重试" onClick={() => void onRetry(message.id)}>
                        <RefreshCw className="h-3.5 w-3.5" />
                      </ActionButton>
                    )}

                    {onDelete && (
                      <ActionButton
                        label="删除"
                        danger
                        onClick={() => void onDelete(message.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </ActionButton>
                    )}
                  </div>
                )}
              </div>
              {/* 推荐跟进问题芯片：仅最后一条助手消息、非流式时显示 */}
              {!isUser &&
                isLastAssistant &&
                message.status === 'complete' &&
                !isStreaming &&
                message.suggestions &&
                message.suggestions.length > 0 &&
                onSuggestion && (
                  <div className="mr-auto mt-1.5 flex max-w-[92%] flex-wrap items-center gap-1.5">
                    <span
                      className="flex items-center gap-1 text-[10px] text-fg-subtle"
                      title={
                        message.suggestionsMeta?.engineName
                          ? `由 ${message.suggestionsMeta.engineName} 生成`
                          : '推荐追问'
                      }
                    >
                      追问建议
                      {message.suggestionsMeta?.usedFallback ? ' · 通用' : ''}
                    </span>
                    {message.suggestions.map((text, i) => (
                      <button
                        key={`${message.id}-sug-${i}`}
                        type="button"
                        onClick={() => onSuggestion(text)}
                        className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary "
                      >
                        {text}
                      </button>
                    ))}
                    {onRegenerateSuggestions && (
                      <button
                        type="button"
                        onClick={() => onRegenerateSuggestions(message.id)}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] text-fg-subtle transition-colors hover:bg-surface-muted hover:text-primary dark:hover:bg-surface/5"
                        title="换一批：重新生成推荐追问（消耗少量 token）"
                      >
                        <RefreshCw className="h-3 w-3" />
                        换一批
                      </button>
                    )}
                    {message.suggestionsMeta?.error && (
                      <span
                        className="w-full text-[10px] leading-4 text-amber-600/80 dark:text-amber-400/70"
                        title={message.suggestionsMeta.error}
                      >
                        追问建议生成失败：
                        {message.suggestionsMeta.error.length > 80
                          ? `${message.suggestionsMeta.error.slice(0, 80)}…`
                          : message.suggestionsMeta.error}
                        （已用通用问题兜底）
                      </span>
                    )}
                  </div>
                )}
            </div>
          )

})

export default function ChatMessages({
  messages,
  isStreaming,
  onNavigateSource = ignoreNavigation,
  onSpeakRaw,
  onStopRaw,
  onCopy,
  onDelete,
  onEdit,
  onRegenerate,
  onRetry,
  onStarter,
  onSuggestion,
  onRegenerateSuggestions,
  onNavigateAsk,
  selectedVersionMap = {},
  onSelectVersion,
  variant = 'book'
}: ChatMessagesProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [showAllHistory, setShowAllHistory] = useState(false)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  // 全库变体「本轮涉及 N 本」小字：来源 bookId → 书架书名。
  // 非订阅读取（getState）：书名低频变更，避免播放进度 1.2s 换引用的 books[] 让聊天列表白白重渲染。
  const shelfBooks = useBookStore.getState().books
  const shelfTitleById = useMemo(() => new Map(shelfBooks.map(b => [b.id, b.title])), [shelfBooks])
  const hiddenCount =
    !showAllHistory && messages.length > CHAT_INITIAL_VISIBLE
      ? messages.length - CHAT_INITIAL_VISIBLE
      : 0
  const visibleMessages = hiddenCount > 0 ? messages.slice(-CHAT_INITIAL_VISIBLE) : messages
  /**
   * 提问范围按轮归属：助手消息落盘时没有 askContext，沿用它前面的用户消息。
   * [T1]/[K1] 的编号映射与「依据」胶囊都靠这张表。
   */
  const askContextByMessageId = useMemo(() => {
    const map = new Map<string, AiAskContextSummary>()
    let current: AiAskContextSummary | undefined
    for (const message of messages) {
      if (message.role === 'user') {
        current = message.askContext
        continue
      }
      if (current) map.set(message.id, current)
    }
    return map
  }, [messages])
  const lastMessageId = messages[messages.length - 1]?.id
  const toggleSpeech = useCallback((messageId: string, content: string) => {
    if (!onSpeakRaw) return
    if (speakingMessageId === messageId) {
      onStopRaw?.()
      setSpeakingMessageId(null)
      return
    }
    setSpeakingMessageId(messageId)
    void onSpeakRaw(content).finally(() => {
      setSpeakingMessageId((current) => (current === messageId ? null : current))
    })
  }, [onSpeakRaw, onStopRaw, speakingMessageId])

  const handleCopy = useCallback(async (messageId: string, text?: string) => {
    if (!onCopy) return
    const ok = await onCopy(messageId, text)
    if (ok) {
      setCopiedId(messageId)
      window.setTimeout(() => {
        setCopiedId((current) => (current === messageId ? null : current))
      }, 1500)
    }
  }, [onCopy])

  const startEdit = useCallback((messageId: string, content: string) => {
    setEditingId(messageId)
    setEditDraft(content)
  }, [])

  const submitEdit = useCallback(async (messageId: string) => {
    if (!onEdit) return
    const ok = await onEdit(messageId, editDraft)
    if (ok) {
      setEditingId(null)
      setEditDraft('')
    }
  }, [onEdit, editDraft])

  const scrollRafRef = useRef<number | null>(null)
  useEffect(() => {
    // 用户上滚回看历史时不强制拽底：仅当容器已贴近底部才自动跟随
    const scroller = scrollerRef.current
    if (scroller) {
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 80
      if (!atBottom) return
    }
    // 流式期间用即时滚动（behavior:'auto'），避免多个 smooth 动画互相追赶造成跳动；
    // rAF 节流合并同一帧内的多次 chunk，减少滚动调用频率
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      const sc = scrollerRef.current
      if (sc) {
        sc.scrollTop = sc.scrollHeight
      } else {
        endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
      }
    })
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
    }
  }, [messages, isStreaming])

  // 离底超过一屏时显示右下「回到最新」；内容/滚动变化时重算
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const updateScrollToLatest = () => {
      const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
      setShowScrollToLatest(distance > scroller.clientHeight)
    }
    scroller.addEventListener('scroll', updateScrollToLatest, { passive: true })
    updateScrollToLatest()
    return () => scroller.removeEventListener('scroll', updateScrollToLatest)
  }, [messages, isStreaming, showAllHistory])

  if (messages.length === 0) {
    if (variant === 'global') {
      return (
        <div className="flex flex-1 items-center justify-center overflow-y-auto px-6">
          <GlobalChatWelcome onStarter={onStarter} />
        </div>
      )
    }
    return (
      <div className="flex flex-1 items-center justify-center overflow-y-auto px-6">
        <EmptyState
          icon={<Bot className="h-5 w-5" />}
          title="开始对话"
          description="可提问当前章节、全书内容，或引用选中文字"
          action={
            onStarter ? (
              <div className="flex flex-wrap justify-center gap-2">
                {STARTER_PROMPTS.map((text) => (
                  <button
                    key={text}
                    type="button"
                    onClick={() => onStarter(text)}
                    className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-fg-muted transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary "
                  >
                    {text}
                  </button>
                ))}
              </div>
            ) : null
          }
        />
      </div>
    )
  }

  return (
    <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4 pt-3">
      <div className="space-y-4">
        {hiddenCount > 0 ? (
          <button
            type="button"
            data-chat-load-earlier="true"
            onClick={() => setShowAllHistory(true)}
            className="mx-auto block rounded-md px-3 py-1.5 text-xs text-fg-muted hover:bg-surface-muted hover:text-primary dark:hover:bg-surface/5"
          >
            显示更早的 {hiddenCount} 条
          </button>
        ) : null}
        {visibleMessages.map(message => (
          <MessageRow key={message.id} message={message}
            versionIndex={selectedVersionMap[message.id] ?? 0}
            isStreaming={isStreaming} isLastAssistant={message.id === lastMessageId && message.role === 'assistant'}
            variant={variant} shelfTitleById={shelfTitleById}
            isEditing={editingId === message.id} askContext={askContextByMessageId.get(message.id)}
            editDraft={editingId === message.id ? editDraft : ''}
            isCopied={copiedId === message.id} isSpeaking={speakingMessageId === message.id}
            setEditDraft={setEditDraft} setEditingId={setEditingId}
            handleCopy={handleCopy} startEdit={startEdit} submitEdit={submitEdit} toggleSpeech={toggleSpeech}
            onNavigateSource={onNavigateSource} onSpeakRaw={onSpeakRaw} onCopy={onCopy}
            onDelete={onDelete} onEdit={onEdit} onRegenerate={onRegenerate} onRetry={onRetry}
            onSuggestion={onSuggestion} onRegenerateSuggestions={onRegenerateSuggestions} onSelectVersion={onSelectVersion}
            onNavigateAsk={onNavigateAsk}
          />
        ))}
        <div ref={endRef} />
      </div>
      {showScrollToLatest && (
        <button
          type="button"
          onClick={() => {
            const scroller = scrollerRef.current
            if (scroller) {
              scroller.scrollTop = scroller.scrollHeight
              setShowScrollToLatest(false)
            }
          }}
          className="sticky bottom-4 z-10 ml-auto mt-2 inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white shadow-md transition-colors hover:bg-primary/90"
          title="回到最新"
          aria-label="回到最新"
        >
          <ArrowDownToLine className="h-3.5 w-3.5" />
          回到最新
        </button>
      )}
    </div>
  )
}
