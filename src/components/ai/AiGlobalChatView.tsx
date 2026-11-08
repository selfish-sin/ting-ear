import { useEffect, useMemo, useState } from 'react'
import type { AiSourceRef, KbOverviewResult } from '../../global'
import { GLOBAL_CHAT_BOOK_ID, useAiStore } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { usePlayerStore } from '../../stores/playerStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings } from '../../aiSettings'
import { chapterDisplayTitle, chapterKey, findChapterIndex } from '../../utils/bookData'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { AiChatPanelContent } from './AiChatPanel'
import BookPickerDialog from './BookPickerDialog'

/**
 * 全库对话页（侧边栏「对话」Tab）：
 * 无书上下文，复用书内 AI 面板的同款展示层（Agent 形式 + 能力菜单），
 * 按「全局」变体渲染：宽满、无收起/改宽、能力菜单首页「全库检索」、无章范围弹窗。
 * 会话存于 __global__ 历史桶（IPC 零改动，bookId 哨兵走既有 ai:conv:* 通道）。
 * 引用跳转：跨书命中直接打开目标书（宿主 App 实现 onOpenBookAt）。
 */
export default function AiGlobalChatView({
  onOpenBookAt,
  onOpenSettings
}: {
  /** 打开指定书到指定章（找不到书时宿主自行提示） */
  onOpenBookAt?: (bookId: string, chapterIndex: number) => void
  /** AI 未配置时跳到设置 → AI */
  onOpenSettings?: () => void
}) {
  const aiSettings = useSettingsStore((state) => state.settings.ai)
  const setSettings = useSettingsStore((state) => state.setSettings)
  const messages = useAiStore((s) => s.messages)
  const isStreaming = useAiStore((s) => s.isStreaming)
  const conversations = useAiStore((s) => s.conversations)
  const activeConvId = useAiStore((s) => s.activeConvId)
  const nmemStatus = useAiStore((s) => s.nmemStatus)
  const nmemError = useAiStore((s) => s.nmemError)
  const nmemManualSyncing = useAiStore((s) => s.nmemManualSyncing)
  const quotes = useAiStore((s) => s.quotes)
  const pendingChatFocusRequestId = useAiStore((s) => s.pendingChatFocusRequestId)
  const forceCallMode = useAiStore((s) => s.forceCallMode)
  const selectedVersionMap = useAiStore((s) => s.selectedVersionMap)
  const {
    initialize,
    refreshNmemStatus,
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
    newConversation,
    toggleForceCall,
    clearForceCall,
    selectVersion,
    setFocusedBooks
  } = useAiStore.getState()

  const books = useBookStore((s) => s.books)
  const [deleteConversationOpen, setDeleteConversationOpen] = useState(false)
  const [bookPickerOpen, setBookPickerOpen] = useState(false)

  // 当前会话指定的书（会话级持久）：chips 展示用 id→标题，书架里已删的显示占位
  const activeConv = activeConvId ? conversations.find((c) => c.id === activeConvId) : undefined
  const focusedBookIds = activeConv?.scope === 'global' ? activeConv.focusedBookIds : undefined
  const focusedBooks = useMemo(
    () =>
      (focusedBookIds ?? []).map((id) => ({
        id,
        title: books.find((b) => b.id === id)?.title ?? '（书已不在书架）'
      })),
    [focusedBookIds, books]
  )

  const confirmFocusedBooks = (bookIds: string[] | null) => {
    setBookPickerOpen(false)
    void setFocusedBooks(bookIds)
  }
  const removeFocusedBook = (bookId: string) => {
    const next = (focusedBookIds ?? []).filter((id) => id !== bookId)
    void setFocusedBooks(next.length ? next : null)
  }

  // 挂载：进全库桶（ensure 建/恢复全库会话）。卸载：把会话归还正在读的书（书内面板不卸载）
  useEffect(() => {
    void initialize(GLOBAL_CHAT_BOOK_ID, '全库问答', undefined, 'global').then(() => {
      // 书架「到对话中询问」交接：会话就绪后应用指定书
      const pending = useAiStore.getState().consumeGlobalFocusBooks()
      if (pending) void useAiStore.getState().setFocusedBooks(pending)
    })
    return () => {
      dispose()
      const book = useBookStore.getState().currentBook
      if (!book) return
      const chapters = useBookStore.getState().chapters
      const chapterIndex = chapters.length
        ? findChapterIndex(chapters, usePlayerStore.getState().currentSentenceIndex)
        : 0
      const meta = chapters[chapterIndex]
      const key = meta ? chapterKey(meta, chapterIndex) : ''
      const title = meta ? chapterDisplayTitle(meta, `第${chapterIndex + 1}章`) : ''
      void initialize(book.id, book.title, key ? { key, title } : undefined)
    }
  }, [initialize, dispose])

  // 覆盖透明（中性，不催同步）：全库检索可达多少本书（nmem 可检索 + 本地向量）
  const [kbRows, setKbRows] = useState<KbOverviewResult['rows']>([])
  useEffect(() => {
    let cancelled = false
    window.api
      ?.kbOverview()
      .then((res) => {
        if (!cancelled) setKbRows(res.rows)
      })
      .catch((error) => {
        console.warn('[AiGlobalChatView] 知识库总览获取失败', error)
      })
    return () => {
      cancelled = true
    }
  }, [bookPickerOpen])
  const coverage = useMemo(() => {
    const found = kbRows.filter((r) => r.local?.status === 'searchable' || r.vector?.exists).length
    return { found, total: kbRows.length }
  }, [kbRows])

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

  const mergedAi = mergeAiSettings(aiSettings)
  const mcpActive = Boolean(mergedAi.mcp?.enabled)
  const academicActive =
    Boolean(mergedAi.webSearch?.academicEnabled) ||
    Boolean(mergedAi.webSearch?.sciverseEnabled && mergedAi.webSearch?.sciverseApiKey?.trim())
  const hasAcademicConfig =
    academicActive || Boolean(mergedAi.webSearch?.semanticScholarApiKey?.trim())
  const forceDisabled = !isConfigured || isStreaming
  const academicForceDisabled = forceDisabled || !hasAcademicConfig

  // 能力开关读写与书内面板同源（同一份 ai 设置），仅行名按全库变体展示
  const capability = {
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

  // 跨书引用：命中带 bookId 的来源 → 打开目标书（无书来源不处理）
  const navigateSource = (source: AiSourceRef) => {
    if (!source.bookId || source.bookId === GLOBAL_CHAT_BOOK_ID) return
    onOpenBookAt?.(source.bookId, Math.max(0, source.chapterIndex ?? 0))
  }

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
        onExpandReload={async () => undefined}
        nmemStatus={nmemStatus}
        nmemError={nmemError}
        nmemManualSyncing={nmemManualSyncing}
        onRetryNmem={() => refreshNmemStatus(true)}
        onNavigateSource={navigateSource}
        onClear={async () => {
          if (useAiStore.getState().activeConvId) setDeleteConversationOpen(true)
        }}
        quotes={quotes}
        onRemoveQuote={removeQuote}
        onCopyMessage={copyMessage}
        onDeleteMessage={deleteMessage}
        onEditMessage={editAndResend}
        onRegenerate={regenerate}
        onRetryMessage={retryError}
        onRegenerateSuggestions={(id) => void regenerateSuggestions(id)}
        focusRequestId={pendingChatFocusRequestId}
        onFocusRequestConsumed={consumeChatFocusRequest}
        conversationTitle={
          activeConvId
            ? conversations.find((c) => c.id === activeConvId)?.title || ''
            : ''
        }
        onRenameConversation={(title) => {
          const convId = useAiStore.getState().activeConvId
          return convId ? renameConversation(convId, title) : false
        }}
        capability={capability}
        forceMode={forceCallMode}
        onToggleForceCall={toggleForceCall}
        onClearForceCall={clearForceCall}
        selectedVersionMap={selectedVersionMap}
        onSelectVersion={selectVersion}
        chatEngines={aiSettings?.engines}
        activeChatEngineId={assigned?.id}
        onSelectChatEngine={(engineId) =>
          setSettings({
            ai: {
              ...mergedAi,
              taskAssignment: { ...(mergedAi.taskAssignment || {}), chat: engineId }
            }
          })
        }
        variant="global"
        onNewConversation={() => void newConversation('global')}
        focusedBooks={focusedBooks}
        onOpenBookPicker={() => setBookPickerOpen(true)}
        onRemoveFocusedBook={removeFocusedBook}
        coverage={coverage}
        onOpenSettings={onOpenSettings}
      />
      <BookPickerDialog
        open={bookPickerOpen}
        selectedIds={focusedBookIds}
        kbRows={kbRows}
        onConfirm={confirmFocusedBooks}
        onCancel={() => setBookPickerOpen(false)}
      />
      <ConfirmDialog
        open={deleteConversationOpen}
        title="删除当前对话"
        description="只删这一次，不影响其它全库对话。"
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