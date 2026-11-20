import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Library,
  MessageSquarePlus,
  MoreHorizontal,
  Settings2,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import type { AiChatMessage, AiConvScope, AiSourceRef, BookData } from '../../global'
import { useAiStore, type ForceCallMode } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { chapterDisplayTitle, chapterKey, findChapterIndex } from '../../utils/bookData'
import { cn } from '../../utils/cn'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import AnchoredDropdown, { type DropdownAnchor } from '../ui/AnchoredDropdown'
import ChatInput, { type ChatCapability } from './ChatInput'
import ChatMessages from './ChatMessages'
import ConversationHistory from './ConversationHistory'
import KnowledgeBaseButton from './KnowledgeBaseButton'
import NewConversationScopeDialog from './NewConversationScopeDialog'
import NmemBanner from './NmemBanner'
import TurnNav from './TurnNav'

import { mergeAiSettings } from '../../aiSettings'

interface AiChatPanelContentProps {
  messages: AiChatMessage[]
  isStreaming: boolean
  isConfigured: boolean
  /** 强制调用 pill 禁用条件（未配置或正在生成） */
  forceDisabled?: boolean
  /** 「强制论文」额外禁用条件（没有任何学术检索配置） */
  academicForceDisabled?: boolean
  onSend: (text: string, options?: { forceTools?: boolean; forceToolName?: string }) => Promise<boolean>
  onCancel: () => Promise<void>
  onClear: () => Promise<void>
  /** 展开（collapsed false←true）时按当前章重载会话 */
  onExpandReload: () => Promise<void>
  nmemStatus?: 'checking' | 'online' | 'offline'
  nmemError?: string | null
  bookIngestStatus?: import('../../global').AiBookIngestStatus['status'] | 'checking'
  bookIngestError?: string | null
  nmemManualSyncing?: boolean
  onRetryNmem?: () => Promise<void>
  onSyncBookToNmem?: () => Promise<boolean>
  onNavigateSource?: (source: AiSourceRef) => void
  /** 回答里 [T]/[K] 的回跳（口述段 / 记忆条目） */
  onNavigateAsk?: (
    kind: 'transcript' | 'memory',
    index: number,
    summary: import('../../global').AiAskContextSummary
  ) => void
  /** AI 未配置横幅上的「去设置」入口；缺省时只显示提示文案 */
  onOpenSettings?: () => void
  quotes?: string[]
  onRemoveQuote?: (index: number) => void
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
  onCopyMessage?: (messageId: string, text?: string) => Promise<boolean>
  onDeleteMessage?: (messageId: string) => Promise<void>
  onEditMessage?: (messageId: string, newText: string) => Promise<boolean>
  onRegenerate?: (messageId: string) => Promise<boolean>
  onRetryMessage?: (messageId: string) => Promise<boolean>
  /** 换一批：重新生成某条助手消息的推荐追问 */
  onRegenerateSuggestions?: (assistantMessageId: string) => void
  /** 每条助手消息当前选中的回答版本（0=最新，>=1 对应 versions[i-1]） */
  selectedVersionMap?: Record<string, number>
  /** 切换某条助手消息的展示版本 */
  onSelectVersion?: (messageId: string, versionIndex: number) => void
  focusRequestId?: number | null
  onFocusRequestConsumed?: (requestId: number) => void
  /** 当前章名（顶栏副行） */
  activeChapterTitle?: string
  /** 当前会话标题（顶栏主行，优先于章节名） */
  conversationTitle?: string
  /** 内联改名当前会话 */
  onRenameConversation?: (title: string) => Promise<boolean> | boolean
  /** 对话历史「全部」视图点击其他章会话时跳章（阅读器实现：seek 到该章首句，不触发朗读） */
  onJumpToChapter?: (chapterKey: string) => void
  /** [+] 能力菜单的默认能力开关（持久设置，由外层注入真实 settings 读写） */
  capability?: ChatCapability
  /** 被「强制调用」的能力集合（会话级持久，直到手动解除；可多开） */
  forceMode?: ForceCallMode[]
  onToggleForceCall?: (mode: ForceCallMode) => void
  onClearForceCall?: () => void
  /** 关闭模型思考（会话级持久，默认 false=不干预） */
  thinkingOff?: boolean
  onToggleThinking?: () => void
  /** 页面形态变体：global=全库对话页（宽满、无收起/改宽/范围弹窗，新建直接全库会话） */
  variant?: 'book' | 'global'
  /** 新建对话（variant=global 时直接建全库会话，不走「本章/全书」弹窗） */
  onNewConversation?: () => void
  /** 全库变体：当前会话指定的书（空/缺省=未指定，检索全库） */
  focusedBooks?: { id: string; title: string }[]
  /** 打开「指定书」选择弹窗（global 变体注入；不传则不渲染指定书行） */
  onOpenBookPicker?: () => void
  /** 从当前会话移除一个指定书 */
  onRemoveFocusedBook?: (bookId: string) => void
  /** 全库变体：覆盖透明（可检索/总书数；中性展示，不传不显示） */
  coverage?: { found: number; total: number } | null
  /** 头栏引擎切换（前台快捷入口注入；缺省不渲染下拉）。切换写 taskAssignment.chat，落盘持久。 */
  chatEngines?: import('../../global').AiEngine[]
  activeChatEngineId?: string
  onSelectChatEngine?: (engineId: string) => void
  /** 书内右栏顶部 tab（转写台 | 对话）；缺省不渲染 */
  rightPanelTabs?: Array<{ id: string; label: string }>
  rightPanelTab?: string
  onRightPanelTabChange?: (tab: string) => void
  /** 非 chat tab 时渲染的内容（如 TranscriptPanel） */
  alternativeContent?: ReactNode
}

const headerIconBtn =
  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-primary/70 transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-40 dark:text-primary-300/80 dark:hover:bg-primary/15'

/** 顶栏「⋯」菜单：知识库 + 删除当前对话 */
function AiPanelMoreMenu({
  messageCount,
  isStreaming,
  onClear,
  variant = 'book'
}: {
  messageCount: number
  isStreaming: boolean
  onClear: () => void
  /** global=全库对话页：不渲染书内「知识库」行（操作对象是当前在读的书，无书语境不可理解） */
  variant?: 'book' | 'global'
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<DropdownAnchor | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const toggle = () => {
    if (open) {
      setOpen(false)
      setAnchor(null)
      return
    }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    setAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    setOpen(true)
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className={cn(headerIconBtn, open && 'bg-primary/10 text-primary dark:bg-primary/15')}
        title="更多"
        aria-label="更多"
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      <AnchoredDropdown
        open={open}
        anchor={anchor}
        onClose={() => {
          setOpen(false)
          setAnchor(null)
        }}
        minWidth={192}
        align="right"
        overflowVisible
      >
        <div className="py-0.5">
          {variant !== 'global' && (
            <>
              <div className="flex items-center justify-between gap-2 px-2 py-1">
                <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">
                  知识库
                </span>
                <KnowledgeBaseButton />
              </div>
              <div className="my-1 border-t border-line" />
            </>
          )}
          <button
            type="button"
            onClick={onClear}
            disabled={messageCount === 0 || isStreaming}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-red-600 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/30"
            title="删除当前对话"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除当前对话
          </button>
        </div>
      </AnchoredDropdown>
    </>
  )
}

function NewConversationButton({ onClick }: { onClick: () => void }) {
  const isStreaming = useAiStore((s) => s.isStreaming)
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isStreaming}
      className={headerIconBtn}
      title="新建对话"
    >
      <MessageSquarePlus className="h-3.5 w-3.5" />
    </button>
  )
}

const AI_PANEL_MIN_WIDTH = 280
const AI_PANEL_MAX_WIDTH = 560
const AI_PANEL_RESERVED_WIDTH = 216 + 208 + 320

export function clampAiPanelWidth(width: number, viewportWidth = Number.POSITIVE_INFINITY): number {
  const viewportMaxWidth = Math.max(AI_PANEL_MIN_WIDTH, viewportWidth - AI_PANEL_RESERVED_WIDTH)
  return Math.min(AI_PANEL_MAX_WIDTH, viewportMaxWidth, Math.max(AI_PANEL_MIN_WIDTH, width))
}

export function resolveChatFocusRequest(
  requestId: number | null,
  collapsed: boolean,
  inputAvailable: boolean
): 'none' | 'expand' | 'wait' | 'focus' {
  if (requestId === null) return 'none'
  if (collapsed) return 'expand'
  return inputAvailable ? 'focus' : 'wait'
}

function normalizeCitationText(value: string): string {
  return value.replace(/\s+/g, '').replace(/\p{P}/gu, '')
}

export function findSourceBlockId(book: BookData, source: AiSourceRef): string {
  const chapter = book.chapters[source.chapterIndex]
  const structuredBlocks = book.structure?.[source.chapterIndex]?.blocks || []
  const blocks = structuredBlocks.length > 0
    ? structuredBlocks
    : chapter
      ? Array.from(
          { length: Math.ceil(chapter.sentenceCount / 5) },
          (_value, blockIndex) => {
            const start = chapter.startIndex + blockIndex * 5
            return {
              blockId: `legacy-${book.id}-${source.chapterIndex}-${start}`,
              text: book.sentences
                .slice(start, Math.min(start + 5, chapter.startIndex + chapter.sentenceCount))
                .join(' ')
            }
          }
        )
      : []
  const excerpt = normalizeCitationText(source.content)
  if (excerpt && blocks.length > 0) {
    const containing = blocks.find((block) => {
      const text = normalizeCitationText(block.text)
      return text.length > 0 && text.includes(excerpt)
    })
    if (containing) return containing.blockId

    const contained = blocks
      .filter((block) => {
        const text = normalizeCitationText(block.text)
        return text.length > 0 && excerpt.includes(text)
      })
      .sort((left, right) => right.text.length - left.text.length)[0]
    if (contained) return contained.blockId
  }
  return blocks[0]?.blockId || ''
}

export const AiChatPanelContent = memo(function AiChatPanelContent({
  messages,
  isStreaming,
  isConfigured,
  forceDisabled = false,
  academicForceDisabled = false,
  onSend,
  onCancel,
  onClear,
  onExpandReload,
  nmemStatus = 'online',
  nmemError = null,
  bookIngestStatus = 'none',
  bookIngestError = null,
  nmemManualSyncing = false,
  onRetryNmem = async () => undefined,
  onSyncBookToNmem,
  onNavigateSource = () => undefined,
  onNavigateAsk,
  quotes = [],
  onRemoveQuote = () => undefined,
  onSpeakRaw,
  onStopRaw,
  onCopyMessage,
  onDeleteMessage,
  onEditMessage,
  onRegenerate,
  onRetryMessage,
  onRegenerateSuggestions,
  selectedVersionMap = {},
  onSelectVersion = () => undefined,
  focusRequestId = null,
  onFocusRequestConsumed = () => undefined,
  activeChapterTitle = '',
  conversationTitle = '',
  onRenameConversation = () => false,
  onJumpToChapter,
  capability,
  forceMode = [],
  onToggleForceCall = () => undefined,
  onClearForceCall = () => undefined,
  thinkingOff = false,
  onToggleThinking = () => undefined,
  variant = 'book',
  onNewConversation,
  focusedBooks,
  onOpenBookPicker,
  onRemoveFocusedBook,
  coverage,
  onOpenSettings,
  chatEngines,
  activeChatEngineId,
  onSelectChatEngine,
  rightPanelTabs,
  rightPanelTab = 'chat',
  onRightPanelTabChange,
  alternativeContent
}: AiChatPanelContentProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [panelWidth, setPanelWidth] = useState(400)
  const [newConvScopeOpen, setNewConvScopeOpen] = useState(false)
  const resizeOriginRef = useRef<{ x: number; width: number } | null>(null)
  const chatInputRef = useRef<HTMLTextAreaElement>(null)

  // 全库对话页：宽满、禁收起/改宽（复用同一展示层，standalone 语义）
  const standalone = variant === 'global'

  // 当前会话范围（决定标识键与全书提示）；不单独订阅避免全量重渲染
  const activeConvScope = useAiStore((s) =>
    s.conversations.find((c) => c.id === s.activeConvId)?.scope
  )
  const activeScope: AiConvScope =
    activeConvScope === 'book' ? 'book' : activeConvScope === 'global' ? 'global' : 'chapter'
  const newConversation = useAiStore((s) => s.newConversation)

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    resizeOriginRef.current = { x: event.clientX, width: panelWidth }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current
    if (!origin) return
    setPanelWidth(clampAiPanelWidth(origin.width + origin.x - event.clientX, window.innerWidth))
  }

  const stopResize = (event: React.PointerEvent<HTMLDivElement>) => {
    resizeOriginRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  useEffect(() => {
    const keepPanelInViewport = () => {
      setPanelWidth((width) => clampAiPanelWidth(width, window.innerWidth))
    }
    keepPanelInViewport()
    window.addEventListener('resize', keepPanelInViewport)
    return () => window.removeEventListener('resize', keepPanelInViewport)
  }, [])

  // 全库页挂载即聚焦输入框（书内面板不抢焦点：焦点由「问 AI」focusRequest 链驱动）
  useEffect(() => {
    if (standalone) chatInputRef.current?.focus()
  }, [standalone])

  useEffect(() => {
    const action = resolveChatFocusRequest(focusRequestId, collapsed, Boolean(chatInputRef.current))
    if (action === 'expand') {
      setCollapsed(false)
      return
    }
    if (action === 'focus' && focusRequestId !== null) {
      chatInputRef.current?.focus()
      onFocusRequestConsumed(focusRequestId)
    }
  }, [collapsed, focusRequestId, onFocusRequestConsumed])

  return (
    <aside
      className={cn(
        'panel-surface relative flex flex-shrink-0 flex-col select-text border-l border-line bg-surface transition-[width]',
        standalone ? 'w-full max-w-none min-h-0 flex-1 border-l-0' : collapsed && 'w-11'
      )}
      style={
        standalone
          ? undefined
          : collapsed
            ? undefined
            : {
                width: `${panelWidth}px`,
                maxWidth: 'clamp(280px, calc(100vw - 744px), 560px)',
                WebkitUserSelect: 'text',
                userSelect: 'text'
              }
      }
      onDragStart={(event) => event.preventDefault()}
    >
      {!standalone && !collapsed && (
        <div
          role="separator"
          aria-label="调整 AI 助手宽度"
          aria-orientation="vertical"
          onPointerDown={startResize}
          onPointerMove={resize}
          onPointerUp={stopResize}
          onPointerCancel={stopResize}
          className="absolute -left-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none"
        />
      )}

      {!standalone && !collapsed && rightPanelTabs && rightPanelTabs.length > 1 && (
        <div className="flex flex-shrink-0 items-center gap-1 border-b border-line px-2 py-1">
          {rightPanelTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onRightPanelTabChange?.(tab.id)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs transition-colors',
                rightPanelTab === tab.id
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-fg-subtle hover:bg-surface-muted hover:text-fg'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {collapsed ? (
        <div className="flex h-full flex-col items-center gap-2 py-2">
          <button
            type="button"
            onClick={() => {
              setCollapsed(false)
              // 收起期间若切了章、或磁盘刚写完，展开必须看到当前章会话
              // 正在流式输出时不重载会话（避免冲掉半句话）
              if (!isStreaming) void onExpandReload()
            }}
            className={headerIconBtn}
            title="展开 AI 对话"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <Sparkles className="h-4 w-4 text-primary dark:text-primary-300" />
        </div>
      ) : !standalone && rightPanelTab !== 'chat' && alternativeContent ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{alternativeContent}</div>
      ) : (
        /* 全库页：内容收进限宽居中列（顶栏/横幅/消息/输入框统一 768px），书内侧栏铺满面板宽度 */
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col',
            standalone && 'mx-auto w-full max-w-3xl px-4'
          )}
        >
          {/* 顶栏：全库页=页面级标题；书内侧栏=当前章名 + 会话工具 */}
          <div className={`flex flex-shrink-0 flex-col border-b border-line ${standalone ? 'px-2 py-2.5' : 'gap-1.5 px-2 py-1.5'}`}>
            <div className="flex items-center gap-1">
              {standalone ? (
                <span className="mr-2 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
                  <Sparkles className="h-5 w-5" />
                </span>
              ) : (
                <Sparkles className="h-4 w-4 flex-shrink-0 text-primary dark:text-primary-300" />
              )}
              <div className="min-w-0 flex-1">
                {editingTitle ? (
                  <input
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    onBlur={() => {
                      const next = titleDraft.trim()
                      setEditingTitle(false)
                      if (next && next !== conversationTitle) {
                        void onRenameConversation(next)
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                      if (e.key === 'Escape') setEditingTitle(false)
                    }}
                    autoFocus
                    maxLength={60}
                    className="w-full rounded border border-primary/40 bg-surface px-1.5 py-0.5 text-sm font-semibold leading-tight text-fg outline-none "
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setTitleDraft(conversationTitle || activeChapterTitle || '')
                      setEditingTitle(true)
                    }}
                    className={`flex w-full items-center gap-1 truncate text-left font-semibold leading-tight text-fg hover:text-primary dark:hover:text-primary-300 ${standalone ? 'text-base' : 'text-sm'}`}
                    title={
                      conversationTitle
                        ? `对话：${conversationTitle}（点击重命名）`
                        : '点击设置对话标题'
                    }
                  >
                    <span className="truncate">{conversationTitle || activeChapterTitle || 'AI 对话'}</span>
                    {/* 会话范围小标识：全库页标题已说明范围，不再重复 */}
                    {!standalone && (
                      <span
                        className={cn(
                          'flex-shrink-0 rounded px-1 py-px text-[9px] font-medium leading-tight',
                          activeScope === 'global'
                            ? 'bg-primary/15 text-primary dark:bg-primary/20 dark:text-primary-300'
                            : activeScope === 'book'
                              ? 'bg-primary/10 text-primary dark:bg-primary/15 dark:text-primary-300'
                              : 'bg-surface-muted text-fg-subtle '
                        )}
                      >
                        {activeScope === 'global' ? '全库' : activeScope === 'book' ? '全书' : '本章'}
                      </span>
                    )}
                  </button>
                )}
                <div className={`truncate leading-tight text-fg-subtle ${standalone ? 'mt-0.5 text-[11px]' : 'text-[10px]'}`}>
                  {activeScope === 'global'
                    ? focusedBooks?.length
                      ? `已指定 ${focusedBooks.length} 本 · 仅在这些书内检索`
                      : '跨书检索 · 回答中的引用可跳回原书'
                    : activeScope === 'book'
                      ? '全书上下文 · 不随切章切换'
                      : conversationTitle && activeChapterTitle
                        ? activeChapterTitle
                        : '本章对话'}
                </div>
              </div>
              {onSelectChatEngine && chatEngines && chatEngines.length > 1 && (
                <select
                  value={
                    chatEngines.some((e) => e.id === activeChatEngineId)
                      ? activeChatEngineId
                      : chatEngines[0].id
                  }
                  onChange={(e) => e.target.value && onSelectChatEngine(e.target.value)}
                  title="切换对话引擎（写入设置 · 重启保持）"
                  aria-label="切换对话引擎"
                  className="h-7 max-w-[8.5rem] flex-shrink-0 cursor-pointer rounded-md border border-line bg-surface px-1.5 text-xs text-fg-muted outline-none focus:border-primary/50 "
                >
                  {chatEngines.map((e) => (
                    <option key={e.id} value={e.id}>
                      {(e.name || e.model || e.id).slice(0, 12)}
                    </option>
                  ))}
                </select>
              )}
              <NewConversationButton
                onClick={() => {
                  if (variant === 'global' || onNewConversation) {
                    onNewConversation?.()
                  } else {
                    setNewConvScopeOpen(true)
                  }
                }}
              />
              <ConversationHistory onJumpToChapter={onJumpToChapter} variant={variant} />
              <AiPanelMoreMenu
                messageCount={messages.length}
                isStreaming={isStreaming}
                onClear={() => void onClear()}
                variant={variant}
              />
              {!standalone && (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className={headerIconBtn}
                title="收起 AI 对话"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}
            </div>
          </div>

          {!isConfigured && (
            <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-300">
              <Settings2 className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="min-w-0 flex-1">请先在设置中配置 AI</span>
              {onOpenSettings ? (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="flex-shrink-0 rounded-md border border-amber-300 bg-surface/70 px-2 py-0.5 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200 dark:hover:bg-amber-900/50"
                >
                  去设置
                </button>
              ) : null}
            </div>
          )}
          <NmemBanner
            status={nmemStatus}
            error={nmemError}
            bookIngestStatus={bookIngestStatus}
            bookIngestError={bookIngestError}
            nmemManualSyncing={nmemManualSyncing}
            onRetry={onRetryNmem}
            onSyncBook={onSyncBookToNmem}
            isConfigured={isConfigured}
            variant={variant}
          />

          <TurnNav messages={messages} />

          <ChatMessages
            messages={messages}
            isStreaming={isStreaming}
            onNavigateSource={onNavigateSource}
            onNavigateAsk={onNavigateAsk}
            onSpeakRaw={onSpeakRaw}
            onStopRaw={onStopRaw}
            onCopy={onCopyMessage}
            onDelete={onDeleteMessage}
            onEdit={onEditMessage}
            onRegenerate={onRegenerate}
            onRetry={onRetryMessage}
            onStarter={(text) => {
              // 未配置时点示例问题：与禁用的输入框一致，引导去设置（深链模型页）而非发请求吃错误
              if (!isConfigured) {
                onOpenSettings?.()
                return
              }
              onSend(text)
            }}
            onRegenerateSuggestions={onRegenerateSuggestions}
            selectedVersionMap={selectedVersionMap}
            onSelectVersion={onSelectVersion}
            variant={variant}
            onSuggestion={(text) => {
              // 填入输入框并聚焦，不直接发送
              const ta = chatInputRef.current
              if (ta) {
                // 通过原生 setter 设值再派发 input 事件，React 才能同步到 state
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
                setter?.call(ta, text)
                ta.dispatchEvent(new Event('input', { bubbles: true }))
                ta.focus()
              }
            }}
          />
          {/* 全库页：指定书行——chips 会话级持久；点「指定书」开选择弹窗，chip 上 × 移除单本 */}
          {variant === 'global' && onOpenBookPicker && (
            <div className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-t border-line/60 px-1 pb-2 pt-2.5">
              <span className="mr-0.5 text-[11px] text-fg-subtle">检索范围</span>
              <button
                type="button"
                onClick={onOpenBookPicker}
                className="flex h-7 flex-shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2 text-[11px] text-fg-muted shadow-soft transition-colors hover:border-primary/40 hover:text-primary dark:hover:text-primary-300"
                title="指定检索的书"
              >
                <Library className="h-3 w-3" />
                {focusedBooks?.length ? `指定 ${focusedBooks.length} 本` : '指定书'}
              </button>
              {(focusedBooks ?? []).map((b) => (
                <span
                  key={b.id}
                  className="flex h-7 max-w-40 items-center gap-1 rounded-lg bg-primary/10 px-2 text-[11px] text-primary dark:bg-primary/15 dark:text-primary-300"
                >
                  <span className="truncate">{b.title}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveFocusedBook?.(b.id)}
                    className="flex-shrink-0 rounded-full p-px transition-colors hover:bg-primary/20"
                    title={`移除「${b.title}」`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              {coverage && coverage.total > 0 && (
                <span
                  className="ml-auto flex-shrink-0 text-[10px] text-fg-subtle"
                  title="知识库中当前可被全库对话检索到的书数（远程可检索或本地已建向量）；未同步的书保持原样，不影响使用"
                >
                  可检索 {coverage.found}/{coverage.total} 本
                </span>
              )}
            </div>
          )}
          <ChatInput
            isStreaming={isStreaming}
            isConfigured={isConfigured}
            forceDisabled={forceDisabled}
            academicForceDisabled={academicForceDisabled}
            onSend={onSend}
            onCancel={onCancel}
            quotes={quotes}
            onRemoveQuote={onRemoveQuote}
            inputRef={chatInputRef}
            capability={capability}
            capabilityVariant={variant}
            forceMode={forceMode}
            onToggleForceCall={onToggleForceCall}
            onClearForceCall={onClearForceCall}
            thinkingOff={thinkingOff}
            onToggleThinking={onToggleThinking}
          />
          {variant !== 'global' && (
            <NewConversationScopeDialog
              open={newConvScopeOpen}
              onCancel={() => setNewConvScopeOpen(false)}
              onConfirm={(scope) => {
                setNewConvScopeOpen(false)
                void newConversation(scope)
              }}
            />
          )}
        </div>
      )}
    </aside>
  )
})

function AiChatPanel({
  onSpeakRaw,
  onStopRaw,
  onJumpToChapter,
  onOpenSettings,
  onNavigateAsk,
  rightPanelTabs,
  rightPanelTab,
  onRightPanelTabChange,
  alternativeContent
}: {
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
  onJumpToChapter?: (chapterKey: string) => void
  onOpenSettings?: () => void
  onNavigateAsk?: (
    kind: 'transcript' | 'memory',
    index: number,
    summary: import('../../global').AiAskContextSummary
  ) => void
  rightPanelTabs?: Array<{ id: string; label: string }>
  rightPanelTab?: string
  onRightPanelTabChange?: (tab: string) => void
  alternativeContent?: ReactNode
}) {
  const currentBook = useBookStore((state) => state.currentBook)
  const chapters = useBookStore((state) => state.chapters)
  const sentenceIndex = usePlayerStore((state) => state.currentSentenceIndex)
  const chapterIndex = chapters.length ? findChapterIndex(chapters, sentenceIndex) : 0
  const chapterMeta = chapters[chapterIndex]
  const activeChapterKey = chapterMeta ? chapterKey(chapterMeta, chapterIndex) : ''
  const activeChapterTitle = chapterMeta
    ? chapterDisplayTitle(chapterMeta, `第${chapterIndex + 1}章`)
    : ''
  const aiSettings = useSettingsStore((state) => state.settings.ai)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // 按字段 selector 订阅，避免无 selector 全量订阅导致流式每个 token / nmem 轮询
  // 都重渲染整个 AiChatPanel 及子树（跳动根因之一）
  const messages = useAiStore((s) => s.messages)
  const isStreaming = useAiStore((s) => s.isStreaming)
  const conversations = useAiStore((s) => s.conversations)
  const activeConvId = useAiStore((s) => s.activeConvId)
  const nmemStatus = useAiStore((s) => s.nmemStatus)
  const nmemError = useAiStore((s) => s.nmemError)
  const bookIngestStatus = useAiStore((s) => s.bookIngestStatus)
  const bookIngestError = useAiStore((s) => s.bookIngestError)
  const nmemManualSyncing = useAiStore((s) => s.nmemManualSyncing)
  const quotes = useAiStore((s) => s.quotes)
  const pendingChatFocusRequestId = useAiStore((s) => s.pendingChatFocusRequestId)
  const forceCallMode = useAiStore((s) => s.forceCallMode)
  const thinkingOff = useAiStore((s) => s.thinkingOff)
  const selectedVersionMap = useAiStore((s) => s.selectedVersionMap)
  // actions 引用稳定（zustand v5），一次取回不会随 state 变化触发重渲染
  const {
    initialize,
    syncChapter,
    refreshNmemStatus,
    syncCurrentBookToNmem,
    sendMessage,
    cancelStream,
    deleteConversation,
    dispose,
    removeQuote,
    consumeChatFocusRequest,
    copyMessage,
    deleteMessage,
    editAndResend,
    regenerate,
    retryError,
    renameConversation,
    regenerateSuggestions,
    toggleForceCall,
    clearForceCall,
    toggleThinking,
    selectVersion
  } = useAiStore.getState()

  useEffect(() => {
    if (!currentBook) return
    void initialize(
      currentBook.id,
      currentBook.title,
      activeChapterKey ? { key: activeChapterKey, title: activeChapterTitle } : undefined
    )
    return dispose
    // 只按书初始化：切章由下方 syncChapter 负责，把章 key 加入依赖会与它竞争 generation 破坏切章
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBook?.id, currentBook?.title, initialize, dispose])

  const activeBookId = currentBook?.id
  useEffect(() => {
    if (!activeBookId || !activeChapterKey) return
    void syncChapter(activeChapterKey, activeChapterTitle)
  }, [activeBookId, activeChapterKey, activeChapterTitle, syncChapter])

  useEffect(() => {
    const intervalMs = aiSettings?.nmem.statusCacheMs
    if (!intervalMs) return
    let interval: number | undefined
    const stop = () => {
      if (interval != null) {
        window.clearInterval(interval)
        interval = undefined
      }
    }
    const start = () => {
      if (interval != null || document.hidden) return
      interval = window.setInterval(() => {
        void refreshNmemStatus()
      }, intervalMs)
    }
    const onVisibility = () => (document.hidden ? stop() : start())
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [aiSettings?.nmem.baseUrl, aiSettings?.nmem.statusCacheMs, refreshNmemStatus])

  const assigned =
    aiSettings?.engines?.find((e) => e.id === aiSettings.taskAssignment?.chat) ||
    aiSettings?.engines?.[0]
  const chatEngine =
    assigned?.baseUrl?.trim() && assigned?.model?.trim()
      ? assigned
      : aiSettings?.engines?.find((e) => e.baseUrl?.trim() && e.model?.trim()) ||
        aiSettings?.llm
  const isConfigured = Boolean(chatEngine?.baseUrl?.trim() && chatEngine?.model?.trim())

  // 强制调用 pill 的灰掉条件：未配置或正在生成；「强制论文」还需有学术检索配置（开关或 Key）
  const mergedAi = mergeAiSettings(aiSettings)
  const academicActive =
    Boolean(mergedAi.webSearch?.academicEnabled) ||
    Boolean(mergedAi.webSearch?.sciverseEnabled && mergedAi.webSearch?.sciverseApiKey?.trim())
  const hasAcademicConfig =
    academicActive || Boolean(mergedAi.webSearch?.semanticScholarApiKey?.trim())
  const forceDisabled = !isConfigured || isStreaming
  const academicForceDisabled = forceDisabled || !hasAcademicConfig
  const [deleteConversationOpen, setDeleteConversationOpen] = useState(false)

  // [+] 能力菜单的默认能力开关：直接读写持久设置（默认能力跨轮次记住）
  const mcpActive = Boolean(mergedAi.mcp?.enabled)
  const capability: ChatCapability = {
    retrieval: Boolean(mergedAi.retrieval?.enabled),
    nmem: Boolean(mergedAi.nmem?.enabled),
    web: Boolean(mergedAi.webSearch?.enabled),
    academic: academicActive,
    mcp: mcpActive,
    onToggleRetrieval: () =>
      setSettings({
        ai: {
          ...mergedAi,
          retrieval: { ...mergedAi.retrieval, enabled: !mergedAi.retrieval.enabled }
        }
      }),
    onToggleNmem: () =>
      setSettings({
        ai: { ...mergedAi, nmem: { ...mergedAi.nmem, enabled: !mergedAi.nmem.enabled } }
      }),
    onToggleWeb: () =>
      setSettings({
        ai: { ...mergedAi, webSearch: { ...mergedAi.webSearch, enabled: !mergedAi.webSearch.enabled } }
      }),
    onToggleAcademic: () => {
      const next = !academicActive
      setSettings({
        ai: {
          ...mergedAi,
          webSearch: {
            ...mergedAi.webSearch,
            academicEnabled: next,
            sciverseEnabled: next
              ? Boolean(mergedAi.webSearch?.sciverseApiKey?.trim()) ||
                mergedAi.webSearch.sciverseEnabled
              : false
          }
        }
      })
    },
    onToggleMcp: () =>
      setSettings({
        ai: {
          ...mergedAi,
          mcp: { ...mergedAi.mcp, enabled: !mcpActive, servers: mergedAi.mcp?.servers || [] }
        }
      })
  }

  const navigateSource = useCallback((source: AiSourceRef) => {
    if (!currentBook) return
    const blockId = findSourceBlockId(currentBook, source)
    if (!blockId) return
    document.getElementById(`reader-block-${blockId}`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    })
  }, [currentBook])

  // 以下回调传给 AiChatPanelContent，全部 useCallback 稳定引用，让子树 memo 在逐句推进时保持命中。
  const handleExpandReload = useCallback(async () => {
    if (!activeChapterKey) return
    await syncChapter(activeChapterKey, activeChapterTitle, { force: true })
  }, [activeChapterKey, activeChapterTitle, syncChapter])

  const handleRetryNmem = useCallback(async () => {
    await refreshNmemStatus(true)
  }, [refreshNmemStatus])

  const handleClear = useCallback(async () => {
    const convId = useAiStore.getState().activeConvId
    if (!convId) return
    setDeleteConversationOpen(true)
  }, [])

  const handleRegenerateSuggestions = useCallback((id: string) => {
    void regenerateSuggestions(id)
  }, [regenerateSuggestions])

  const handleRenameConversation = useCallback((title: string) => {
    const convId = useAiStore.getState().activeConvId
    return convId ? renameConversation(convId, title) : false
  }, [renameConversation])

  const handleSelectChatEngine = useCallback((engineId: string) => {
    const merged = mergeAiSettings(useSettingsStore.getState().settings.ai)
    setSettings({
      ai: {
        ...merged,
        taskAssignment: { ...(merged.taskAssignment || {}), chat: engineId }
      }
    })
  }, [setSettings])

  return (
    <>
      <AiChatPanelContent
        messages={messages}
        isStreaming={isStreaming}
        isConfigured={isConfigured}
        forceDisabled={forceDisabled}
        academicForceDisabled={academicForceDisabled}
        onSend={sendMessage}
        onCancel={cancelStream}
        onExpandReload={handleExpandReload}
        onJumpToChapter={onJumpToChapter}
        nmemStatus={nmemStatus}
        nmemError={nmemError}
        bookIngestStatus={bookIngestStatus}
        bookIngestError={bookIngestError}
        nmemManualSyncing={nmemManualSyncing}
        onRetryNmem={handleRetryNmem}
        onSyncBookToNmem={syncCurrentBookToNmem}
        onNavigateSource={navigateSource}
        onNavigateAsk={onNavigateAsk}
        onClear={handleClear}
        quotes={quotes}
        onRemoveQuote={removeQuote}
        onSpeakRaw={onSpeakRaw}
        onStopRaw={onStopRaw}
        onCopyMessage={copyMessage}
        onDeleteMessage={deleteMessage}
        onEditMessage={editAndResend}
        onRegenerate={regenerate}
        onRetryMessage={retryError}
        onRegenerateSuggestions={handleRegenerateSuggestions}
        focusRequestId={pendingChatFocusRequestId}
        onFocusRequestConsumed={consumeChatFocusRequest}
        activeChapterTitle={activeChapterTitle}
        conversationTitle={activeConvId
          ? conversations.find((c) => c.id === activeConvId)?.title || ''
          : ''}
        onRenameConversation={handleRenameConversation}
        capability={capability}
        forceMode={forceCallMode}
        onToggleForceCall={toggleForceCall}
        onClearForceCall={clearForceCall}
        thinkingOff={thinkingOff}
        onToggleThinking={toggleThinking}
        selectedVersionMap={selectedVersionMap}
        onSelectVersion={selectVersion}
        chatEngines={aiSettings?.engines}
        activeChatEngineId={assigned?.id}
        onSelectChatEngine={handleSelectChatEngine}
        onOpenSettings={onOpenSettings}
        rightPanelTabs={rightPanelTabs}
        rightPanelTab={rightPanelTab}
        onRightPanelTabChange={onRightPanelTabChange}
        alternativeContent={alternativeContent}
      />
      <ConfirmDialog
        open={deleteConversationOpen}
        title="删除当前对话"
        description="只删这一次，不影响其它会话。"
        danger
        onConfirm={() => {
          setDeleteConversationOpen(false)
          const convId = useAiStore.getState().activeConvId
          if (convId) void deleteConversation(convId)
        }}
        onCancel={() => setDeleteConversationOpen(false)}
      />
    </>
  )
}

// memo：AiReaderContent 每句推进都会重渲染，AiChatPanel 的 props（活跃章 key 低频、来自 App 的稳定回调）
// 不随句子变化，包 memo 隔离掉父级逐句重渲染对聊天面板的连带。
export default memo(AiChatPanel)
