import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  Bot,
  Check,
  Copy,
  Pencil,
  RefreshCw,
  Square,
  Trash2,
  Volume2
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AiChatMessage, AiSourceRef, AiTurnStep, AiWebSourceRef } from '../../global'
import { cn } from '../../utils/cn'
import { findWebSource, withCitationLinks } from '../../utils/aiCitations'
import { hydrateTurnSteps } from '../../utils/aiTurnSteps'
import { openExternalUrl } from '../../utils/openExternalUrl'
import { EmptyState } from '../ui/EmptyState'
import CitationPopover from './CitationPopover'
import EvidencePanel from './EvidencePanel'
import ReasoningBlock from './ReasoningBlock'
import ToolTraceCard from './ToolTraceCard'
import WebCitationPopover from './WebCitationPopover'

/** 首屏只画最近若干条，避免打开侧栏时 markdown 全量提交卡成未响应 */
export const CHAT_INITIAL_VISIBLE = 40

/** 空状态里的启动提问芯片 */
const STARTER_PROMPTS = ['这一章在讲什么？', '有哪些关键概念或人物？', '用更简单的话解释这一章']

interface ChatMessagesProps {
  messages: AiChatMessage[]
  isStreaming: boolean
  onNavigateSource?: (source: AiSourceRef) => void
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
  onCopy?: (messageId: string) => Promise<boolean>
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
}

const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  sources,
  webSources,
  onNavigateSource
}: {
  content: string
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  onNavigateSource: (source: AiSourceRef) => void
}) {
  // 缓存引用链接转换结果：content/sources/webSources 不变时不重算（流式中历史消息命中）
  const markedContent = useMemo(
    () => withCitationLinks(content, sources || [], webSources || []),
    [content, sources, webSources]
  )
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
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
        )
      }}
    >
      {markedContent}
    </ReactMarkdown>
  )
})

function TimelineStep({
  step,
  message,
  onNavigateSource
}: {
  step: AiTurnStep
  message: AiChatMessage
  onNavigateSource: (source: AiSourceRef) => void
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
      />
    )
  }
  if (!step.text) return null
  return (
    <AssistantMarkdown
      content={step.text}
      sources={message.sources}
      webSources={message.webSources}
      onNavigateSource={onNavigateSource}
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
        'inline-flex h-7 items-center justify-center rounded px-1.5 text-gray-500 transition-colors hover:bg-gray-100 hover:text-primary dark:text-gray-400 dark:hover:bg-white/5',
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

export default function ChatMessages({
  messages,
  isStreaming,
  onNavigateSource = () => undefined,
  onSpeakRaw,
  onStopRaw,
  onCopy,
  onDelete,
  onEdit,
  onRegenerate,
  onRetry,
  onStarter,
  onSuggestion,
  onRegenerateSuggestions
}: ChatMessagesProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [showAllHistory, setShowAllHistory] = useState(false)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  const hiddenCount =
    !showAllHistory && messages.length > CHAT_INITIAL_VISIBLE
      ? messages.length - CHAT_INITIAL_VISIBLE
      : 0
  const visibleMessages = hiddenCount > 0 ? messages.slice(-CHAT_INITIAL_VISIBLE) : messages
  const lastMessageId = messages[messages.length - 1]?.id
  const toggleSpeech = (messageId: string, content: string) => {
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
  }

  const handleCopy = async (messageId: string) => {
    if (!onCopy) return
    const ok = await onCopy(messageId)
    if (ok) {
      setCopiedId(messageId)
      window.setTimeout(() => {
        setCopiedId((current) => (current === messageId ? null : current))
      }, 1500)
    }
  }

  const startEdit = (messageId: string, content: string) => {
    setEditingId(messageId)
    setEditDraft(content)
  }

  const submitEdit = async (messageId: string) => {
    if (!onEdit) return
    const ok = await onEdit(messageId, editDraft)
    if (ok) {
      setEditingId(null)
      setEditDraft('')
    }
  }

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
                    className="rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-600 transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary dark:border-dark-border dark:bg-dark-surface dark:text-gray-300"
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
    <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4">
      <div className="space-y-4">
        {hiddenCount > 0 ? (
          <button
            type="button"
            data-chat-load-earlier="true"
            onClick={() => setShowAllHistory(true)}
            className="mx-auto block rounded-md px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-100 hover:text-primary dark:hover:bg-white/5"
          >
            显示更早的 {hiddenCount} 条
          </button>
        ) : null}
        {visibleMessages.map((message) => {
          const content = message.parts.map((part) => part.text).join('')
          const isUser = message.role === 'user'
          const isLastAssistant =
            !isUser &&
            message.id === lastMessageId &&
            message.role === 'assistant'
          const showActions =
            !isStreaming &&
            message.status !== 'streaming' &&
            (message.status === 'complete' || message.status === 'error')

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
                  isUser && editingId === message.id && 'w-[min(480px,92%)]',
                  isUser
                    ? 'rounded-lg bg-primary/10 px-3 py-2 text-gray-800 dark:text-gray-100'
                    : 'rounded-lg bg-black/[0.03] px-3 py-2 text-gray-700 shadow-sm dark:bg-white/5 dark:text-gray-200'
                )}
              >
                {isUser ? (
                  editingId === message.id ? (
                    <div className="space-y-2">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={4}
                        autoFocus
                        className="max-h-72 w-full resize-y overflow-auto rounded-md border border-gray-200 bg-white px-2 py-1.5 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-primary/50 dark:border-dark-border dark:bg-dark-surface dark:text-gray-100"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null)
                            setEditDraft('')
                          }}
                          className="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-white/5"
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
                    <p className="whitespace-pre-wrap break-words">{content}</p>
                  )
                ) : (
                  <div className="ai-markdown break-words">
                    <EvidencePanel
                      variant="chips"
                      status={message.retrievalStatus}
                      sources={message.sources}
                      webSources={message.webSources}
                      webSearchUsed={message.webSearchUsed}
                      toolTraces={message.toolTraces}
                      error={message.retrievalError}
                      streaming={message.status === 'streaming'}
                      onNavigateSource={onNavigateSource}
                    />
                    <div className="space-y-2">
                      {hydrateTurnSteps(message).map((step) => (
                        <TimelineStep
                          key={step.id}
                          step={step}
                          message={message}
                          onNavigateSource={onNavigateSource}
                        />
                      ))}
                    </div>
                    {message.status === 'streaming' && (
                      <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-primary align-middle" />
                    )}
                    {message.status === 'error' && (
                      <p className="mt-2 text-xs text-red-600 dark:text-red-400">{message.error}</p>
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
                    {onCopy && content && message.status === 'complete' && (
                      <ActionButton
                        label={copiedId === message.id ? '已复制' : '复制'}
                        onClick={() => void handleCopy(message.id)}
                      >
                        {copiedId === message.id ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </ActionButton>
                    )}

                    {isUser && onEdit && editingId !== message.id && (
                      <ActionButton
                        label="编辑"
                        onClick={() => startEdit(message.id, content)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </ActionButton>
                    )}

                    {!isUser && message.status === 'complete' && content && onSpeakRaw && (
                      <ActionButton
                        label={speakingMessageId === message.id ? '停止' : '朗读'}
                        onClick={() => toggleSpeech(message.id, content)}
                      >
                        {speakingMessageId === message.id ? (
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
                      className="flex items-center gap-1 text-[10px] text-gray-400 dark:text-gray-500"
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
                        className="rounded-full border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-500 transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary dark:border-dark-border dark:bg-dark-surface dark:text-gray-400"
                      >
                        {text}
                      </button>
                    ))}
                    {onRegenerateSuggestions && (
                      <button
                        type="button"
                        onClick={() => onRegenerateSuggestions(message.id)}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] text-gray-400 transition-colors hover:bg-gray-50 hover:text-primary dark:hover:bg-white/5"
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
        })}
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
