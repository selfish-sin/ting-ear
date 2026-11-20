import { create } from 'zustand'
import type {
  AiAnswerVersion,
  AiBookIngestStatus,
  AiChatChunkEvent,
  AiChatDoneEvent,
  AiChatErrorEvent,
  AiChatEntityCard,
  AiChatMemoryContext,
  AiChatMessage,
  AiChatNoteRef,
  AiChatTranscriptContext,
  AiAskContextSummary,
  AiChatSourcesEvent,
  AiChatSuggestionsEvent,
  AiConvScope,
  AiConvSummary,
  AiHistoryMessage,
  AiSourceRef,
} from '../global'
import { applyToolTracesToSteps } from '../utils/aiTurnSteps'
import {
  appendChunkPart,
  historyLoadFailure,
  newId,
  textOf,
  toChatMessage,
  toHistoryMessages,
  updateAssistant
} from './aiMessageMapping'
import { buildChapterFullText, shouldInjectFullText } from '../aiSettings'
import { findChapterIndex } from '../utils/bookData'
import { entitiesForChapter } from '../utils/atlasView'
import { useAtlasStore } from './atlasStore'
import { useBookmarkStore } from './bookmarkStore'
import { useTranscriptStore } from './transcriptStore'
import { buildTranscriptAskContext, summarizeAskContext } from '../utils/transcriptAskContext'
import { useBookStore } from './bookStore'
import { usePlayerStore } from './playerStore'
import { useSettingsStore } from './settingsStore'

type ConvSummary = AiConvSummary

/** 可被「强制调用」的能力（book=书内检索、nmem=知识库、web=联网、academic=学术） */
export type ForceCallMode = 'book' | 'nmem' | 'web' | 'academic'

/** 全库对话（侧栏「对话」页）的历史桶哨兵 bookId——与真实书 id 不相撞 */
export const GLOBAL_CHAT_BOOK_ID = '__global__'

const FORCE_CAP_LABELS: Record<ForceCallMode, string> = {
  book: '书内检索',
  nmem: '知识库',
  web: '联网',
  academic: '论文'
}
export { FORCE_CAP_LABELS }

interface AiState {
  bookId: string | null
  bookTitle: string
  messages: AiChatMessage[]
  isStreaming: boolean
  currentRequestId: string | null
  currentSources: AiSourceRef[]
  nmemStatus: 'checking' | 'online' | 'offline'
  nmemError: string | null
  /** 本书知识库同步状态 */
  bookIngestStatus: AiBookIngestStatus['status'] | 'checking'
  bookIngestError: string | null
  /**
   * 用户是否正在「主动」同步本书到 nmem（点「同步本书」按钮触发）。
   * 自动后台 ingest（导入时 autoIngestBook / 探针 catchUp）不置此标志，
   * 用于让 NmemBanner 区分：只有主动同步才显示远程索引进度条，
   * 自动后台同步不显示假加载条（避免用户误以为在做本地向量化）。
   */
  nmemManualSyncing: boolean
  quotes: string[]
  quoteRevision: number
  pendingChatFocusRequestId: number | null
  /** 朗读发现「深挖」：预填到对话输入框 */
  pendingDraft: string | null
  pendingDraftRevision: number
  conversations: ConvSummary[]
  activeConvId: string | null
  currentChapterKey: string | null
  /** 被「强制调用」的能力集合（默认空 = 自动；可多开；新建对话复位） */
  forceCallMode: ForceCallMode[]
  /** 关闭模型思考（会话级开关，默认开=不干预；新建对话复位）。真时下发厂商禁用参数 */
  thinkingOff: boolean
  /** 每条助手消息当前选中的回答版本：0=最新（消息体），>=1 对应 versions[i-1]。只读展示态，不落盘 */
  selectedVersionMap: Record<string, number>
  toggleForceCall: (mode: ForceCallMode) => void
  clearForceCall: () => void
  /** 切换「关闭思考」：会话级持久，直到手动切回（新建对话复位） */
  toggleThinking: () => void
  /** 切换某条助手消息的展示版本：0=最新，>=1 回看 versions[i-1] */
  selectVersion: (messageId: string, versionIndex: number) => void
  addQuote: (text: string) => void
  removeQuote: (index: number) => void
  clearQuotes: () => void
  requestChatFocus: () => void
  consumeChatFocusRequest: (requestId: number) => void
  requestDraft: (text: string) => void
  initialize: (
    bookId: string,
    bookTitle: string,
    chapter?: { key: string; title: string },
    /** 指定会话范围（'global'=全库对话页，ensure 直接建/恢复全库会话） */
    scope?: AiConvScope
  ) => Promise<void>
  syncChapter: (
    chapterKey: string,
    chapterTitle: string,
    options?: { force?: boolean }
  ) => Promise<void>
  refreshNmemStatus: (force?: boolean) => Promise<void>
  refreshBookIngestStatus: () => Promise<void>
  syncCurrentBookToNmem: () => Promise<boolean>
  sendMessage: (
    text: string,
    options?: {
      forceTools?: boolean
      forceToolName?: string
      transcriptContext?: AiChatTranscriptContext
      memoryContext?: AiChatMemoryContext
    }
  ) => Promise<boolean>
  /** 提问材料交接（转写台/记忆面板设置）：下一条消息带上后清空 */
  pendingAskContext: {
    transcriptContext?: AiChatTranscriptContext
    memoryContext?: AiChatMemoryContext
  } | null
  setPendingAskContext: (
    context: { transcriptContext?: AiChatTranscriptContext; memoryContext?: AiChatMemoryContext } | null
  ) => void
  cancelStream: () => Promise<void>
  clearHistory: () => Promise<void>
  loadConversations: () => Promise<void>
  newConversation: (scope?: AiConvScope) => Promise<void>
  switchConversation: (convId: string) => Promise<void>
  deleteConversation: (convId: string) => Promise<void>
  renameConversation: (convId: string, title: string) => Promise<boolean>
  /**
   * 全库会话指定检索书（会话级持久）：null=清空（回到全库检索）。
   * 仅 scope=global 会话有效；写盘走 ai:conv:focus-books，同步更新 conversations 摘要。
   */
  setFocusedBooks: (bookIds: string[] | null) => Promise<boolean>
  /** 书架「到对话中询问」交接：暂存待指定的书，对话页会话就绪后消费一次 */
  pendingGlobalFocusBooks: string[] | null
  requestGlobalFocusBooks: (bookIds: string[]) => void
  consumeGlobalFocusBooks: () => string[] | null
  /** 复制消息正文到剪贴板；text 提供时复制指定文本（版本回看场景） */
  copyMessage: (messageId: string, text?: string) => Promise<boolean>
  /** 删除单条消息（用户消息会连带删除其后紧跟的助手回复） */
  deleteMessage: (messageId: string) => Promise<void>
  /** 编辑用户消息并截断后续，重新生成 */
  editAndResend: (messageId: string, newText: string) => Promise<boolean>
  /** 重新生成某条助手回复 */
  regenerate: (assistantMessageId: string) => Promise<boolean>
  /** 错误消息重试 */
  retryError: (assistantMessageId: string) => Promise<boolean>
  /** 换一批：重新生成某条助手消息的推荐追问 */
  regenerateSuggestions: (assistantMessageId: string) => Promise<boolean>
  dispose: () => void
}

let listenerCleanups: Array<() => void> = []
/** 期望的下一个 seq；乱序 chunk 先缓冲 */
let nextSequence = 0
const seqBuffer = new Map<number, { text?: string; reasoning?: string }>()
const STREAM_COMMIT_MS = 32
let chunkTimer: ReturnType<typeof setTimeout> | null = null
let flushChunks: ((includeGaps?: boolean) => void) | null = null
let initializationGeneration = 0
let nextChatFocusRequestId = 0
/** 会话切换代际：每次 switch/delete/new/换书都递增，加载完成的旧结果据此丢弃 */
let conversationSwitchGeneration = 0

/**
 * 重新生成/编辑重发时尽量恢复口述材料：只有当那场录音还挂在当前会话/历史视图里才能重建；
 * 记忆材料只保留 [K] 映射（正文不在消息里），不会重复发送。
 */
function rebuildAskContext(summary?: AiAskContextSummary): {
  transcriptContext?: AiChatTranscriptContext
  askContext?: AiAskContextSummary
} {
  if (!summary) return {}
  const store = useTranscriptStore.getState()
  const session =
    store.session?.id === summary.sessionId
      ? store.session
      : store.viewSession?.id === summary.sessionId
        ? store.viewSession
        : null
  const segmentIds = summary.transcriptRefs?.map((ref) => ref.segmentId) || []
  const transcriptContext =
    session && segmentIds.length > 0
      ? buildTranscriptAskContext(session, { segmentIds }) || undefined
      : undefined
  return {
    ...(transcriptContext ? { transcriptContext } : {}),
    askContext: summary
  }
}

function disposeListeners(): void {
  flushChunks?.(true)
  for (const cleanup of listenerCleanups) cleanup()
  listenerCleanups = []
}

function snapshotReadingContext(): {
  autoContext?: string
  currentChapterIndex: number
} {
  const player = usePlayerStore.getState()
  const { currentBook: book, sentences, chapters } = useBookStore.getState()
  const currentChapterIndex = chapters.length
    ? findChapterIndex(chapters, player.currentSentenceIndex)
    : 0
  if (!book) return { currentChapterIndex }

  const chapter = chapters[currentChapterIndex]
  const sentence = sentences[player.currentSentenceIndex]?.trim()
  const context = [
    `书籍：${book.title}`,
    chapter?.title ? `章节：${chapter.title}` : '',
    sentence ? `当前句：${sentence}` : ''
  ].filter(Boolean)
  return {
    autoContext: context.join('\n'),
    currentChapterIndex
  }
}

function resetSeqState(): void {
  flushChunks?.(true)
  if (chunkTimer) clearTimeout(chunkTimer)
  chunkTimer = null
  nextSequence = 0
  seqBuffer.clear()
}

async function persistMessages(bookId: string, convId: string | null, messages: AiChatMessage[]): Promise<void> {
  if (!bookId || !convId || !window.api) return
  await window.api.aiConvSave(bookId, convId, toHistoryMessages(messages))
}

export const useAiStore = create<AiState>((set, get) => {
  const bindListeners = () => {
    disposeListeners()
    if (!window.api) return

    flushChunks = (includeGaps = false) => {
      if (chunkTimer) clearTimeout(chunkTimer)
      chunkTimer = null
      const requestId = get().currentRequestId
      if (!requestId) { seqBuffer.clear(); return }
      const ordered: Array<{ text?: string; reasoning?: string }> = []
      if (includeGaps) {
        for (const [, part] of [...seqBuffer].sort((a, b) => a[0] - b[0])) ordered.push(part)
        const maxSequence = Math.max(nextSequence - 1, ...seqBuffer.keys())
        nextSequence = maxSequence + 1
        seqBuffer.clear()
      } else {
        while (seqBuffer.has(nextSequence)) {
          ordered.push(seqBuffer.get(nextSequence)!)
          seqBuffer.delete(nextSequence++)
        }
      }
      if (!ordered.length) return
      // Coalesce adjacent text/reasoning runs without moving them across tool boundaries.
      const runs: Array<{ kind: 'text' | 'reasoning'; texts: string[] }> = []
      for (const part of ordered) {
        for (const kind of ['reasoning', 'text'] as const) {
          if (!part[kind]) continue
          const previous = runs[runs.length - 1]
          if (previous?.kind === kind) previous.texts.push(part[kind]!)
          else runs.push({ kind, texts: [part[kind]!] })
        }
      }
      set(state => {
        let messages = state.messages
        for (const run of runs) messages = appendChunkPart(messages, requestId, { [run.kind]: run.texts.join('') })
        return { messages }
      })
    }

    listenerCleanups = [
      window.api.onAiChatSources((event: AiChatSourcesEvent) => {
        if (event.requestId !== get().currentRequestId) return
        flushChunks?.()
        set((state) => ({
          messages: updateAssistant(state.messages, event.requestId, (message) => ({
            ...message,
            // 书内 sources：有数组就更新（含空数组表示检索完成但无命中）
            sources: event.sources,
            // 联网结果：后到的补丁可能只带 webSources；空数组不覆盖已有结果
            webSources:
              event.webSources && event.webSources.length > 0
                ? event.webSources
                : message.webSources,
            webSearchUsed:
              event.webSearchUsed !== undefined ? event.webSearchUsed : message.webSearchUsed,
            toolTraces:
              event.toolTraces && event.toolTraces.length > 0
                ? event.toolTraces
                : message.toolTraces,
            steps: event.steps?.length
              ? event.steps
              : event.toolTraces && event.toolTraces.length > 0
                ? applyToolTracesToSteps(message.steps || [], event.toolTraces)
                : message.steps,
            retrievalStatus: event.status,
            retrievalError: event.error
          })),
          currentSources: event.sources,
          // nmem 是否在线只由 aiNmemStatus 健康检查决定，不靠检索结果反推：
          // 检索完成（done）只说明拿到了结果——可能只是本地向量库兜底成功，
          // 不能据此把 nmem 置 online（否则 nmem 断了会假在线）。
          nmemStatus: event.status === 'offline' ? 'offline' : state.nmemStatus,
          nmemError: event.status === 'offline' ? event.error || '知识库未连接' : state.nmemError
        }))
      }),
      // 书架右键/批量栏/设置-知识库 tab 同步（kb:sync-books）不经过本 store，
      // 进度事件到达时刷新当前书状态，否则横幅一直停在「尚未同步」
      (window.api.onKbSyncProgress?.((progress) => {
        if (progress.bookId !== get().bookId) return
        void get().refreshBookIngestStatus()
      }) ?? (() => undefined)),
      window.api.onAiChatChunk((event: AiChatChunkEvent) => {
        if (event.requestId !== get().currentRequestId) return
        // 乱序缓冲：按 seq 重组，避免 IPC 乱序导致后续全部静默丢弃
        if (event.seq < nextSequence) return
        if (!event.text && !event.reasoning) return
        // 与已缓冲的 seq 相同：新片覆盖旧的（主进程末轮重发过完整末段，
        // 丢弃它会把该轮 text 整体丢掉 → 工具循环后回答为空）
        seqBuffer.set(event.seq, { text: event.text, reasoning: event.reasoning })
        if (!chunkTimer) chunkTimer = setTimeout(() => flushChunks?.(), STREAM_COMMIT_MS)
      }),
      window.api.onAiChatDone((event: AiChatDoneEvent) => {
        if (event.requestId !== get().currentRequestId) return
        resetSeqState()
        set((state) => ({
          messages: updateAssistant(state.messages, event.requestId, (message) => ({
            ...message,
            parts: [
              {
                type: 'text',
                text: textOf(message) || (event.cancelled ? '已停止生成' : '')
              }
            ],
            status: 'complete',
            // 停止标志：重新生成/重试时归档旧回答能标成 cancelled（未完成）
            cancelled: event.cancelled || undefined,
            retrievalStatus:
              message.retrievalStatus === 'searching' ? 'skipped' : message.retrievalStatus
          })),
          isStreaming: false,
          currentRequestId: null
        }))
        // 后端已落盘；前端再同步会话列表标题/条数
        void get().loadConversations()
      }),
      window.api.onAiChatError((event: AiChatErrorEvent) => {
        if (event.requestId !== get().currentRequestId) return
        resetSeqState()
        set((state) => ({
          messages: updateAssistant(state.messages, event.requestId, (message) => ({
            ...message,
            status: 'error',
            error: event.message,
            // 停止"检索中…"假转圈（EvidencePanel 对 searching 永远渲染 spinner）
            retrievalStatus:
              message.retrievalStatus === 'searching' ? 'skipped' : message.retrievalStatus
          })),
          isStreaming: false,
          currentRequestId: null
        }))
      }),
      // 推荐跟进问题：对话完成后异步到达，挂到对应 requestId 的助手消息上
      window.api.onAiChatSuggestions((event: AiChatSuggestionsEvent) => {
        set((state) => ({
          messages: updateAssistant(state.messages, event.requestId, (message) => ({
            ...message,
            suggestions: event.suggestions,
            suggestionsMeta: {
              usedFallback: Boolean(event.usedFallback),
              engineName: event.engineName,
              error: event.error
            }
          }))
        }))
      })
    ]
  }

  /** 内部：用已有消息列表发起生成（不追加 user 消息） */
  const startGeneration = async (
    promptMessages: AiHistoryMessage[],
    assistantPlaceholder: AiChatMessage,
    options?: {
      forceTools?: boolean
      forceToolName?: string
      transcriptContext?: AiChatTranscriptContext
      memoryContext?: AiChatMemoryContext
      /** 本轮提问范围（随消息落盘，[T]/[K] 回跳与「基于哪场录音」靠它） */
      askContext?: AiAskContextSummary
    },
    /** 原位覆写 index 处的助手消息（重新生成用，不追加新消息） */
    inPlaceIndex?: number
  ): Promise<boolean> => {
    const state = get()
    if (!state.bookId || !state.activeConvId || state.isStreaming) return false

    const quotes = [...state.quotes]
    const quoteRevision = state.quoteRevision
    // 会话范围：全书会话不注入当前章正文，autoContext 只带书名；全库会话无书上下文；本章维持现状
    const activeConv = state.conversations.find((c) => c.id === state.activeConvId)
    const scope: AiConvScope =
      activeConv?.scope === 'book' ? 'book' : activeConv?.scope === 'global' ? 'global' : 'chapter'
    const isBookScope = scope === 'book'
    const isGlobalScope = scope === 'global'
    const readingContext: { autoContext?: string; currentChapterIndex: number } = isGlobalScope
      ? { currentChapterIndex: 0 }
      : snapshotReadingContext()
    const requestContext = isGlobalScope
      ? {}
      : isBookScope
        ? {
            autoContext: `书籍：${state.bookTitle}`.trim() || undefined,
            currentChapterIndex: readingContext.currentChapterIndex
          }
        : readingContext
    // 本书笔记作为额外证据层（全库会话不带：笔记没有跨书归属信息）
    const noteRefs: AiChatNoteRef[] = isGlobalScope
      ? []
      : useBookmarkStore
          .getState()
          .bookmarks.filter(
            (b) => b.bookId === state.bookId && (b.quote?.trim() || b.note?.trim())
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 12)
          .map((b) => ({
            quote: (b.quote?.trim() || b.content).slice(0, 400),
            note: b.note?.trim() || undefined,
            sentenceIndex: b.sentenceIndex,
            chapterIndex: b.chapterIndex
          }))
    // 本章实体卡（书籍索引）：只作背景知识，全库会话不带；防剧透由 entitiesForChapter 默认处理
    const entityCards: AiChatEntityCard[] = isGlobalScope
      ? []
      : entitiesForChapter(
          useAtlasStore.getState().atlas,
          readingContext.currentChapterIndex ?? 0
        )
          .filter((entity) => entity.definition.trim())
          .slice(0, 8)
          .map((entity) => ({
            name: entity.name,
            kind: entity.kind,
            aliases: entity.aliases.slice(0, 3),
            definition: entity.definition.slice(0, 80)
          }))
    const bookStore = useBookStore.getState()
    const aiSettings = useSettingsStore.getState().settings.ai
    const maxChars = aiSettings?.chat?.fullTextMaxChars ?? 50000
    const chapters = bookStore.chapters
    const chapterMeta =
      chapters.length > 0
        ? chapters[
            Math.max(0, Math.min(readingContext.currentChapterIndex, chapters.length - 1))
          ]
        : {
            startIndex: 0,
            sentenceCount: bookStore.sentences.length
          }
    const fullText = isGlobalScope
      ? ''
      : buildChapterFullText(bookStore.sentences, chapterMeta)
    // 每轮在字数允许时注入本章，保证追问有正文上下文；全书/全库会话不注入
    const injectFullText =
      !isBookScope && !isGlobalScope && shouldInjectFullText(fullText, maxChars, false)
    const requestId = assistantPlaceholder.requestId || newId('request')
    const assistantMessage: AiChatMessage = {
      ...assistantPlaceholder,
      requestId,
      status: 'streaming',
      parts: [{ type: 'text', text: '' }],
      sources: [],
      webSources: [],
      webSearchUsed: false,
      steps: [],
      retrievalStatus: 'searching',
      notes: noteRefs.length > 0 ? noteRefs : undefined,
      ...(options?.askContext ? { askContext: options.askContext } : {}),
      error: undefined
    }

    resetSeqState()
    set((current) => ({
      messages:
        inPlaceIndex !== undefined
          ? current.messages.map((message, i) => (i === inPlaceIndex ? assistantMessage : message))
          : [...current.messages, assistantMessage],
      isStreaming: true,
      currentRequestId: requestId
    }))

    // 工具强制调用：会话级持久集合，直到手动解除（新建对话复位）；
    // 这里统一生效，编辑重发/重新生成/重试也会带上当前强制集合
    const forcedCaps = get().forceCallMode
    const forcing = forcedCaps.length > 0

    try {
      const result = await window.api.aiChat(requestId, {
        bookId: state.bookId,
        bookTitle: state.bookTitle,
        conversationId: state.activeConvId,
        messages: promptMessages,
        quotes,
        notes: noteRefs.length > 0 ? noteRefs : undefined,
        entityCards: entityCards.length > 0 ? entityCards : undefined,
        // 用户主动提问时带的口述/记忆材料（编号 [T]/[K]，与书文引用分命名空间）
        ...(options?.transcriptContext ? { transcriptContext: options.transcriptContext } : {}),
        ...(options?.memoryContext ? { memoryContext: options.memoryContext } : {}),
        scope,
        // 全库会话：把会话级指定书带给主进程，检索只在这几本里找（空=全库）
        bookIds: isGlobalScope ? activeConv?.focusedBookIds : undefined,
        injectFullText,
        fullText: injectFullText ? fullText : undefined,
        forceTools: forcing || Boolean(options?.forceTools),
        forceToolNames: forcing ? forcedCaps : undefined,
        // 思考开关：会话级持久，编辑重发/重新生成/重试同样生效
        disableThinking: get().thinkingOff,
        ...requestContext
      })
      if (result.success) {
        set((current) =>
          current.quoteRevision === quoteRevision
            ? { quotes: [], quoteRevision: current.quoteRevision + 1 }
            : current
        )
        return true
      }
      throw new Error(result.error || 'AI 请求未启动')
    } catch (error) {
      resetSeqState()
      const message = error instanceof Error ? error.message : String(error)
      set((current) => ({
        messages: updateAssistant(current.messages, requestId, (item) => ({
          ...item,
          status: 'error',
          error: message,
          // 停止"检索中…"假转圈（与 onAiChatError 一致）
          retrievalStatus:
            item.retrievalStatus === 'searching' ? 'skipped' : item.retrievalStatus
        })),
        isStreaming: false,
        currentRequestId: null
      }))
      return false
    }
  }

  return {
    bookId: null,
    bookTitle: '',
    messages: [],
    isStreaming: false,
    currentRequestId: null,
    currentSources: [],
    selectedVersionMap: {},
    nmemStatus: 'checking',
    nmemError: null,
    bookIngestStatus: 'checking',
    bookIngestError: null,
    nmemManualSyncing: false,
    quotes: [],
    quoteRevision: 0,
    pendingChatFocusRequestId: null,
    pendingDraft: null,
    pendingDraftRevision: 0,
    pendingGlobalFocusBooks: null,
    pendingAskContext: null,
    setPendingAskContext: (context) => set({ pendingAskContext: context }),
    conversations: [],
    activeConvId: null,
    currentChapterKey: null,
    forceCallMode: [],
    thinkingOff: false,

    toggleForceCall: (mode) =>
      set((state) => ({
        forceCallMode: state.forceCallMode.includes(mode)
          ? state.forceCallMode.filter((m) => m !== mode)
          : [...state.forceCallMode, mode]
      })),

    clearForceCall: () => set({ forceCallMode: [] }),

    toggleThinking: () => set((state) => ({ thinkingOff: !state.thinkingOff })),

    addQuote: (rawText) => {
      const text = rawText.trim()
      if (!text) return
      set((state) => {
        if (state.quotes.length >= 5 || state.quotes.includes(text)) return state
        return {
          quotes: [...state.quotes, text],
          quoteRevision: state.quoteRevision + 1
        }
      })
    },

    removeQuote: (index) => {
      set((state) => {
        if (index < 0 || index >= state.quotes.length) return state
        return {
          quotes: state.quotes.filter((_quote, quoteIndex) => quoteIndex !== index),
          quoteRevision: state.quoteRevision + 1
        }
      })
    },

    clearQuotes: () =>
      set((state) =>
        state.quotes.length === 0
          ? state
          : { quotes: [], quoteRevision: state.quoteRevision + 1 }
      ),

    requestChatFocus: () => {
      nextChatFocusRequestId += 1
      set({ pendingChatFocusRequestId: nextChatFocusRequestId })
    },

    requestDraft: (text) => {
      const draft = text.trim()
      if (!draft) return
      set((state) => ({
        pendingDraft: draft,
        pendingDraftRevision: state.pendingDraftRevision + 1
      }))
    },

    consumeChatFocusRequest: (requestId) => {
      set((state) =>
        state.pendingChatFocusRequestId === requestId
          ? { pendingChatFocusRequestId: null }
          : state
      )
    },

    refreshNmemStatus: async (force = false) => {
      // 静默轮询（force=false）不先置 checking：避免每 10s 把 NmemBanner loading 行
      // 插入再移除造成布局抖动。只有用户主动重试（force=true）才显示 checking 态。
      if (force) set({ nmemStatus: 'checking' })
      try {
        const result = await window.api.aiNmemStatus(force)
        set({
          nmemStatus: result.status,
          nmemError: result.status === 'offline' ? result.error || '知识库未连接' : null
        })
      } catch (error) {
        set({
          nmemStatus: 'offline',
          nmemError: error instanceof Error ? error.message : String(error)
        })
      }
    },

    refreshBookIngestStatus: async () => {
      const bookId = get().bookId
      if (!bookId || !window.api?.aiNmemBookStatus) {
        set({ bookIngestStatus: 'none', bookIngestError: null })
        return
      }
      set({ bookIngestStatus: 'checking' })
      try {
        const result = await window.api.aiNmemBookStatus(bookId)
        set({
          bookIngestStatus: result.status,
          bookIngestError: result.error || null
        })
      } catch (error) {
        set({
          bookIngestStatus: 'none',
          bookIngestError: error instanceof Error ? error.message : String(error)
        })
      }
    },

    syncCurrentBookToNmem: async () => {
      const book = useBookStore.getState().currentBook
      if (!book || !window.api?.aiNmemIngest) return false
      set({ bookIngestStatus: 'submitting', bookIngestError: null, nmemManualSyncing: true })
      try {
        const full =
          book.sentences.length > 0
            ? book
            : (await useBookStore.getState().loadFullBook(book.id)) || book
        const result = await window.api.aiNmemIngest(full, {
          // 状态 unknown（远程源可能已丢）时强制重传，否则内容未变会跳过、永远修不好
          force: get().bookIngestStatus === 'unknown'
        })
        if (result.success) {
          await get().refreshBookIngestStatus()
          set({ nmemManualSyncing: false })
          return true
        }
        set({
          bookIngestStatus: 'failed',
          bookIngestError: result.error || '同步失败',
          nmemManualSyncing: false
        })
        return false
      } catch (error) {
        set({
          bookIngestStatus: 'failed',
          bookIngestError: error instanceof Error ? error.message : String(error),
          nmemManualSyncing: false
        })
        return false
      }
    },

    initialize: async (bookId, bookTitle, chapter, scope) => {
      const generation = ++initializationGeneration
      conversationSwitchGeneration += 1
      bindListeners()
      if (get().isStreaming) {
        await get().cancelStream()
      }

      try {
        const [convResult, nmem, ingest] = await Promise.all([
          (async () => {
            try {
              // ensure：有历史则恢复 active，无则建一条；给了章则切到该章会话；
              // scope='global' 则建/恢复全库会话（__global__ 桶）
              const ensured = window.api?.aiConvEnsure
                ? await window.api.aiConvEnsure(
                    bookId,
                    chapter
                      ? { chapterKey: chapter.key, chapterTitle: chapter.title }
                      : scope
                        ? { scope }
                        : undefined
                  )
                : null
              if (ensured) {
                const listed = await window.api?.aiConvList(bookId)
                const activeId = ensured.id
                const conversations = listed?.conversations?.length
                  ? listed.conversations
                  : [
                      {
                        id: ensured.id,
                        title: ensured.title,
                        createdAt: ensured.createdAt,
                        messageCount: ensured.messages?.length ?? 0
                      }
                    ]
                const history = await window.api?.aiConvLoad(bookId, activeId)
                const messages = (history || [])
                  .map(toChatMessage)
                  .filter((m): m is AiChatMessage => !!m)
                return { activeId, conversations, messages, error: null as unknown }
              }
              // 兼容旧 preload 无 ensure
              const listed = await window.api?.aiConvList(bookId)
              if (!listed) {
                return { activeId: null as string | null, conversations: [] as ConvSummary[], messages: [] as AiChatMessage[], error: null as unknown }
              }
              let activeId = listed.activeId
              let conversations = listed.conversations
              if (conversations.length === 0) {
                const created = await window.api?.aiConvCreate(bookId)
                if (created) {
                  activeId = created.id
                  conversations = [
                    {
                      id: created.id,
                      title: created.title,
                      createdAt: created.createdAt,
                      messageCount: 0
                    }
                  ]
                }
              }
              if (!activeId && conversations[0]) activeId = conversations[0].id
              let messages: AiChatMessage[] = []
              if (activeId) {
                const history = await window.api?.aiConvLoad(bookId, activeId)
                messages = (history || [])
                  .map(toChatMessage)
                  .filter((m): m is AiChatMessage => !!m)
                void window.api?.aiConvSetActive(bookId, activeId)
              }
              return { activeId, conversations, messages, error: null as unknown }
            } catch (error) {
              return {
                activeId: null as string | null,
                conversations: [] as ConvSummary[],
                messages: [] as AiChatMessage[],
                error
              }
            }
          })(),
          window.api
            .aiNmemStatus()
            .catch((error) => ({
              status: 'offline' as const,
              checkedAt: new Date().toISOString(),
              error: error instanceof Error ? error.message : String(error)
            })),
          window.api
            ?.aiNmemBookStatus?.(bookId)
            .catch(() => ({ status: 'none' as const }))
            ?? Promise.resolve({ status: 'none' as const })
        ])

        if (generation !== initializationGeneration) return

        const sameBook = get().bookId === bookId
        set({
          bookId,
          bookTitle,
          messages: convResult.error
            ? [historyLoadFailure(convResult.error)]
            : convResult.messages,
          isStreaming: false,
          currentRequestId: null,
          currentSources: [],
          selectedVersionMap: {},
          quotes: sameBook ? get().quotes : [],
          quoteRevision: sameBook ? get().quoteRevision : get().quoteRevision + 1,
          nmemStatus: nmem.status,
          nmemError: nmem.status === 'offline' ? nmem.error || '知识库未连接' : null,
          bookIngestStatus: ingest.status,
          bookIngestError: 'error' in ingest ? ingest.error || null : null,
          conversations: convResult.conversations,
          activeConvId: convResult.activeId,
          currentChapterKey:
            scope === 'global'
              ? null
              : chapter?.key ?? get().currentChapterKey
        })
      } catch (error) {
        if (generation !== initializationGeneration) return
        set({
          bookId,
          bookTitle,
          messages: [historyLoadFailure(error)],
          isStreaming: false,
          currentRequestId: null,
          conversations: [],
          activeConvId: null,
          currentChapterKey: chapter?.key ?? null,
          bookIngestStatus: 'none',
          bookIngestError: null
        })
      }
    },

    syncChapter: async (chapterKey, chapterTitle, options) => {
      const bookId = get().bookId
      if (!bookId || !chapterKey) return
      // 当前 active 是全书会话：切章不顶掉它（设计：全书会话独立于章，不被切章事件拉走），
      // 但记录当前章，让章会话列表的过滤仍跟随阅读位置
      const activeConv = get().conversations.find((c) => c.id === get().activeConvId)
      if (activeConv?.scope === 'book') {
        if (get().currentChapterKey !== chapterKey) set({ currentChapterKey: chapterKey })
        return
      }
      // 全库会话同样独立于章，切章事件不得顶掉
      if (activeConv?.scope === 'global') {
        if (get().currentChapterKey !== null) set({ currentChapterKey: null })
        return
      }
      // force=true 时忽略「已在该章」的 early return，从磁盘重载该章消息
      // （收起侧栏期间切章、或磁盘刚写完时，展开必须看到当前章会话）
      if (options?.force !== true) {
        if (get().currentChapterKey === chapterKey && get().activeConvId) {
          const current = get().conversations.find((c) => c.id === get().activeConvId)
          if (current?.scope === 'chapter' && current.chapterKey === chapterKey) return
        }
      }
      flushChunks?.(true)
      // 切章前若当前会话有消息，先落盘，防 ensure 误判为空会话被清掉
      const prevConvId = get().activeConvId
      if (prevConvId && get().messages.length > 0) {
        await persistMessages(bookId, prevConvId, get().messages)
      }
      if (get().isStreaming) await get().cancelStream()
      const generation = ++conversationSwitchGeneration
      const ensured = window.api?.aiConvEnsure
        ? await window.api.aiConvEnsure(bookId, { chapterKey, chapterTitle })
        : null
      if (generation !== conversationSwitchGeneration || get().bookId !== bookId) return
      if (!ensured) {
        set({ currentChapterKey: chapterKey })
        return
      }
      const history = await window.api?.aiConvLoad(bookId, ensured.id)
      if (generation !== conversationSwitchGeneration || get().bookId !== bookId) return
      const listed = await window.api?.aiConvList(bookId)
      set({
        currentChapterKey: chapterKey,
        activeConvId: ensured.id,
        messages: (history || []).map(toChatMessage).filter((m): m is AiChatMessage => !!m),
        conversations: listed?.conversations ?? get().conversations,
        currentSources: [],
        selectedVersionMap: {},
        isStreaming: false,
        currentRequestId: null
      })
    },

    sendMessage: async (rawText, options) => {
      const text = rawText.trim()
      const state = get()
      if (!text || !state.bookId || state.isStreaming) return false

      // 确保有活跃会话（按章会话：禁止再光秃秃建全书会话；全库桶直接建全库会话）
      let activeConvId = state.activeConvId
      if (!activeConvId) {
        const chapterKey = get().currentChapterKey
        const conv =
          state.bookId === GLOBAL_CHAT_BOOK_ID
            ? await window.api?.aiConvCreate(state.bookId, '全库问答', { scope: 'global' })
            : chapterKey
              ? await window.api?.aiConvCreate(state.bookId, '新对话', {
                  scope: 'chapter',
                  chapterKey
                })
              : await window.api?.aiConvCreate(state.bookId, '新对话', { scope: 'chapter' })
        if (!conv) return false
        activeConvId = conv.id
        set((s) => ({
          activeConvId: conv.id,
          conversations: [
            {
              id: conv.id,
              title: conv.title,
              createdAt: conv.createdAt,
              messageCount: 0,
              scope: conv.scope,
              chapterKey: conv.chapterKey
            },
            ...s.conversations
          ]
        }))
      }

      // 提问材料（转写台/记忆面板交接）只在这一次发送生效，发完即清
      const pendingAsk = get().pendingAskContext
      const mergedOptions = {
        ...options,
        ...(options?.transcriptContext || pendingAsk?.transcriptContext
          ? { transcriptContext: options?.transcriptContext ?? pendingAsk?.transcriptContext }
          : {}),
        ...(options?.memoryContext || pendingAsk?.memoryContext
          ? { memoryContext: options?.memoryContext ?? pendingAsk?.memoryContext }
          : {})
      }
      if (pendingAsk) set({ pendingAskContext: null })
      // 范围摘要随消息落盘：[T]/[K] 回跳与「基于哪场录音」都靠它
      const askSummary = summarizeAskContext({
        bookId: state.bookId,
        transcriptContext: mergedOptions.transcriptContext,
        memoryContext: mergedOptions.memoryContext
      })

      const userMessage: AiChatMessage = {
        id: newId('user'),
        role: 'user',
        parts: [{ type: 'text', text }],
        createdAt: new Date().toISOString(),
        status: 'complete',
        ...(askSummary ? { askContext: askSummary } : {})
      }
      const assistantMessage: AiChatMessage = {
        id: newId('assistant'),
        role: 'assistant',
        parts: [{ type: 'text', text: '' }],
        createdAt: new Date().toISOString(),
        status: 'streaming',
        requestId: newId('request'),
        sources: [],
        retrievalStatus: 'searching'
      }

      const promptMessages: AiHistoryMessage[] = [
        ...toHistoryMessages(state.messages),
        { id: userMessage.id, role: 'user', content: text }
      ]

      set((s) => ({
        messages: [...s.messages, userMessage],
        activeConvId
      }))

      // 强制调用模式由 startGeneration 统一读取（编辑重发/重新生成/重试也生效）
      return startGeneration(promptMessages, assistantMessage, {
        ...mergedOptions,
        ...(askSummary ? { askContext: askSummary } : {})
      })
    },

    cancelStream: async () => {
      flushChunks?.(true)
      const requestId = get().currentRequestId
      if (!requestId) return
      // Finalize locally so a new request cannot strand this message in streaming.
      // Keep requestId for the main process's final done/error event.
      set(state => ({
        isStreaming: false,
        messages: updateAssistant(state.messages, requestId, message => ({
          ...message, status: 'complete', cancelled: true,
          retrievalStatus: message.retrievalStatus === 'searching' ? 'skipped' : message.retrievalStatus
        }))
      }))
      await window.api?.aiCancel(requestId)
    },

    clearHistory: async () => {
      const bookId = get().bookId
      if (!bookId) return
      if (get().isStreaming) await get().cancelStream()
      const result = await window.api?.aiHistoryClear(bookId)
      if (result?.success) {
        const chapterKey = get().currentChapterKey
        // 清空后按原会话范围重建：被清的是全库/全书会话 → 新会话保持同范围
        const wasGlobal =
          get().conversations.find((c) => c.id === get().activeConvId)?.scope === 'global'
        const wasBook = get().conversations.find((c) => c.id === get().activeConvId)?.scope === 'book'
        const conv = wasGlobal
          ? await window.api?.aiConvCreate(bookId, '全库问答', { scope: 'global' })
          : wasBook
            ? await window.api?.aiConvCreate(bookId, '全书问答', { scope: 'book' })
            : chapterKey
              ? await window.api?.aiConvCreate(bookId, '新对话', {
                  scope: 'chapter',
                  chapterKey
                })
              : await window.api?.aiConvCreate(bookId, '新对话', { scope: 'chapter' })
        set({
          messages: [],
          conversations: conv
            ? [
                {
                  id: conv.id,
                  title: conv.title,
                  createdAt: conv.createdAt,
                  messageCount: 0,
                  scope: conv.scope,
                  chapterKey: conv.chapterKey
                }
              ]
            : [],
          activeConvId: conv?.id ?? null,
          selectedVersionMap: {},
          currentSources: []
        })
      }
    },

    loadConversations: async () => {
      const bookId = get().bookId
      if (!bookId) return
      const list = await window.api?.aiConvList(bookId)
      if (list) {
        set({
          conversations: list.conversations,
          activeConvId: list.activeId ?? get().activeConvId
        })
      }
    },

    newConversation: async (scope) => {
      const bookId = get().bookId
      if (!bookId) return
      conversationSwitchGeneration += 1
      if (get().isStreaming) await get().cancelStream()
      const chapterKey = get().currentChapterKey
      // 全库/全书会话不绑章；本章会话按当前阅读章创建
      const isGlobal = scope === 'global'
      const isBook = scope === 'book'
      const conv = await window.api?.aiConvCreate(
        bookId,
        isGlobal ? '全库问答' : isBook ? '全书问答' : '新对话',
        isGlobal
          ? { scope: 'global' }
          : isBook
            ? { scope: 'book' }
            : { scope: 'chapter', ...(chapterKey ? { chapterKey } : {}) }
      )
      if (conv) {
        set((state) => ({
          activeConvId: conv.id,
          messages: [],
          currentSources: [],
          selectedVersionMap: {},
          forceCallMode: [],
          thinkingOff: false,
          conversations: [
            {
              id: conv.id,
              title: conv.title,
              createdAt: conv.createdAt,
              messageCount: 0,
              scope: conv.scope,
              chapterKey: conv.chapterKey
            },
            ...state.conversations
          ]
        }))
      }
    },

    setFocusedBooks: async (bookIds) => {
      const { bookId, activeConvId } = get()
      if (!bookId || !activeConvId) return false
      const res = await window.api?.aiConvFocusBooks(bookId, activeConvId, bookIds)
      if (!res?.success) return false
      const next = bookIds?.length ? [...new Set(bookIds)] : undefined
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === activeConvId ? { ...c, focusedBookIds: next } : c
        )
      }))
      return true
    },

    requestGlobalFocusBooks: (bookIds) => {
      set({ pendingGlobalFocusBooks: bookIds.length > 0 ? [...new Set(bookIds)] : null })
    },

    consumeGlobalFocusBooks: () => {
      const pending = get().pendingGlobalFocusBooks
      if (pending !== null) set({ pendingGlobalFocusBooks: null })
      return pending
    },

    switchConversation: async (convId) => {
      const bookId = get().bookId
      if (!bookId) return
      if (get().isStreaming) await get().cancelStream()
      const generation = ++conversationSwitchGeneration
      const history = await window.api?.aiConvLoad(bookId, convId)
      if (history === undefined) return
      // 竞态守卫：加载期间又切了别的会话/换了书/开了新对话，旧结果直接丢弃
      if (generation !== conversationSwitchGeneration || get().bookId !== bookId) return
      await window.api?.aiConvSetActive(bookId, convId)
      set({
        activeConvId: convId,
        messages: history
          .map(toChatMessage)
          .filter((m): m is AiChatMessage => !!m),
        currentSources: [],
        selectedVersionMap: {},
        isStreaming: false,
        currentRequestId: null
      })
    },

    deleteConversation: async (convId) => {
      const bookId = get().bookId
      if (!bookId) return
      conversationSwitchGeneration += 1
      const state = get()
      if (state.isStreaming && state.activeConvId === convId) {
        await get().cancelStream()
      }
      await window.api?.aiConvDelete(bookId, convId)
      const listed = await window.api?.aiConvList(bookId)
      let conversations = listed?.conversations || state.conversations.filter((c) => c.id !== convId)
      let activeConvId = listed?.activeId ?? null

      if (conversations.length === 0) {
        // 全库桶删空后恢复全库会话，而不是默认建章会话
        const isGlobalBucket = bookId === GLOBAL_CHAT_BOOK_ID
        const ensured = window.api?.aiConvEnsure
          ? await window.api.aiConvEnsure(bookId, isGlobalBucket ? { scope: 'global' } : undefined)
          : isGlobalBucket
            ? await window.api?.aiConvCreate(bookId, '全库问答', { scope: 'global' })
            : await window.api?.aiConvCreate(bookId)
        if (ensured) {
          activeConvId = ensured.id
          conversations = [
            {
              id: ensured.id,
              title: ensured.title,
              createdAt: ensured.createdAt,
              messageCount: 'messages' in ensured ? (ensured.messages?.length ?? 0) : 0,
              scope: ensured.scope,
              chapterKey: ensured.chapterKey
            }
          ]
        }
      }

      if (!activeConvId && conversations[0]) activeConvId = conversations[0].id

      let messages: AiChatMessage[] = []
      if (activeConvId) {
        const history = await window.api?.aiConvLoad(bookId, activeConvId)
        messages = (history || [])
          .map(toChatMessage)
          .filter((m): m is AiChatMessage => !!m)
        void window.api?.aiConvSetActive(bookId, activeConvId)
      }

      set({
        conversations,
        activeConvId,
        messages,
        currentSources: [],
        selectedVersionMap: {},
        isStreaming: false,
        currentRequestId: null
      })
    },

    renameConversation: async (convId, title) => {
      const bookId = get().bookId
      if (!bookId) return false
      const result = await window.api?.aiConvRename(bookId, convId, title)
      if (!result?.success) return false
      set((state) => ({
        conversations: state.conversations.map((c) =>
          c.id === convId ? { ...c, title: title.trim().slice(0, 60) } : c
        )
      }))
      return true
    },

    copyMessage: async (messageId, text) => {
      if (text !== undefined) {
        if (!text) return false
        try {
          await navigator.clipboard.writeText(text)
          return true
        } catch {
          return false
        }
      }
      const message = get().messages.find((m) => m.id === messageId)
      if (!message) return false
      const copyText = textOf(message)
      if (!copyText) return false
      try {
        await navigator.clipboard.writeText(copyText)
        return true
      } catch {
        return false
      }
    },

    deleteMessage: async (messageId) => {
      const state = get()
      if (state.isStreaming || !state.bookId || !state.activeConvId) return
      const index = state.messages.findIndex((m) => m.id === messageId)
      if (index < 0) return
      const target = state.messages[index]
      const next = [...state.messages]
      if (target.role === 'user') {
        // 删除用户消息及其后紧跟的助手回复
        const removeCount =
          next[index + 1]?.role === 'assistant' ? 2 : 1
        next.splice(index, removeCount)
      } else {
        next.splice(index, 1)
      }
      set({ messages: next, currentSources: [] })
      await persistMessages(state.bookId, state.activeConvId, next)
      void get().loadConversations()
    },

    editAndResend: async (messageId, newText) => {
      const text = newText.trim()
      const state = get()
      if (!text || state.isStreaming || !state.bookId || !state.activeConvId) return false
      const index = state.messages.findIndex((m) => m.id === messageId && m.role === 'user')
      if (index < 0) return false

      const edited: AiChatMessage = {
        ...state.messages[index],
        parts: [{ type: 'text', text }],
        status: 'complete'
      }
      // 截断该用户消息之后的所有内容
      const kept = [...state.messages.slice(0, index), edited]
      set({ messages: kept })

      const promptMessages: AiHistoryMessage[] = toHistoryMessages(kept)
      const assistantMessage: AiChatMessage = {
        id: newId('assistant'),
        role: 'assistant',
        parts: [{ type: 'text', text: '' }],
        createdAt: new Date().toISOString(),
        status: 'streaming',
        requestId: newId('request'),
        sources: [],
        retrievalStatus: 'searching'
      }
      return startGeneration(
        promptMessages,
        {
          ...assistantMessage,
          ...(edited.askContext ? { askContext: edited.askContext } : {})
        },
        rebuildAskContext(edited.askContext)
      )
    },

    regenerate: async (assistantMessageId) => {
      const state = get()
      if (state.isStreaming || !state.bookId || !state.activeConvId) return false
      const index = state.messages.findIndex(
        (m) => m.id === assistantMessageId && m.role === 'assistant'
      )
      if (index < 0) return false
      // 找到紧前的用户消息
      let userIndex = index - 1
      while (userIndex >= 0 && state.messages[userIndex].role !== 'user') userIndex -= 1
      if (userIndex < 0) return false

      const oldMessage = state.messages[index]
      // 归档旧回答为版本（含半截/错误/停止状态），原位替换为新生成
      const archived: AiAnswerVersion = {
        id: oldMessage.id,
        content: textOf(oldMessage) || (oldMessage.status === 'error' ? '' : ''),
        status: oldMessage.cancelled
          ? 'cancelled'
          : oldMessage.status === 'error'
            ? 'error'
            : 'complete',
        error: oldMessage.status === 'error' ? oldMessage.error : undefined,
        sources: oldMessage.sources,
        webSources: oldMessage.webSources,
        toolTraces: oldMessage.toolTraces,
        steps: oldMessage.steps,
        reasoning: oldMessage.reasoning,
        retrievalStatus:
          oldMessage.retrievalStatus === 'searching' ? 'skipped' : oldMessage.retrievalStatus,
        createdAt: oldMessage.createdAt || new Date().toISOString()
      }
      const promptMessages = toHistoryMessages(state.messages.slice(0, index))
      const assistantMessage: AiChatMessage = {
        ...oldMessage,
        id: oldMessage.id,
        parts: [{ type: 'text', text: '' }],
        createdAt: new Date().toISOString(),
        status: 'streaming',
        requestId: newId('request'),
        sources: [],
        webSources: [],
        webSearchUsed: false,
        steps: [],
        toolTraces: [],
        retrievalStatus: 'searching',
        error: undefined,
        retrievalError: undefined,
        cancelled: false,
        suggestions: undefined,
        suggestionsMeta: undefined,
        versions: [...(oldMessage.versions || []), archived]
      }
      // 原位替换（不追加）：startGeneration 在第 index 处覆写该消息
      // 重新生成沿用这条提问原来的口述材料（录音仍在时可重建，否则只保留 [T] 映射）
      const restored = rebuildAskContext(state.messages[userIndex].askContext)
      return startGeneration(
        promptMessages,
        { ...assistantMessage, ...(restored.askContext ? { askContext: restored.askContext } : {}) },
        restored,
        index
      )
    },

    retryError: async (assistantMessageId) => {
      // 错误重试与重新生成相同：归档错误回答为版本，再原位请求
      return get().regenerate(assistantMessageId)
    },

    selectVersion: (messageId, versionIndex) => {
      set((state) => ({
        selectedVersionMap: {
          ...state.selectedVersionMap,
          [messageId]: Math.max(0, versionIndex)
        }
      }))
    },

    regenerateSuggestions: async (assistantMessageId) => {
      const message = get().messages.find((m) => m.id === assistantMessageId)
      if (!message || get().isStreaming) return false
      // 旧历史落盘时没有 requestId：补一个并写回消息，让建议事件能挂回这条消息
      let requestId = message.requestId
      if (!requestId) {
        requestId = newId('request')
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === assistantMessageId ? { ...m, requestId } : m
          )
        }))
      }
      // 先把旧建议清掉，避免“换一批”期间还挂着旧 chips
      set((state) => ({
        messages: updateAssistant(state.messages, requestId as string, (m) => ({
          ...m,
          suggestions: undefined,
          suggestionsMeta: undefined
        }))
      }))
      // 把该轮为止的消息快照带上：主进程进程内上下文丢失（如重启后）时也能重建
      const index = get().messages.findIndex((m) => m.id === assistantMessageId)
      const snapshot = toHistoryMessages(get().messages.slice(0, index + 1))
      const result = await window.api?.aiChatSuggestionsRegenerate(
        requestId as string,
        get().bookId ?? '',
        get().bookTitle,
        get().activeConvId ?? '',
        snapshot
      )
      return Boolean(result?.ok)
    },

    dispose: () => {
      initializationGeneration += 1
      const requestId = get().currentRequestId
      if (requestId) void window.api?.aiCancel(requestId)
      resetSeqState()
      disposeListeners()
    }
  }
})
