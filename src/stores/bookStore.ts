import { create } from 'zustand'
import type { BookData, BookPatch, Chapter } from '../global'
import {
  clampSentenceIndex,
  findChapterIndex,
  normalizeBookCollection,
  normalizeBookData,
  normalizeBookTitle,
  normalizeChapters,
  normalizeSentenceRange,
  normalizeSentences
} from '../utils/bookData'

import { applyBookPatch } from '../utils/bookPatches'
import { bookStub, FULL_BOOK_CACHE_LIMIT } from '../utils/fullBookCache'

interface BookState {
  // All books in the library
  books: BookData[]
  // Currently active book (for player)
  currentBook: BookData | null
  // Sentences of current book (for player view)
  sentences: string[]
  chapters: Chapter[]
  // Active sentence range (null = full book)
  sentenceRange: { start: number; end: number } | null
  // null = persisted base text; non-null = transient original/edit-history version
  currentVersionId: string | null
  // 阅读器模式：ai-reading=结构化卡片, listening=传统句子列表
  readerMode: 'ai-reading' | 'listening'

  // UI state
  currentView: 'shelf' | 'chat' | 'player' | 'bookmarks' | 'history' | 'logs' | 'quicktext'
  isLoading: boolean
  loadingMessage: string
  persistenceError: string | null

  // Actions
  setBooks: (books: BookData[]) => void
  addBook: (book: BookData) => void
  updateBook: (book: BookData) => void
  updateBookAndPersist: (book: BookData, retainDirtyOnFailure?: boolean) => Promise<boolean>
  updateBookProgress: (
    bookId: string,
    progress: Pick<
      BookData,
      'currentSentenceIndex' | 'currentChapterIndex' | 'progressPercent' | 'lastReadAt'
    >
  ) => void
  renameBook: (bookId: string, title: string) => Promise<boolean>
  renameChapter: (bookId: string, chapterIndex: number, title: string) => Promise<boolean>
  /**
   * 批量改章节名（AI 章节名生成用）：chapterIndex → 新标题。
   * 与 renameChapter 同语义（写 customTitle + 同步 structure.title），
   * 但合并为一次落盘。非法标题/越界 index 跳过；全部无效返回 false。
   */
  renameChaptersBatch: (bookId: string, titles: Map<number, string>) => Promise<boolean>
  restoreChapterTitle: (bookId: string, chapterIndex: number) => Promise<boolean>
  deleteEditRecord: (bookId: string, recordId: string) => Promise<boolean>
  /** 删除书籍：唯一落盘入口，返回是否成功（避免书架层重复调 IPC） */
  removeBook: (bookId: string, onWarning?: (message: string) => void) => Promise<boolean>
  setCurrentBook: (book: BookData | null) => void
  setSentences: (sentences: string[]) => void
  setChapters: (chapters: Chapter[]) => void
  setSentenceRange: (range: { start: number; end: number } | null) => void
  setCurrentVersionId: (versionId: string | null) => void
  setReaderMode: (mode: 'ai-reading' | 'listening') => void
  updateCurrentTimeMap: (timeMap: number[]) => void
  setCurrentView: (view: BookState['currentView']) => void
  setLoading: (loading: boolean, message?: string) => void
  /**
   * 打开阅读：一次 set 写入书/句/章/范围/视图，避免 activate 连打 6 次 set 触发多次重渲染。
   * 调用方应已 normalize + heal。
   */
  enterPlayerSession: (
    book: BookData,
    range: { start: number; end: number } | null,
    versionId: string | null
  ) => void
  loadBooks: () => Promise<void>
  /** 按需加载单本书完整数据并替换内存 stub */
  loadFullBook: (bookId: string) => Promise<BookData | null>
  persistBooks: () => Promise<boolean>
  /** 立即落盘（切书/退出前调用，避免防抖丢失进度） */
  flushPersist: () => Promise<boolean>
  // 全局范围边界：null 时返回全书 [0, length)
  getRangeBounds: () => { start: number; end: number }
}

// 进度/timeMap 高频更新：只写 progress.json 轻量字段，禁止把整本 sentences 过 IPC
const PERSIST_DEBOUNCE_MS = 8000
let _persistTimer: ReturnType<typeof setTimeout> | null = null
let _storeRef: {
  persistProgressOnly: () => Promise<boolean>
  mergeTimeMap: (bookId: string, timeMap: number[]) => void
} | null = null
let _persistInFlight: Promise<boolean> | null = null
/** 是否已完成至少一次 loadBooks；未 hydrate 前禁止任何写盘，防止空数组覆盖真书架 */
let booksHydrated = false

// Full base books only; transient reading versions remain owned by currentBook.
const lastUse = new Map<string, number>()
let useSequence = 0
const dirtyBooks = new Map<string, BookData>()
const pendingWrites = new Map<string, Promise<boolean>>()
let loadQueue: Promise<unknown> = Promise.resolve()

function reportPersistenceError(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error)
  console.error('[bookStore]', reason)
  useBookStore.setState({ persistenceError: reason })
}

function queueBookWrite(id: string, write: () => Promise<boolean>): Promise<boolean> {
  const previous = pendingWrites.get(id)
  const pending = (previous ? previous.then(write, write) : Promise.resolve().then(write))
    .finally(() => { if (pendingWrites.get(id) === pending) pendingWrites.delete(id) })
  pendingWrites.set(id, pending)
  return pending
}

function evictionCandidate(): BookData | undefined {
  const state = useBookStore.getState()
  return state.books.filter(b => b.sentences.length && b.id !== state.currentBook?.id && !pendingWrites.has(b.id) && !dirtyBooks.has(b.id))
    .sort((a, b) => (lastUse.get(a.id) ?? 0) - (lastUse.get(b.id) ?? 0))[0]
}

function evict(book: BookData) {
  useBookStore.setState(state => ({ books: state.books.map(b => b.id === book.id ? bookStub(b) : b) }))
  lastUse.delete(book.id)
}

async function reserveCacheSlot() {
  while (useBookStore.getState().books.filter(b => b.sentences.length).length >= FULL_BOOK_CACHE_LIMIT) {
    const candidate = evictionCandidate()
    if (candidate) { evict(candidate); continue }
    const currentId = useBookStore.getState().currentBook?.id
    const pending = [...pendingWrites].filter(([id]) => id !== currentId).map(([, promise]) => promise)
    if (!pending.length) throw new Error('全文缓存等待保存失败的书籍，请先重试保存')
    await Promise.race(pending)
  }
}

async function persistPatch(bookId: string, patch: BookPatch): Promise<boolean> {
  return queueBookWrite(bookId, async () => {
    const state = useBookStore.getState()
    const previous = state.books.find(b => b.id === bookId)
    if (!previous) return false
    let updated: BookData
    try { updated = applyBookPatch(previous, patch) } catch (error) { reportPersistenceError(error); return false }
    const previousCurrent = state.currentBook?.id === bookId ? state.currentBook : null
    // Apply only metadata to active versions; never replace their sentences/range/timeMap.
    const active = previousCurrent ? {
      ...previousCurrent,
      ...(patch.kind === 'rename-book' ? { title: updated.title } : {}),
      ...(patch.kind === 'delete-edit-record' ? { editHistory: updated.editHistory } : {}),
      ...(patch.kind === 'chapter-titles' ? {
        chapters: previousCurrent.chapters.map((chapter, index) => {
          const title = patch.titles.find(item => item.index === index)?.title
          const originalTitle = chapter.originalTitle || chapter.title
          return title ? { ...chapter, title, originalTitle, customTitle: title === originalTitle ? undefined : title } : chapter
        }),
        structure: previousCurrent.structure?.map((chapter, index) => {
          const title = patch.titles.find(item => item.index === index)?.title
          return title ? { ...chapter, title } : chapter
        })
      } : {})
    } : null
    useBookStore.setState(s => ({ books: s.books.map(b => b.id === bookId ? updated : b),
      ...(active ? { currentBook: active, chapters: active.chapters } : {}) }))
    try {
      const result = await window.api?.bookPatch(bookId, patch)
      if (!result?.success) throw new Error(result?.error || '书籍修改未保存')
      return true
    } catch (error) {
      reportPersistenceError(error)
      const restoreMetadata = (latest: BookData, original: BookData): BookData => ({
        ...latest,
        ...(patch.kind === 'rename-book' ? { title: original.title } : {}),
        ...(patch.kind === 'delete-edit-record' ? { editHistory: original.editHistory } : {}),
        ...(patch.kind === 'chapter-titles' ? { chapters: original.chapters, structure: original.structure } : {})
      })
      useBookStore.setState(s => {
        const currentBook = s.currentBook?.id === bookId && previousCurrent
          ? restoreMetadata(s.currentBook, previousCurrent) : s.currentBook
        return { books: s.books.map(b => b.id === bookId ? restoreMetadata(b, previous) : b),
          currentBook, chapters: currentBook?.chapters || s.chapters }
      })
      return false
    }
  })
}

// timeMap 合并进 books[] 的待写入缓冲（flush 前必须落地）
let timeMapMergeTimer: ReturnType<typeof setTimeout> | null = null
const pendingTimeMapRef: { bookId: string | null; timeMap: number[] | null } = {
  bookId: null,
  timeMap: null
}

function applyPendingTimeMap() {
  if (timeMapMergeTimer) {
    clearTimeout(timeMapMergeTimer)
    timeMapMergeTimer = null
  }
  const { bookId, timeMap } = pendingTimeMapRef
  pendingTimeMapRef.bookId = null
  pendingTimeMapRef.timeMap = null
  if (!bookId || !timeMap || !_storeRef) return
  _storeRef.mergeTimeMap(bookId, timeMap)
}

function debouncedPersist() {
  if (_persistTimer) clearTimeout(_persistTimer)
  _persistTimer = setTimeout(() => {
    _persistTimer = null
    applyPendingTimeMap()
    if (_storeRef) void _storeRef.persistProgressOnly()
  }, PERSIST_DEBOUNCE_MS)
}

/** 取消防抖并立刻写盘；并发调用共享同一次 in-flight */
export async function flushBookPersist(): Promise<boolean> {
  if (!booksHydrated) return false
  if (_persistTimer) {
    clearTimeout(_persistTimer)
    _persistTimer = null
  }
  applyPendingTimeMap()
  if (!_storeRef) return false
  if (_persistInFlight) return _persistInFlight
  _persistInFlight = _storeRef.persistProgressOnly().finally(() => {
    _persistInFlight = null
  })
  return _persistInFlight
}

export const useBookStore = create<BookState>((set, get) => ({
  books: [],
  currentBook: null,
  sentences: [],
  chapters: [],
  sentenceRange: null,
  currentVersionId: null,
  readerMode: 'ai-reading',
  currentView: 'shelf',
  isLoading: false,
  loadingMessage: '',
  persistenceError: null,

  setBooks: (books) => set({ books: normalizeBookCollection(books) }),

  addBook: (book) => {
    // Import already persisted in the worker. Keep memory bounded even during a batch.
    const existing = get().books.find(b => b.id === book.id)
    if (!existing?.sentences.length && get().books.filter(b => b.sentences.length).length >= FULL_BOOK_CACHE_LIMIT) {
      const candidate = evictionCandidate()
      if (candidate) evict(candidate)
      else { set(s => ({ books: [...s.books.filter(b => b.id !== book.id), bookStub(book)] })); return }
    }
    lastUse.set(book.id, ++useSequence)
    set(s => ({ books: [...s.books.filter(b => b.id !== book.id), book] }))
  },

  updateBook: (book) => {
    // Cover IPC has already saved lightweight metadata for unloaded books.
    if (!book.sentences.length) {
      set(s => ({ books: s.books.map(b => b.id === book.id ? book : b) }))
      return
    }
    void get().updateBookAndPersist(book, true)
  },

  updateBookAndPersist: (book, retainDirtyOnFailure = false) => queueBookWrite(book.id, async () => {
    const normalized = normalizeBookData(book)
    if (!normalized || !normalized.sentences.length || !booksHydrated) return false
    const previous = get().books.find(b => b.id === book.id)
    const previousDirty = dirtyBooks.get(book.id)
    const previousCurrent = get().currentBook
    dirtyBooks.set(book.id, normalized)
    let replacement = normalized
    if (!previous?.sentences.length && get().books.filter(b => b.sentences.length).length >= FULL_BOOK_CACHE_LIMIT) {
      const candidate = evictionCandidate()
      if (candidate) evict(candidate)
      else replacement = bookStub(normalized)
    }
    set(state => ({ books: state.books.map(b => b.id === book.id ? replacement : b),
      currentBook: state.currentBook?.id === book.id && state.currentVersionId === null ? normalized : state.currentBook }))
    try {
      const result = await window.api?.bookSave(normalized)
      if (!result?.success) throw new Error(result?.error || '书籍未保存')
      if (dirtyBooks.get(book.id) === normalized) dirtyBooks.delete(book.id)
      return true
    } catch (error) {
      reportPersistenceError(error)
      if (retainDirtyOnFailure) return false
      if (previousDirty) dirtyBooks.set(book.id, previousDirty)
      else dirtyBooks.delete(book.id)
      set(state => ({ books: state.books.map(b => b.id === book.id && previous ? { ...previous, currentSentenceIndex: b.currentSentenceIndex, currentChapterIndex: b.currentChapterIndex, progressPercent: b.progressPercent, lastReadAt: b.lastReadAt, timeMap: b.timeMap } : b),
        currentBook: state.currentBook === normalized ? previousCurrent : state.currentBook }))
      return false
    }
  }),

  updateBookProgress: (bookId, progress) => {
    // 编辑记录版本（非 null、非「原始」）：句数/索引与主书 books.json 可能完全不同，
    // 只更新当前会话焦点，避免把清洗版进度写坏主书。
    // null / '__original__' 仍写回主书（主流程打开书时常用 '__original__'）。
    const versionId = get().currentVersionId
    if (versionId && versionId !== '__original__') {
      // 仅内存会话态；不写盘、不碰 books[]，避免阅读中整树重渲染
      set((state) => ({
        currentBook:
          state.currentBook?.id === bookId
            ? { ...state.currentBook, ...progress }
            : state.currentBook
      }))
      return
    }
    set((state) => {
      let changed = false
      const books = state.books.map((book) => {
        if (book.id !== bookId) return book
        // 读原始版本时，用当前展示句数与主本取较小侧 clamp，防止越界
        const lengthForClamp =
          versionId === '__original__' && state.currentBook?.id === bookId
            ? Math.min(book.sentences.length, state.currentBook.sentences.length || book.sentences.length)
            : book.sentences.length
        const currentSentenceIndex = clampSentenceIndex(
          progress.currentSentenceIndex,
          lengthForClamp
        )
        const currentChapterIndex = findChapterIndex(book.chapters, currentSentenceIndex)
        const progressPercent = Math.max(0, Math.min(progress.progressPercent, 100))
        // 字段未变则保持同一引用，避免 App/书架无意义重渲染
        if (
          book.currentSentenceIndex === currentSentenceIndex &&
          book.currentChapterIndex === currentChapterIndex &&
          book.progressPercent === progressPercent &&
          book.lastReadAt === progress.lastReadAt
        ) {
          return book
        }
        changed = true
        return {
          ...book,
          ...progress,
          currentSentenceIndex,
          currentChapterIndex,
          progressPercent
        }
      })
      // 播放中进度以 playerStore 为准；不刷新 currentBook 引用，避免正文树每句重挂
      if (!changed) return state
      return { books }
    })
    debouncedPersist()
  },

  renameBook: async (bookId, value) => {
    const title = normalizeBookTitle(value)
    return title ? persistPatch(bookId, { kind: 'rename-book', title }) : false
  },

  renameChapter: (bookId, chapterIndex, title) => get().renameChaptersBatch(bookId, new Map([[chapterIndex, title]])),

  renameChaptersBatch: async (bookId, titles) => {
    if (!titles?.size) return false
    let previous = get().books.find(b => b.id === bookId)
    if (previous && !previous.sentences.length) previous = await get().loadFullBook(bookId) ?? undefined
    if (!previous) return false
    const applied = [...titles].flatMap(([index, value]) => {
      const title = normalizeBookTitle(value)
      return Number.isInteger(index) && index >= 0 && previous.chapters[index] && title ? [{ index, title }] : []
    })
    return applied.length ? persistPatch(bookId, { kind: 'chapter-titles', titles: applied }) : false
  },

  restoreChapterTitle: async (bookId, chapterIndex) => {
    let previous = get().books.find(b => b.id === bookId)
    if (previous && !previous.sentences.length) previous = await get().loadFullBook(bookId) ?? undefined
    const chapter = previous?.chapters[chapterIndex]
    return chapter ? get().renameChapter(bookId, chapterIndex, chapter.originalTitle || chapter.title) : false
  },

  deleteEditRecord: (bookId, recordId) => persistPatch(bookId, { kind: 'delete-edit-record', recordId }),

  removeBook: (bookId, onWarning) => {
    return queueBookWrite(bookId, async () => {
      try {
        const result = await window.api?.deleteBook(bookId)
        if (!result?.success) throw new Error(result?.error || '删除书籍失败')
        set((s) => ({
          books: s.books.filter((b) => b.id !== bookId),
          currentBook: s.currentBook?.id === bookId ? null : s.currentBook,
          sentences: s.currentBook?.id === bookId ? [] : s.sentences,
          chapters: s.currentBook?.id === bookId ? [] : s.chapters,
          sentenceRange: s.currentBook?.id === bookId ? null : s.sentenceRange,
          currentVersionId: s.currentBook?.id === bookId ? null : s.currentVersionId
        }))
        dirtyBooks.delete(bookId)
        lastUse.delete(bookId)
        if (result.warning) onWarning?.(result.warning)
        return true
      } catch (error) {
        reportPersistenceError(error)
        return false
      }
    })
  },

  setCurrentBook: (book) => {
    // 调用方（activateReadingBook / loadFullBook）已 normalize；此处禁止二次全量规范化
    // （大书 hash + structure 校验可达数百 ms，是打开书卡顿主因之一）
    set({
      currentBook: book,
      sentences: book?.sentences || [],
      chapters: book?.chapters || [],
      // 重置范围：跨书泄漏是最隐蔽的 bug 来源
      sentenceRange: null,
      currentVersionId: null,
      readerMode: 'ai-reading'
    })
  },

  enterPlayerSession: (book, range, versionId) => {
    const sentences = book.sentences || []
    set({
      currentBook: book,
      sentences,
      chapters: book.chapters || [],
      sentenceRange: normalizeSentenceRange(range, sentences.length),
      currentVersionId: versionId,
      readerMode: 'ai-reading',
      currentView: 'player'
    })
  },

  setSentences: (sentences) => set({ sentences: normalizeSentences(sentences) }),
  setChapters: (chapters) =>
    set((state) => ({ chapters: normalizeChapters(chapters, state.sentences.length) })),
  setCurrentVersionId: (currentVersionId) => set({ currentVersionId }),
  setReaderMode: (readerMode) => set({ readerMode }),
  updateCurrentTimeMap: (timeMap) => {
    // 播放中 live timeMap 在 playerStore；这里合并进 books[] 仅供落盘。
    // 内存更新也走防抖：避免每句 map 整库 books 触发订阅方重渲染。
    if (get().currentVersionId !== null) return
    const currentId = get().currentBook?.id
    if (!currentId) return
    pendingTimeMapRef.bookId = currentId
    pendingTimeMapRef.timeMap = timeMap
    if (timeMapMergeTimer) clearTimeout(timeMapMergeTimer)
    timeMapMergeTimer = setTimeout(() => {
      timeMapMergeTimer = null
      const { bookId, timeMap: pending } = pendingTimeMapRef
      pendingTimeMapRef.bookId = null
      pendingTimeMapRef.timeMap = null
      if (!bookId || !pending) return
      set((state) => ({
        books: state.books.map((book) =>
          book.id === bookId ? { ...book, timeMap: pending } : book
        )
      }))
      debouncedPersist()
    }, 2000)
  },

  // 虚拟范围：不再物理切片 sentences/chapters。
  // sentences/chapters 始终是 currentBook 的全局副本；
  // sentenceRange 只是 {start,end} 窗口元数据，所有索引（currentSentenceIndex/timeMap/chapters.startIndex）
  // 统一为全局索引，UI 渲染时按窗口 slice 显示。
  setSentenceRange: (range) => {
    const { currentBook: book, sentences } = get()
    if (!book || !range) {
      set({
        sentenceRange: null,
        // 对称恢复：解除范围时，sentences/chapters 回归当前书全集
        sentences: book ? book.sentences : [],
        chapters: book ? book.chapters : []
      })
      return
    }
    // 仅做合法性 clamp，不切片
    set({ sentenceRange: normalizeSentenceRange(range, sentences.length) })
  },

  setCurrentView: (currentView) => set({ currentView }),
  setLoading: (isLoading, loadingMessage = '') => set({ isLoading, loadingMessage }),

  loadBooks: async () => {
    try {
      // 轻量加载：只读 index+progress，跳过单书 JSON（启动加速）
      const shelf = await window.api?.loadShelf()
      if (shelf && Array.isArray(shelf)) {
        const now = new Date().toISOString()
        const stubBooks: BookData[] = shelf.map((sb) => ({
          id: sb.id,
          title: sb.title,
          author: sb.author,
          coverPath: sb.coverPath ?? undefined,
          coverSource: sb.coverSource ?? undefined,
          filePath: sb.filePath,
          format: sb.format,
          sentenceCount: sb.sentenceCount,
          chapterCount: sb.chapterCount,
          sentences: [], // stub: 按需加载
          chapters: [],
          currentChapterIndex: sb.currentChapterIndex ?? 0,
          currentSentenceIndex: sb.currentSentenceIndex ?? 0,
          progressPercent: sb.progressPercent ?? 0,
          isCompleted: sb.isCompleted ?? false,
          addedAt: sb.addedAt || now,
          lastReadAt: sb.lastReadAt || sb.addedAt || now,
          originalSentences: [],
          editHistory: [],
          bookmarks: []
        }))
        dirtyBooks.clear()
        lastUse.clear()
        set({ books: stubBooks, persistenceError: null })
      }
    } catch (error) {
      reportPersistenceError(error)
    } finally {
      booksHydrated = true
    }
  },

  loadFullBook: (bookId) => {
    const load = async (): Promise<BookData | null> => {
      const cached = get().books.find(b => b.id === bookId && b.sentences.length)
      if (cached) { lastUse.set(bookId, ++useSequence); return cached }
      try {
        await reserveCacheSlot()
        const book = await window.api?.loadBookData(bookId)
        if (!book) return null
        // Worker has already normalized and healed the base. App owns activation.
        lastUse.set(bookId, ++useSequence)
        set(s => ({ books: s.books.map(b => b.id === bookId ? book : b) }))
        return book
      } catch (error) { reportPersistenceError(error); return null }
    }
    const pending = loadQueue.then(load, load)
    loadQueue = pending
    return pending
  },

  persistBooks: async () => {
    if (!booksHydrated) return false
    const results = await Promise.all([...dirtyBooks.values()].map(book => get().updateBookAndPersist(book, true)))
    return results.every(Boolean)
  },

  flushPersist: () => flushBookPersist(),

  // 返回当前有效播放窗口的全局索引边界。
  // 无书 / 未设范围 → {0, sentences.length}；有范围 → clamp 后的 {start, end}。
  getRangeBounds: () => {
    const { currentBook, sentences, sentenceRange } = get()
    if (!currentBook) return { start: 0, end: 0 }
    return (
      normalizeSentenceRange(sentenceRange, sentences.length) ?? {
        start: 0,
        end: sentences.length
      }
    )
  }
}))

// 绑定 store 引用供 debouncedPersist / timeMap 合并使用
_storeRef = {
  /** 高频进度：只传 id + 进度字段，绝不带 sentences */
  persistProgressOnly: async () => {
    if (!booksHydrated) return false
    try {
      const books = useBookStore.getState().books
      if (books.length === 0) return false
      const payload = books.map((b) => ({
        id: b.id,
        currentSentenceIndex: b.currentSentenceIndex,
        currentChapterIndex: b.currentChapterIndex,
        progressPercent: b.progressPercent,
        lastReadAt: b.lastReadAt,
        isCompleted: b.isCompleted,
        timeMap: b.timeMap
      }))
      const result = await window.api?.saveProgressOnly?.(payload)
      if (!result?.success) throw new Error(result?.error || '阅读进度未保存')
      return true
    } catch (error) {
      reportPersistenceError(error)
      return false
    }
  },
  mergeTimeMap: (bookId, timeMap) => {
    useBookStore.setState((state) => ({
      books: state.books.map((book) => (book.id === bookId ? { ...book, timeMap } : book))
    }))
  }
}
