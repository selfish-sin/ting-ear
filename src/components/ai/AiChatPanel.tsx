import { useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  MoreVertical,
  Settings2,
  Sparkles,
  Trash2
} from 'lucide-react'
import type { AiChatMessage, AiSourceRef, BookData } from '../../global'
import { useAiStore } from '../../stores/aiStore'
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
import NmemBanner from './NmemBanner'

import { mergeAiSettings } from '../../aiSettings'

interface AiChatPanelContentProps {
  messages: AiChatMessage[]
  isStreaming: boolean
  isConfigured: boolean
  /** 是否有任何可用能力（书内检索/联网/学术/MCP 任一开启） */
  hasAnyCapability?: boolean
  /** 是否有可用的学术检索能力（学术开关开） */
  hasAcademic?: boolean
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
  quotes?: string[]
  onRemoveQuote?: (index: number) => void
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
  onCopyMessage?: (messageId: string) => Promise<boolean>
  onDeleteMessage?: (messageId: string) => Promise<void>
  onEditMessage?: (messageId: string, newText: string) => Promise<boolean>
  onRegenerate?: (messageId: string) => Promise<boolean>
  onRetryMessage?: (messageId: string) => Promise<boolean>
  focusRequestId?: number | null
  onFocusRequestConsumed?: (requestId: number) => void
  /** 当前章名（顶栏主行） */
  activeChapterTitle?: string
  /** [+] 能力菜单的默认能力开关（持久设置，由外层注入真实 settings 读写） */
  capability?: ChatCapability
}

const headerIconBtn =
  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-primary/70 transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-40 dark:text-primary-300/80 dark:hover:bg-primary/15'

/** 顶栏「⋯」菜单：知识库 + 删除当前对话 */
function AiPanelMoreMenu({
  messageCount,
  isStreaming,
  onClear
}: {
  messageCount: number
  isStreaming: boolean
  onClear: () => void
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
        <MoreVertical className="h-3.5 w-3.5" />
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
      >
        {/* min-h 给 KnowledgeBaseButton 的「重建/删除」内嵌菜单预留高度，避免被面板裁掉 */}
        <div className="min-h-[120px] py-0.5">
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <span className="min-w-0 flex-1 truncate text-xs text-gray-600 dark:text-gray-300">
              知识库
            </span>
            <KnowledgeBaseButton />
          </div>
          <div className="my-1 border-t border-gray-100 dark:border-dark-border" />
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

function NewConversationButton() {
  const newConversation = useAiStore((s) => s.newConversation)
  const isStreaming = useAiStore((s) => s.isStreaming)
  return (
    <button
      type="button"
      onClick={() => void newConversation()}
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

export function AiChatPanelContent({
  messages,
  isStreaming,
  isConfigured,
  hasAnyCapability = true,
  hasAcademic = false,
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
  quotes = [],
  onRemoveQuote = () => undefined,
  onSpeakRaw,
  onStopRaw,
  onCopyMessage,
  onDeleteMessage,
  onEditMessage,
  onRegenerate,
  onRetryMessage,
  focusRequestId = null,
  onFocusRequestConsumed = () => undefined,
  activeChapterTitle = '',
  capability
}: AiChatPanelContentProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [panelWidth, setPanelWidth] = useState(400)
  const resizeOriginRef = useRef<{ x: number; width: number } | null>(null)
  const chatInputRef = useRef<HTMLTextAreaElement>(null)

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
        'panel-surface relative flex flex-shrink-0 flex-col select-text border-l border-gray-200 bg-white transition-[width] dark:border-dark-border dark:bg-dark-surface',
        collapsed && 'w-11'
      )}
      style={
        collapsed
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
      {!collapsed && (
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
      ) : (
        <>
          {/* 顶栏：当前章名 + 会话工具（新建 / 历史 / ⋯更多 / 收起） */}
          <div className="flex flex-shrink-0 flex-col gap-1.5 border-b border-gray-200 px-2 py-1.5 dark:border-dark-border">
            <div className="flex items-center gap-1">
              <Sparkles className="h-4 w-4 flex-shrink-0 text-primary dark:text-primary-300" />
              <div className="min-w-0 flex-1">
                <div
                  className="truncate text-sm font-semibold leading-tight text-gray-700 dark:text-gray-200"
                  title={activeChapterTitle || undefined}
                >
                  {activeChapterTitle || 'AI 对话'}
                </div>
                <div className="truncate text-[10px] leading-tight text-gray-400 dark:text-gray-400">
                  本章对话
                </div>
              </div>
              <NewConversationButton />
              <ConversationHistory />
              <AiPanelMoreMenu
                messageCount={messages.length}
                isStreaming={isStreaming}
                onClear={() => void onClear()}
              />
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className={headerIconBtn}
                title="收起 AI 对话"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {!isConfigured && (
            <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-300">
              <Settings2 className="h-3.5 w-3.5 flex-shrink-0" />
              请先在设置中配置 AI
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
          />

          <ChatMessages
            messages={messages}
            isStreaming={isStreaming}
            onNavigateSource={onNavigateSource}
            onSpeakRaw={onSpeakRaw}
            onStopRaw={onStopRaw}
            onCopy={onCopyMessage}
            onDelete={onDeleteMessage}
            onEdit={onEditMessage}
            onRegenerate={onRegenerate}
            onRetry={onRetryMessage}
            onStarter={onSend}
          />
          <ChatInput
            isStreaming={isStreaming}
            isConfigured={isConfigured}
            hasAnyCapability={hasAnyCapability}
            hasAcademic={hasAcademic}
            onSend={onSend}
            onCancel={onCancel}
            quotes={quotes}
            onRemoveQuote={onRemoveQuote}
            inputRef={chatInputRef}
            capability={capability}
          />
        </>
      )}
    </aside>
  )
}

export default function AiChatPanel({
  onSpeakRaw,
  onStopRaw
}: {
  onSpeakRaw?: (text: string) => Promise<void>
  onStopRaw?: () => void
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
  const nmemStatus = useAiStore((s) => s.nmemStatus)
  const nmemError = useAiStore((s) => s.nmemError)
  const bookIngestStatus = useAiStore((s) => s.bookIngestStatus)
  const bookIngestError = useAiStore((s) => s.bookIngestError)
  const nmemManualSyncing = useAiStore((s) => s.nmemManualSyncing)
  const quotes = useAiStore((s) => s.quotes)
  const pendingChatFocusRequestId = useAiStore((s) => s.pendingChatFocusRequestId)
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
    retryError
  } = useAiStore.getState()

  useEffect(() => {
    if (!currentBook) return
    void initialize(
      currentBook.id,
      currentBook.title,
      activeChapterKey ? { key: activeChapterKey, title: activeChapterTitle } : undefined
    )
    return dispose
  }, [currentBook?.id, currentBook?.title, initialize, dispose])

  useEffect(() => {
    if (!currentBook || !activeChapterKey) return
    void syncChapter(activeChapterKey, activeChapterTitle)
  }, [currentBook?.id, activeChapterKey, activeChapterTitle, syncChapter])

  useEffect(() => {
    const intervalMs = aiSettings?.nmem.statusCacheMs
    if (!intervalMs) return
    const interval = window.setInterval(() => {
      void refreshNmemStatus()
    }, intervalMs)
    return () => window.clearInterval(interval)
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

  // 本轮工具指定的灰掉条件之一：没有任何可用能力
  const mergedAi = mergeAiSettings(aiSettings)
  const hasAnyCapability =
    Boolean(mergedAi.retrieval?.enabled) ||
    Boolean(mergedAi.nmem?.enabled) ||
    Boolean(mergedAi.webSearch?.enabled) ||
    Boolean(mergedAi.webSearch?.academicEnabled) ||
    Boolean(mergedAi.webSearch?.sciverseEnabled && mergedAi.webSearch?.sciverseApiKey?.trim()) ||
    Boolean(mergedAi.mcp?.enabled)
  const hasAcademic =
    Boolean(mergedAi.webSearch?.academicEnabled) ||
    Boolean(mergedAi.webSearch?.sciverseEnabled && mergedAi.webSearch?.sciverseApiKey?.trim())
  const [deleteConversationOpen, setDeleteConversationOpen] = useState(false)

  // [+] 能力菜单的默认能力开关：直接读写持久设置（默认能力跨轮次记住）
  const academicActive = hasAcademic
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

  const navigateSource = (source: AiSourceRef) => {
    if (!currentBook) return
    const blockId = findSourceBlockId(currentBook, source)
    if (!blockId) return
    document.getElementById(`reader-block-${blockId}`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    })
  }

  return (
    <>
      <AiChatPanelContent
        messages={messages}
        isStreaming={isStreaming}
        isConfigured={isConfigured}
        hasAnyCapability={hasAnyCapability}
        hasAcademic={hasAcademic}
        onSend={sendMessage}
        onCancel={cancelStream}
        onExpandReload={async () => {
          if (!activeChapterKey) return
          await syncChapter(activeChapterKey, activeChapterTitle, { force: true })
        }}
        nmemStatus={nmemStatus}
        nmemError={nmemError}
        bookIngestStatus={bookIngestStatus}
        bookIngestError={bookIngestError}
        nmemManualSyncing={nmemManualSyncing}
        onRetryNmem={() => refreshNmemStatus(true)}
        onSyncBookToNmem={syncCurrentBookToNmem}
        onNavigateSource={navigateSource}
        onClear={async () => {
          const convId = useAiStore.getState().activeConvId
          if (!convId) return
          setDeleteConversationOpen(true)
        }}
        quotes={quotes}
        onRemoveQuote={removeQuote}
        onSpeakRaw={onSpeakRaw}
        onStopRaw={onStopRaw}
        onCopyMessage={copyMessage}
        onDeleteMessage={deleteMessage}
        onEditMessage={editAndResend}
        onRegenerate={regenerate}
        onRetryMessage={retryError}
        focusRequestId={pendingChatFocusRequestId}
        onFocusRequestConsumed={consumeChatFocusRequest}
        activeChapterTitle={activeChapterTitle}
        capability={capability}
      />
      <ConfirmDialog
        open={deleteConversationOpen}
        title="删除当前对话"
        description="只删这一次，不影响其它会话。"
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
