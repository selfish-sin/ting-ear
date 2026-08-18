import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Check,
  Copy,
  Pencil,
  RefreshCw,
  Square,
  Trash2,
  UserRound,
  Volume2
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AiChatMessage, AiSourceRef, AiTurnStep, AiWebSourceRef } from '../../global'
import { cn } from '../../utils/cn'
import { findWebSource, withCitationLinks } from '../../utils/aiCitations'
import { hydrateTurnSteps } from '../../utils/aiTurnSteps'
import { openExternalUrl } from '../../utils/openExternalUrl'
import CitationPopover from './CitationPopover'
import EvidencePanel from './EvidencePanel'
import ReasoningBlock from './ReasoningBlock'
import ToolTraceCard from './ToolTraceCard'
import WebCitationPopover from './WebCitationPopover'

/** 首屏只画最近若干条，避免打开侧栏时 markdown 全量提交卡成未响应 */
export const CHAT_INITIAL_VISIBLE = 40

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
  danger = false,
  onUserBubble = false
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
  danger?: boolean
  onUserBubble?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1 rounded px-2 text-xs transition-colors',
        onUserBubble
          ? danger
            ? 'text-white/80 hover:bg-white/15 hover:text-white'
            : 'text-white/80 hover:bg-white/15 hover:text-white'
          : danger
            ? 'text-gray-500 hover:bg-red-50 hover:text-red-600 dark:text-gray-400 dark:hover:bg-red-950/30 dark:hover:text-red-400'
            : 'text-gray-500 hover:bg-gray-100 hover:text-primary dark:text-gray-400 dark:hover:bg-white/5'
      )}
      title={label}
      aria-label={label}
    >
      {children}
      <span>{label}</span>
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
  onRetry
}: ChatMessagesProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [showAllHistory, setShowAllHistory] = useState(false)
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

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center">
        <div>
          <Bot className="mx-auto mb-2 h-8 w-8 text-emerald-600/70" />
          <p className="text-sm font-medium text-gray-600 dark:text-gray-300">开始对话</p>
          <p className="mt-1 text-xs text-gray-400">可提问当前章节、全书内容，或引用选中文字</p>
        </div>
      </div>
    )
  }

  return (
    <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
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
              className={cn(
                'group/turn relative flex scroll-mt-3 gap-2.5',
                isUser && 'flex-row-reverse'
              )}
            >
              {/* 单轮删除按钮：hover 整轮时显示，点删除这一轮（用户问题+助手回复） */}
              {isUser && !isStreaming && onDelete && (
                <button
                  type="button"
                  onClick={() => void onDelete(message.id)}
                  className="absolute -top-1 right-0 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-white text-gray-400 opacity-0 shadow-sm ring-1 ring-gray-200 transition-all hover:text-red-500 group-hover/turn:opacity-100 dark:bg-dark-surface dark:ring-dark-border dark:text-gray-400"
                  title="删除这一轮对话"
                  aria-label="删除这一轮对话"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
              <div
                className={cn(
                  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full',
                  isUser
                    ? 'bg-primary/10 text-primary'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400'
                )}
              >
                {isUser ? <UserRound className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
              </div>
              <div
                className={cn(
                  'min-w-0 max-w-[85%] select-text text-sm leading-6',
                  isUser
                    ? 'rounded-lg bg-primary px-3 py-2 text-white'
                    : 'rounded-lg border-l-2 border-emerald-300 bg-gray-50/80 px-3 py-2 text-gray-700 shadow-sm dark:border-emerald-700 dark:bg-white/5 dark:text-gray-200'
                )}
              >
                {isUser ? (
                  editingId === message.id ? (
                    <div className="space-y-2">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={3}
                        className="w-full resize-y rounded-md border border-white/30 bg-white/10 px-2 py-1.5 text-sm text-white placeholder:text-white/60 focus:outline-none focus:ring-1 focus:ring-white/50"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null)
                            setEditDraft('')
                          }}
                          className="rounded px-2 py-1 text-xs text-white/80 hover:bg-white/10"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => void submitEdit(message.id)}
                          disabled={!editDraft.trim()}
                          className="rounded bg-white/20 px-2 py-1 text-xs font-medium text-white hover:bg-white/30 disabled:opacity-50"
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
                      <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-emerald-600 align-middle" />
                    )}
                    {message.status === 'error' && (
                      <p className="mt-2 text-xs text-red-600 dark:text-red-400">{message.error}</p>
                    )}
                  </div>
                )}

                {showActions && (
                  <div
                    className={cn(
                      'mt-1.5 flex flex-wrap items-center gap-0.5',
                      isUser && 'justify-end'
                    )}
                  >
                    {onCopy && content && message.status === 'complete' && (
                      <ActionButton
                        label={copiedId === message.id ? '已复制' : '复制'}
                        onUserBubble={isUser}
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
                        onUserBubble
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
                        onUserBubble={isUser}
                        onClick={() => void onDelete(message.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </ActionButton>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}
        <div ref={endRef} />
      </div>
    </div>
  )
}
