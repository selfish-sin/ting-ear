import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import { useShelfMultiSelect } from '../hooks/useShelfMultiSelect'
import {
  Upload,
  BookOpen,
  Trash2,
  Scissors,
  RefreshCw,
  Image,
  Search,
  FileText,
  Star,
  X,
  Download,
  Plus,
  Folder,
  FolderPlus,
  Pencil,
  ChevronRight,
  Minus,
  ListChecks,
  CloudUpload,
  Copy,
  MessagesSquare
} from 'lucide-react'
import { useBookStore } from '../stores/bookStore'
import { useAiStore } from '../stores/aiStore'
import { useAlbumStore } from '../stores/albumStore'
import { useBookmarkStore } from '../stores/bookmarkStore'
import {
  generateCoverDataUrl,
  computeCoverHash,
  getStoredCoverHash,
  setStoredCoverHash,
  coverProtocolUrl
} from '../utils/coverGenerator'
import {
  ALBUM_TITLE_MAX_LENGTH,
  FAVORITES_ALBUM_ID,
  isFavoritesAlbum,
  sortAlbumsForDisplay
} from '../utils/albumUtils'
import { BOOK_TITLE_MAX_LENGTH, normalizeBookTitle } from '../utils/bookData'
import { buildProofreadPrompt } from '../utils/proofreadPrompt'
import { resolveShelfEmptyKind } from '../utils/shelfCopy'
import type { AlbumItem, BookData, CustomAlbum } from '../global'
import ContextMenu, { type ContextMenuGroup } from './ui/ContextMenu'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { EmptyState } from './ui/EmptyState'
import { AppSelect } from './ui/AppSelect'
import { SegmentedControl } from './ui/SegmentedControl'
import AnchoredDropdown, { type DropdownAnchor } from './ui/AnchoredDropdown'

// 与 electron/ipc/fileHandlers.ts 中的 SUPPORTED_EXTENSIONS 保持一致
const SUPPORTED_EXTENSIONS = new Set(['epub', 'txt', 'pdf', 'docx', 'md', 'html', 'htm', 'mobi', 'azw', 'azw3', 'prc'])

interface BookShelfProps {
  /** 导入单文件；成功返回书籍，失败返回 null */
  onImportFile: (
    filePath: string,
    options?: { quiet?: boolean; holdLoading?: boolean }
  ) => Promise<BookData | null>
  onOpenBook: (book: BookData) => void
  /** 直接打开章节选择页（跳过缓存，进入预选页章节页） */
  onSelectChapters?: (book: BookData) => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

type SortBy = 'recent' | 'added' | 'title'
type ViewMode = 'grid' | 'list'

import ContinueReadingCard from './bookshelf/ContinueReadingCard'
import BatchActionBar from './bookshelf/BatchActionBar'
import BookGridCard from './bookshelf/BookGridCard'
import BookListRow from './bookshelf/BookListRow'
import {
  SHELF_SCALE_MIN,
  SHELF_SCALE_MAX,
  SHELF_SCALE_DEFAULT,
  SHELF_SCALE_KEY,
  shelfGridClassName
} from './bookshelf/shelfScale'
import {
  VIRTUALIZE_THRESHOLD,
  VirtualBookGrid,
  VirtualBookList
} from './bookshelf/VirtualBookShelf'

type AlbumEditor =
  { mode: 'create'; parentId: string | null } | { mode: 'rename'; album: CustomAlbum }

export default function BookShelf({
  onImportFile,
  onOpenBook,
  onSelectChapters,
  showToast
}: BookShelfProps) {
  const books = useBookStore((s) => s.books)
  // Actions are stable refs — read via getState(), no subscription needed
  const removeBook = useBookStore.getState().removeBook
  const renameBook = useBookStore.getState().renameBook
  const loadBooks = useBookStore.getState().loadBooks
  const {
    albums,
    activeAlbumId,
    setActiveAlbumId,
    loadAlbums,
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addItem,
    removeItem,
    toggleFavorite: toggleFavoriteInStore
  } = useAlbumStore()
  const { loadBookmarks } = useBookmarkStore()
  const [isDragOver, setIsDragOver] = useState(false)
  const [isFileDrag, setIsFileDrag] = useState(false)
  const dragCounter = useRef(0)
  const [searchKeyword, setSearchKeyword] = useState('')
  const [sortBy, setSortBy] = useState<SortBy | 'custom'>('recent')
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  /** 工具条「导入 / 建专辑」下拉菜单 */
  const [toolbarMenuOpen, setToolbarMenuOpen] = useState(false)
  const [toolbarMenuAnchor, setToolbarMenuAnchor] = useState<DropdownAnchor | null>(null)
  const toolbarMenuBtnRef = useRef<HTMLButtonElement>(null)
  const [shelfScale, setShelfScale] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(SHELF_SCALE_KEY)
      const n = raw ? parseInt(raw, 10) : SHELF_SCALE_DEFAULT
      return Number.isNaN(n) ? SHELF_SCALE_DEFAULT : Math.max(SHELF_SCALE_MIN, Math.min(SHELF_SCALE_MAX, n))
    } catch { return SHELF_SCALE_DEFAULT }
  })

  useEffect(() => {
    localStorage.setItem(SHELF_SCALE_KEY, String(shelfScale))
  }, [shelfScale])
  const [contextMenu, setContextMenu] = useState<{
    book: BookData
    x: number
    y: number
    triggerElement: HTMLElement | null
  } | null>(null)
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({})
  const [isAddContentOpen, setIsAddContentOpen] = useState(false)
  const [albumEditor, setAlbumEditor] = useState<AlbumEditor | null>(null)
  const [albumTitleDraft, setAlbumTitleDraft] = useState('')
  const [bookTitleEditor, setBookTitleEditor] = useState<BookData | null>(null)
  const [bookTitleDraft, setBookTitleDraft] = useState('')

  const [reprocessProgress, setReprocessProgress] = useState<{ done: number; total: number } | null>(null)
  const [kbSyncProgress, setKbSyncProgress] = useState<{ done: number; total: number } | null>(null)

  /** 校对稿导入前预览（统计 + 抽样，确认后才真正导入）；null 表示未打开 */
  const [proofreadPreview, setProofreadPreview] = useState<{
    book: BookData
    filePath: string
    stats: { oldCount: number; newCount: number; unchanged: number; added: number; removed: number }
    preview: string[]
  } | null>(null)

  /** 校对稿导出前确认（句数/字符数/抽样 + 推荐提示词）；null 表示未打开 */
  const [exportProofreadConfirm, setExportProofreadConfirm] = useState<{
    book: BookData
    sentenceCount: number
    charCount: number
    preview: string[]
  } | null>(null)

  /** 删除确认弹窗目标：单书或批量；null 表示未打开 */
  const [deleteTarget, setDeleteTarget] = useState<
    | { mode: 'single'; book: BookData }
    | { mode: 'batch'; ids: string[] }
    | null
  >(null)
  const [deleteRemoteChecked, setDeleteRemoteChecked] = useState(false)

  /** 删除专辑确认目标；null 表示未打开 */
  const [albumDeleteTarget, setAlbumDeleteTarget] = useState<CustomAlbum | null>(null)

  /** 收藏专辑书 id 集合（唯一数据源，替代 localStorage 星标） */
  const favoriteIds = useMemo(() => {
    const fav = albums.find((a) => a.id === FAVORITES_ALBUM_ID)
    if (!fav) return new Set<string>()
    return new Set(
      fav.items.filter((i) => i.resourceType === 'book').map((i) => i.resourceId)
    )
  }, [albums])

  /** 顶栏展示：收藏固定最前 + 全部专辑扁平（不嵌套） */
  const shelfAlbums = useMemo(() => sortAlbumsForDisplay(albums), [albums])

  /**
   * 封面加载（启动加速）：
   * 1) 默认用 ting-cover 协议直读磁盘 PNG（零 base64 IPC）
   * 2) 仅对「标题/作者变了」或「协议 404」的书才生成
   * 3) 依赖 coverKey 而非整个 books，进度刷新不会重跑
   */
  const coverKey = useMemo(
    () =>
      books
        .map((b) => `${b.id}\t${b.title}\t${b.author}\t${b.coverPath || ''}\t${b.coverSource || ''}`)
        .join('\n'),
    [books]
  )

  // 协议 URL 立即可用；生成结果覆盖到 coverUrls
  const resolveCoverSrc = useCallback(
    (book: BookData): string => {
      return coverUrls[book.id] || coverProtocolUrl(book.id)
    },
    [coverUrls]
  )

  // 缺失封面：懒生成（img onError 或空闲批处理）
  const missingCoverIdsRef = useRef<Set<string>>(new Set())
  const ensureCover = useCallback(async (book: BookData) => {
    if (missingCoverIdsRef.current.has(book.id)) return
    // custom 且已有 path：协议应能加载，失败再生成
    const currentHash = computeCoverHash(book.title, book.author)
    const storedHash = getStoredCoverHash(book.id)
    // 哈希一致且非强制缺失时不重生成（协议 404 仍会走这里）
    if (storedHash === currentHash && book.coverPath) {
      // 已有匹配哈希，但协议失败 → 仍尝试读一次 dataUrl 兜底
      try {
        const dataUrl = await window.api?.getCoverDataUrl(book.id)
        if (dataUrl) {
          setCoverUrls((prev) => (prev[book.id] === dataUrl ? prev : { ...prev, [book.id]: dataUrl }))
          return
        }
      } catch {
        /* fall through */
      }
    }
    missingCoverIdsRef.current.add(book.id)
    try {
      const dataUrl = generateCoverDataUrl(book.title, book.author)
      await window.api?.saveCover?.(book.id, dataUrl)
      setStoredCoverHash(book.id, currentHash)
      setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
    } catch {
      missingCoverIdsRef.current.delete(book.id)
    }
  }, [])

  // 空闲时检查「标题变了」的 auto 封面，批量重生（不阻塞首屏）
  useEffect(() => {
    let cancelled = false
    const run = () => {
      if (cancelled) return
      const needRegen = books.filter((book) => {
        if (book.coverSource === 'custom') return false
        const currentHash = computeCoverHash(book.title, book.author)
        const stored = getStoredCoverHash(book.id)
        // 无历史哈希：沿用磁盘协议图，只记哈希
        if (stored === null) {
          setStoredCoverHash(book.id, currentHash)
          return false
        }
        return stored !== currentHash
      })
      if (needRegen.length === 0) return
      // 串行少量并发，避免启动抢 CPU
      void (async () => {
        for (const book of needRegen) {
          if (cancelled) return
          await ensureCover(book)
          await new Promise((r) => setTimeout(r, 0))
        }
      })()
    }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback
    const id = ric ? ric(run, { timeout: 2500 }) : window.setTimeout(run, 400)
    return () => {
      cancelled = true
      if (ric && typeof id === 'number') {
        const cancel = (window as unknown as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback
        cancel?.(id)
      } else {
        clearTimeout(id as number)
      }
    }
  }, [coverKey, books, ensureCover])

  useEffect(() => {
    loadAlbums()
  }, [loadAlbums])

  useEffect(() => {
    loadBookmarks()
  }, [loadBookmarks])

  const activeAlbum = albums.find((album) => album.id === activeAlbumId) || null

  // Filtered and sorted books
  const displayBooks = useMemo(() => {
    // 计算放 memo 内：外层每次渲染重建 Set/数组会让依赖每次变化，白废 memo
    const albumBookIds = activeAlbum
      ? new Set(
          activeAlbum.items
            .filter((item) => item.resourceType === 'book')
            .map((item) => item.resourceId)
        )
      : null
    const albumBookItems = activeAlbum
      ? activeAlbum.items.filter((item) => item.resourceType === 'book')
      : []
    let filtered = albumBookIds ? books.filter((book) => albumBookIds.has(book.id)) : books
    if (searchKeyword.trim()) {
      const kw = searchKeyword.trim().toLowerCase()
      filtered = filtered.filter(
        (b) => b.title.toLowerCase().includes(kw) || b.author.toLowerCase().includes(kw)
      )
    }
    const sorted = [...filtered]
    if (sortBy === 'custom' && activeAlbum) {
      const order = new Map(albumBookItems.map((item, index) => [item.resourceId, index]))
      sorted.sort(
        (a, b) =>
          (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
      )
    } else if (sortBy === 'recent') {
      sorted.sort((a, b) => new Date(b.lastReadAt).getTime() - new Date(a.lastReadAt).getTime())
    } else if (sortBy === 'added') {
      sorted.sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime())
    } else if (sortBy === 'title') {
      sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
    }
    return sorted
  }, [books, searchKeyword, sortBy, activeAlbum])

  // 空态三分支：library / album / search（displayCount > 0 时为 null）
  const shelfEmptyKind = resolveShelfEmptyKind({
    displayCount: displayBooks.length,
    searchKeyword,
    activeAlbumId
  })

  // 继续阅读：进行中的书（0 < 进度 < 100），按最近阅读排序，最多 3 本；
  // 基于 displayBooks，全部书籍与当前专辑内都显示，且随搜索/专辑过滤
  const continueReadingBooks = useMemo(() => {
    return displayBooks
      .filter((b) => b.progressPercent > 0 && b.progressPercent < 100)
      .sort((a, b) => new Date(b.lastReadAt).getTime() - new Date(a.lastReadAt).getTime())
      .slice(0, 3)
  }, [displayBooks])

  // ---- 相册式多选（长按 + 拖动刷选）----
  const {
    multiSelectMode,
    selectedIds,
    selectedCount,
    allSelected,
    toggleSelect,
    selectAll,
    clearSelection,
    exitSelection,
    handleCardClick,
    handleSelectPointerDown,
    handleSelectPointerEnter,
    handleSelectPointerUp,
    openBookSafe: openBookSafeInner,
    coverClickSafe
  } = useShelfMultiSelect(displayBooks)

  const openBookSafe = useCallback(
    (book: BookData) => openBookSafeInner(book, onOpenBook),
    [openBookSafeInner, onOpenBook]
  )

  // handleUploadCover 在下方定义；用 ref 避免顺序问题
  const uploadCoverRef = useRef<(book: BookData) => void | Promise<void>>(() => {})
  const handleCoverClick = useCallback(
    (book: BookData) => {
      coverClickSafe(book, (b) => {
        void uploadCoverRef.current(b)
      })
    },
    [coverClickSafe]
  )

  const toggleFavorite = useCallback(
    (id: string, e?: React.MouseEvent) => {
      e?.stopPropagation()
      // 走专辑队列，避免与批量加入/移出互相覆盖
      void toggleFavoriteInStore(id)
    },
    [toggleFavoriteInStore]
  )

  // ---- Batch operations ----
  const handleBatchDelete = useCallback(() => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setDeleteRemoteChecked(false)
    setDeleteTarget({ mode: 'batch', ids })
  }, [selectedIds])

  const handleBatchReprocess = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setReprocessProgress({ done: 0, total: ids.length })
    let done = 0
    for (const id of ids) {
      try {
        const result = await window.api?.reprocessBook(id)
        if (result?.success) done++
      } catch {
        // skip
      }
      setReprocessProgress({ done: done + 1, total: ids.length })
      await new Promise(r => setTimeout(r, 0))
    }
    setReprocessProgress(null)
    exitSelection()
    await loadBooks()
    showToast('success', `已清理 ${done}/${ids.length} 本书`)
  }, [selectedIds, loadBooks, showToast, exitSelection])

  const handleBatchKbSync = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setKbSyncProgress({ done: 0, total: ids.length })
    const unsub = window.api.onKbSyncProgress((p) => {
      setKbSyncProgress({ done: p.done, total: p.total })
    })
    try {
      const result = await window.api.kbSyncBooks({ bookIds: ids, force: false })
      const ok = result.synced
      const fail = result.failed
      const skip = result.skipped
      if (fail > 0) showToast('warning', `已同步 ${ok} 本，${fail} 本失败${skip ? `，${skip} 本已最新` : ''}`)
      else if (skip > 0) showToast('success', `已同步 ${ok} 本${skip ? `，${skip} 本无需同步` : ''}`)
      else showToast('success', `已同步 ${ok} 本`)
    } catch {
      showToast('error', '同步知识库失败')
    } finally {
      unsub()
      setKbSyncProgress(null)
      exitSelection()
    }
  }

  /** 到对话中询问：把书设为全库对话的指定书并跳到对话页（会话就绪后自动应用） */
  const handleAskInChat = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    useAiStore.getState().requestGlobalFocusBooks(ids)
    useBookStore.getState().setCurrentView('chat')
  }, [])

  const handleBatchExportBookmarks = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    let done = 0
    for (const id of ids) {
      try {
        const result = await window.api?.exportBookmarks(id)
        if (result?.success) done++
      } catch {
        // skip
      }
    }
    exitSelection()
    if (done > 0) showToast('success', `已导出 ${done} 本书的书签`)
    else showToast('warning', '所选书籍无书签可导出')
  }, [selectedIds, showToast, exitSelection])

  /** 批量加入已有专辑 */
  const handleBatchAddToAlbum = useCallback(
    async (albumId: string) => {
      const ids = [...selectedIds]
      if (ids.length === 0) return
      const album = albums.find((a) => a.id === albumId)
      if (!album) {
        showToast('error', '专辑不存在')
        return
      }
      let added = 0
      for (const id of ids) {
        const ok = await addItem(albumId, { resourceType: 'book', resourceId: id })
        if (ok) added++
      }
      exitSelection()
      if (added > 0) showToast('success', `已将 ${added} 本加入「${album.title}」`)
      else showToast('info', '所选书籍已在该专辑中')
    },
    [selectedIds, albums, addItem, exitSelection, showToast]
  )

  /** 新建专辑并把选中书放进去（扁平顶层，不嵌套） */
  const handleCreateAlbumWithSelected = useCallback(
    async (title: string) => {
      const ids = [...selectedIds]
      if (ids.length === 0) return
      const album = await createAlbum(title, null)
      if (!album) {
        showToast('warning', `创建失败：标题无效或写盘失败`)
        return
      }
      let added = 0
      for (const id of ids) {
        const ok = await addItem(album.id, { resourceType: 'book', resourceId: id })
        if (ok) added++
      }
      exitSelection()
      showToast('success', `已创建「${album.title}」并放入 ${added} 本书`)
    },
    [selectedIds, createAlbum, addItem, exitSelection, showToast]
  )

  /** 批量移出当前专辑 */
  const handleBatchRemoveFromAlbum = useCallback(async () => {
    if (!activeAlbum) return
    const ids = [...selectedIds]
    if (ids.length === 0) return
    let removed = 0
    for (const id of ids) {
      const ok = await removeItem(activeAlbum.id, { resourceType: 'book', resourceId: id })
      if (ok) removed++
    }
    exitSelection()
    if (removed > 0) showToast('success', `已从当前专辑移出 ${removed} 本`)
  }, [activeAlbum, selectedIds, removeItem, exitSelection, showToast])

  // ---- Single-book audio export ----
  const handleExportAudio = useCallback(
    async (book: BookData) => {
      setContextMenu(null)
      // stub（轻量书架）：按需加载完整数据
      let fullBook: BookData | null = book.sentences.length > 0 || (book.sentenceCount ?? 0) === 0 ? book : null
      if (!fullBook) {
        fullBook = await useBookStore.getState().loadFullBook(book.id)
      }
      if (!fullBook || !fullBook.sentences || fullBook.sentences.length === 0) {
        showToast('warning', '该书无文本内容')
        return
      }
      showToast('info', `开始导出《${book.title}》音频...`)

      const settings = (await window.api?.loadSettings()) as { voiceId?: string; ttsEngine?: string } | null
      const result = await window.api?.exportAudio({
        sentences: fullBook.sentences,
        voiceId: settings?.voiceId || 'zh-CN-XiaoxiaoNeural',
        speed: 1.0,
        startIndex: 0,
        endIndex: fullBook.sentences.length,
        defaultName: fullBook.title,
        engineId: settings?.ttsEngine && settings.ttsEngine !== 'system' ? settings.ttsEngine : 'edge'
      })

      if (result?.success) {
        showToast('success', `《${fullBook.title}》音频导出完成`)
      } else if (result?.error !== '取消导出') {
        showToast('error', result?.error || '导出失败')
      }
    },
    [showToast]
  )

  // ---- Batch audio export ----
  const handleBatchExportAudio = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    // 用 sentenceCount 判断（兼容 stub），先选候选
    const candidates = books.filter(
      (b) => ids.includes(b.id) && (b.sentenceCount || b.sentences.length) > 0
    )
    if (candidates.length === 0) {
      showToast('warning', '所选书籍无文本内容')
      return
    }
    let done = 0
    for (const book of candidates) {
      // stub: 按需加载完整数据
      let fullBook = book.sentences.length > 0 ? book : null
      if (!fullBook) {
        fullBook = await useBookStore.getState().loadFullBook(book.id)
      }
      if (!fullBook || !fullBook.sentences || fullBook.sentences.length === 0) continue
      showToast('info', `正在导出《${fullBook.title}》(${done + 1}/${candidates.length})...`)
      const settings = (await window.api?.loadSettings()) as { voiceId?: string; ttsEngine?: string } | null
      const result = await window.api?.exportAudio({
        sentences: fullBook.sentences,
        voiceId: settings?.voiceId || 'zh-CN-XiaoxiaoNeural',
        speed: 1.0,
        startIndex: 0,
        endIndex: fullBook.sentences.length,
        defaultName: fullBook.title,
        engineId: settings?.ttsEngine && settings.ttsEngine !== 'system' ? settings.ttsEngine : 'edge'
      })
      if (result?.success) done++
    }
    exitSelection()
    if (done > 0) showToast('success', `已导出 ${done}/${candidates.length} 本书的音频`)
    else showToast('warning', '所有导出均被取消或失败')
  }, [selectedIds, books, showToast, exitSelection])

  // ---- Single-book operations ----
  /** 串行导入一组文件；在专辑内则自动加入当前专辑 */
  const importPaths = useCallback(
    async (filePaths: string[]) => {
      if (filePaths.length === 0) return
      const batch = filePaths.length > 1
      if (batch) showToast('info', `正在导入 ${filePaths.length} 个文件…`)

      let ok = 0
      for (let i = 0; i < filePaths.length; i++) {
        if (batch) {
          useBookStore.getState().setLoading(true, `正在导入 ${i + 1}/${filePaths.length}…`)
        }
        const book = await onImportFile(filePaths[i], {
          quiet: batch,
          // 批量时中间几本保持遮罩，最后一本再由 handleImportFile 关闭
          holdLoading: batch && i < filePaths.length - 1
        })
        if (book) {
          ok++
          if (activeAlbumId) {
            await addItem(activeAlbumId, { resourceType: 'book', resourceId: book.id })
          }
        }
      }

      if (batch) {
        showToast(
          ok === filePaths.length ? 'success' : ok > 0 ? 'warning' : 'error',
          `批量导入完成：成功 ${ok}/${filePaths.length}` +
            (activeAlbumId && ok > 0 ? '（已加入当前专辑）' : '')
        )
      }
    },
    [onImportFile, activeAlbumId, addItem, showToast]
  )

  const handleSelectFile = useCallback(async () => {
    const filePaths = await window.api?.selectFile()
    if (!filePaths || filePaths.length === 0) return
    await importPaths(filePaths)
  }, [importPaths])

  const handleCreateAlbum = useCallback(() => {
    setAlbumTitleDraft('')
    // 扁平：新建始终顶层
    setAlbumEditor({ mode: 'create', parentId: null })
  }, [])

  const handleRenameAlbum = useCallback(
    (album: CustomAlbum) => {
      if (isFavoritesAlbum(album)) {
        showToast('info', '「收藏」为常驻专辑，不可改名')
        return
      }
      setAlbumTitleDraft(album.title)
      setAlbumEditor({ mode: 'rename', album })
    },
    [showToast]
  )

  const handleSubmitAlbum = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault()
      if (!albumEditor) return

      if (albumEditor.mode === 'create') {
        const album = await createAlbum(albumTitleDraft, null)
        if (!album) {
          showToast('warning', `创建失败：标题无效或写盘失败`)
          return
        }
        showToast('success', `已创建专辑“${album.title}”`)
      } else {
        if (isFavoritesAlbum(albumEditor.album)) {
          showToast('info', '「收藏」为常驻专辑，不可改名')
          setAlbumEditor(null)
          return
        }
        if (!(await renameAlbum(albumEditor.album.id, albumTitleDraft))) {
          showToast('warning', `改名失败：标题无效或写盘失败`)
          return
        }
        showToast('success', '专辑标题已更新')
      }
      setAlbumEditor(null)
    },
    [albumEditor, albumTitleDraft, createAlbum, renameAlbum, showToast]
  )

  const handleDeleteAlbum = useCallback(
    async (album: CustomAlbum) => {
      if (isFavoritesAlbum(album)) {
        showToast('info', '「收藏」为常驻专辑，不可删除')
        return
      }
      if (await deleteAlbum(album.id)) {
        showToast('success', `已删除专辑「${album.title}」`)
      } else {
        showToast('error', '删除专辑失败')
      }
    },
    [deleteAlbum, showToast]
  )

  const handleToggleAlbumBook = useCallback(
    async (bookId: string) => {
      if (!activeAlbum) return
      const item: AlbumItem = { resourceType: 'book', resourceId: bookId }
      const exists = activeAlbum.items.some(
        (entry) => entry.resourceType === 'book' && entry.resourceId === bookId
      )
      await (exists ? removeItem(activeAlbum.id, item) : addItem(activeAlbum.id, item))
    },
    [activeAlbum, addItem, removeItem]
  )

  const handleRemoveFromAlbum = useCallback(
    async (book: BookData) => {
      if (!activeAlbum) return
      await removeItem(activeAlbum.id, { resourceType: 'book', resourceId: book.id })
      showToast('success', `已将《${book.title}》移出当前专辑`)
    },
    [activeAlbum, removeItem, showToast]
  )

  const openAlbum = useCallback(
    (id: string | null) => {
      setActiveAlbumId(id)
      exitSelection()
      if (id) setSortBy('custom')
      else setSortBy('recent')
    },
    [setActiveAlbumId, exitSelection]
  )

  /** 工具条菜单：打开时用按钮 rect 锚定面板 */
  const toggleToolbarMenu = useCallback(() => {
    const el = toolbarMenuBtnRef.current
    if (el && !toolbarMenuOpen) {
      const rect = el.getBoundingClientRect()
      setToolbarMenuAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    }
    setToolbarMenuOpen((prev) => !prev)
  }, [toolbarMenuOpen])

  const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types || []).includes('Files')

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!hasFiles(e.dataTransfer)) return
    dragCounter.current += 1
    setIsFileDrag(true)
    setIsDragOver(true)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (hasFiles(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy'
    }
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current = Math.max(0, dragCounter.current - 1)
    if (dragCounter.current === 0) {
      setIsDragOver(false)
      setIsFileDrag(false)
    }
  }, [])

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current = 0
      setIsDragOver(false)
      setIsFileDrag(false)

      const dt = e.dataTransfer
      if (!dt) return
      const items = Array.from(dt.files)
      if (items.length === 0) return

      const supported: string[] = []
      const unsupported: string[] = []
      for (const f of items) {
        const path = (f as unknown as { path?: string }).path
        if (!path) continue
        const ext = path.split('.').pop()?.toLowerCase()
        if (ext && SUPPORTED_EXTENSIONS.has(ext)) supported.push(path)
        else unsupported.push(path.split(/[\\/]/).pop() || path)
      }

      if (unsupported.length > 0) {
        showToast(
          'warning',
          `已跳过 ${unsupported.length} 个不支持的文件（仅支持 EPUB / TXT / PDF / DOCX / MD / HTML / MOBI）`
        )
      }
      await importPaths(supported)
    },
    [importPaths, showToast]
  )

  const handleContextMenu = (e: React.MouseEvent<HTMLElement>, book: BookData) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({
      book,
      x: e.clientX,
      y: e.clientY,
      triggerElement: e.currentTarget
    })
  }

  const handleMenuButtonClick = (e: React.MouseEvent<HTMLButtonElement>, book: BookData) => {
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    setContextMenu({
      book,
      x: rect.right,
      y: rect.bottom + 4,
      triggerElement: e.currentTarget
    })
  }

  const handleBookCardKeyDown = (e: React.KeyboardEvent<HTMLElement>, book: BookData) => {
    // Enter：卡片自身聚焦时直接打开（子按钮的 Enter 交给按钮原生处理，如勾选切换）
    if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault()
      onOpenBook(book)
      return
    }
    // Delete：卡片自身聚焦且多选中 → 打开批量删除确认
    if (e.key === 'Delete' && multiSelectMode && e.target === e.currentTarget) {
      e.preventDefault()
      handleBatchDelete()
      return
    }
    if (!(e.shiftKey && e.key === 'F10')) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    setContextMenu({
      book,
      x: rect.left + Math.min(rect.width, 48),
      y: rect.top + Math.min(rect.height, 48),
      triggerElement: e.currentTarget
    })
  }

  const handleUploadCover = async (book: BookData) => {
    try {
      const res = await window.api?.uploadCover(book.id)
      if (res?.success && res.coverPath) {
        const dataUrl = await window.api?.getCoverDataUrl(book.id)
        if (dataUrl) {
          setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
        }
        // custom 封面也更新哈希，以备切换回 auto 时保持一致
        setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))
        useBookStore.getState().updateBook({ ...book, coverPath: res.coverPath, coverSource: 'custom' })
        showToast('success', '封面已更换')
      }
    } catch (error) {
      showToast('error', `更换封面失败: ${String(error)}`)
    }
  }
  uploadCoverRef.current = handleUploadCover

  const handleRegenerateCover = async (book: BookData) => {
    setContextMenu(null)
    const dataUrl = generateCoverDataUrl(book.title, book.author)
    const res = await window.api?.saveCover?.(book.id, dataUrl)
    setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
    // 同步更新哈希缓存
    setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))
    if (res?.success && res.coverPath) {
      useBookStore.getState().updateBook({ ...book, coverPath: res.coverPath, coverSource: 'auto' })
    }
    showToast('success', '封面已按最新样式重新生成')
  }

  const handleEditBookTitle = (book: BookData) => {
    setContextMenu(null)
    setBookTitleEditor(book)
    setBookTitleDraft(book.title)
  }

  const handleSubmitBookTitle = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!bookTitleEditor) return
    const title = normalizeBookTitle(bookTitleDraft)
    if (!title) {
      showToast('warning', `标题不能为空且不能超过 ${BOOK_TITLE_MAX_LENGTH} 个字符`)
      return
    }
    if (!(await renameBook(bookTitleEditor.id, title))) {
      showToast('error', '标题保存失败，已恢复原标题')
      return
    }
    setBookTitleEditor(null)
    showToast('success', '文章标题已更新')
  }

  const handleDeleteBook = (book: BookData) => {
    setDeleteRemoteChecked(false)
    setDeleteTarget({ mode: 'single', book })
  }

  /** 确认删除：按 checkbox 决定是否先清理远程知识库源；远程失败只 warn，不阻断本地 */
  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    const removeRemote = deleteRemoteChecked
    setDeleteTarget(null)
    setDeleteRemoteChecked(false)
    if (target.mode === 'single') {
      const book = target.book
      try {
        if (removeRemote) {
          try {
            await window.api?.kbRemoveBook(book.id)
          } catch (remoteErr) {
            // 远程删除失败不阻断本地删除 (本地已成定局)，只通知后续去 KB tab 处理孤儿
            console.warn('kbRemoveBook failed during deleteBook', remoteErr)
          }
        }
        await window.api?.deleteBook(book.id)
        removeBook(book.id)
        showToast('success', `已删除《${book.title}》${removeRemote ? '（远程源已清理）' : ''}`)
      } catch (error) {
        showToast('error', `删除失败: ${String(error)}`)
      }
      return
    }
    let deleted = 0
    for (const id of target.ids) {
      try {
        if (removeRemote) {
          try { await window.api?.kbRemoveBook(id) } catch { /* 远程失败不阻断本地 */ }
        }
        await window.api?.deleteBook(id)
        removeBook(id)
        deleted++
      } catch {
        // skip failures
      }
    }
    exitSelection()
    if (deleted > 0) showToast('success', `已删除 ${deleted} 本书${removeRemote ? '（远程源已清理）' : ''}`)
  }

  const handleExportBookmarks = async (book: BookData) => {
    try {
      const result = await window.api?.exportBookmarks(book.id)
      if (result?.success) {
        showToast('success', '书签已导出')
      } else {
        showToast('warning', result?.error || '无书签可导出')
      }
    } catch (error) {
      showToast('error', `导出失败: ${String(error)}`)
    }
  }

  const handleReprocessBook = async (book: BookData) => {
    try {
      const result = await window.api?.reprocessBook(book.id)
      if (result?.success) {
        showToast(
          'success',
          `已切除多余空格${result.stats?.spacesRemoved ? `（消除 ${result.stats.spacesRemoved} 个）` : ''}`
        )
        await loadBooks()
      } else {
        showToast('error', result?.error || '处理失败')
      }
    } catch (error) {
      showToast('error', `处理失败: ${String(error)}`)
    }
  }

  const handleShowInFolder = async (book: BookData) => {
    try {
      if (!book.filePath) {
        showToast('error', '未记录源文件路径（旧版本导入的书）')
        return
      }
      const result = await window.api?.showItemInFolder(book.filePath)
      if (result && !result.success) {
        showToast('error', result.error || '无法打开文件位置')
      } else if (result?.fallback === 'folder') {
        showToast('info', '源文件已不在原位置，已打开所在文件夹')
      }
    } catch (error) {
      showToast('error', `打开文件位置失败: ${(error as Error)?.message || '未知'}`)
    }
  }

  const handleExportProofread = async (book: BookData) => {
    try {
      const result = await window.api?.exportProofreadPreview(book.id)
      if (!result?.success) {
        showToast('error', result?.error || '无法读取书籍文本')
        return
      }
      setExportProofreadConfirm({
        book,
        sentenceCount: result.sentenceCount || 0,
        charCount: result.charCount || 0,
        preview: result.preview || []
      })
    } catch (error) {
      showToast('error', `导出校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }

  const handleConfirmExportProofread = async () => {
    if (!exportProofreadConfirm) return
    const book = exportProofreadConfirm.book
    setExportProofreadConfirm(null)
    try {
      const result = await window.api?.exportProofread(book.id)
      if (result?.success) {
        showToast('success', result.filePath ? `已导出校对稿：${result.filePath}` : '已导出校对稿')
      } else {
        showToast('error', result?.error || '导出失败')
      }
    } catch (error) {
      showToast('error', `导出校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }

  /** 一键复制推荐提示词到剪贴板 */
  const handleCopyProofreadPrompt = async () => {
    const text = buildProofreadPrompt(exportProofreadConfirm?.book.title || '')
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      showToast('success', '提示词已复制，连同校对稿一起发给 AI 即可')
    } catch {
      showToast('error', '复制失败，请手动复制提示词')
    }
  }

  const handleImportProofread = async (book: BookData) => {
    try {
      const preview = await window.api?.proofreadPreview(book.id)
      if (!preview?.success) {
        if (!preview?.canceled) showToast('error', preview?.error || '无法读取校对稿')
        return
      }
      if (!preview.filePath || !preview.stats) return
      setProofreadPreview({
        book,
        filePath: preview.filePath,
        stats: preview.stats,
        preview: preview.preview || []
      })
    } catch (error) {
      showToast('error', `读取校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }

  const handleConfirmImportProofread = async () => {
    if (!proofreadPreview) return
    const { book, filePath } = proofreadPreview
    setProofreadPreview(null)
    try {
      const result = await window.api?.importProofread(book.id, filePath)
      if (result?.success) {
        const stats = result.stats
        const countNote = stats ? `（${stats.oldCount} 句 → ${stats.newCount} 句）` : ''
        showToast('success', `已导入校对稿${countNote}，导入前文本已备份为版本`)
        await loadBooks()
      } else {
        showToast('error', result?.error || '导入失败')
      }
    } catch (error) {
      showToast('error', `导入校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }

  const bookMenuGroups: ContextMenuGroup[] = contextMenu
    ? [
        {
          id: 'reading',
          items: [
            {
              id: 'open',
              label: '打开阅读',
              icon: <BookOpen className="h-4 w-4" />,
              onSelect: () => onOpenBook(contextMenu.book)
            },
            ...(onSelectChapters
              ? [{
                  id: 'chapters',
                  label: '选择章节',
                  icon: <ListChecks className="h-4 w-4" />,
                  onSelect: () => onSelectChapters(contextMenu.book)
                }]
              : []),
            {
              id: 'ask-in-chat',
              label: '到对话中询问',
              icon: <MessagesSquare className="h-4 w-4" />,
              onSelect: () => handleAskInChat([contextMenu.book.id])
            },
            {
              id: 'favorite',
              label: favoriteIds.has(contextMenu.book.id) ? '取消收藏' : '收藏',
              icon: (
                <Star
                  className={`h-4 w-4 ${
                    favoriteIds.has(contextMenu.book.id) ? 'fill-current text-amber-400' : ''
                  }`}
                />
              ),
              onSelect: () => toggleFavorite(contextMenu.book.id)
            },
            {
              id: 'show-in-folder',
              label: '在文件夹中打开',
              icon: <Folder className="h-4 w-4" />,
              onSelect: () => void handleShowInFolder(contextMenu.book)
            }
          ]
        },
        ...(activeAlbum
          ? [{
              id: 'album',
              items: [
                {
                  id: 'album-remove',
                  label: '从专辑移出',
                  icon: <X className="h-4 w-4" />,
                  onSelect: () => handleRemoveFromAlbum(contextMenu.book)
                }
              ]
            }]
          : []),
        {
          id: 'metadata',
          items: [
            {
              id: 'cover-upload',
              label: '更换封面',
              icon: <Image className="h-4 w-4" />,
              onSelect: () => handleUploadCover(contextMenu.book)
            }
          ]
        },
        {
          id: 'proofread',
          items: [
            {
              id: 'export-proofread',
              label: '导出校对稿',
              icon: <Download className="h-4 w-4" />,
              onSelect: () => void handleExportProofread(contextMenu.book)
            },
            {
              id: 'import-proofread',
              label: '导入校对稿',
              icon: <Upload className="h-4 w-4" />,
              onSelect: () => void handleImportProofread(contextMenu.book)
            }
          ]
        },
        {
          id: 'danger',
          items: [
            {
              id: 'delete',
              label: '删除书籍',
              icon: <Trash2 className="h-4 w-4" />,
              danger: true,
              onSelect: () => handleDeleteBook(contextMenu.book)
            }
          ]
        },
        {
          id: 'more',
          items: [
            {
              id: 'more',
              label: '更多',
              onSelect: () => undefined,
              submenu: [
                {
                  id: 'rename',
                  label: '重命名',
                  icon: <Pencil className="h-4 w-4" />,
                  onSelect: () => handleEditBookTitle(contextMenu.book)
                },
                {
                  id: 'export-bookmarks',
                  label: '导出书签',
                  icon: <Upload className="h-4 w-4" />,
                  onSelect: () => handleExportBookmarks(contextMenu.book)
                },
                {
                  id: 'export-audio',
                  label: '导出音频',
                  icon: <Download className="h-4 w-4" />,
                  onSelect: () => handleExportAudio(contextMenu.book)
                },
                {
                  id: 'kb-sync',
                  label: '同步到知识库',
                  icon: <CloudUpload className="h-4 w-4" />,
                  onSelect: async () => {
                    const book = contextMenu.book
                    try {
                      const result = await window.api.kbSyncBooks({ bookIds: [book.id], force: false })
                      const r = result.results[0]
                      if (r && !r.ok) showToast('error', `《${book.title}》同步失败：${r.error || '未知原因'}`)
                      else if (r?.skipped) showToast('info', `《${book.title}》已是最新，无需同步`)
                      else showToast('success', `《${book.title}》已提交知识库同步`)
                    } catch (e) {
                      showToast('error', `《${book.title}》同步失败：${(e as Error)?.message || '未知'}`)
                    }
                  }
                },
                {
                  id: 'reprocess',
                  label: '切除空格',
                  icon: <Scissors className="h-4 w-4" />,
                  onSelect: () => handleReprocessBook(contextMenu.book)
                },
                {
                  id: 'cover-regenerate',
                  label: '重新生成封面',
                  icon: <RefreshCw className="h-4 w-4" />,
                  onSelect: () => handleRegenerateCover(contextMenu.book)
                }
              ]
            }
          ]
        }
      ]
    : []

  return (
    <div
      className={`relative flex-1 flex flex-col transition-colors duration-200 overflow-hidden ${
        isDragOver ? 'bg-primary/5 dark:bg-primary/10' : 'bg-transparent'
      }`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag-and-drop upload overlay */}
      {isDragOver && isFileDrag && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-primary/10 dark:bg-primary/15 backdrop-blur-sm pointer-events-none">
          <div className="flex flex-col items-center gap-4 px-10 py-12 rounded-3xl border-2 border-dashed border-primary/60 bg-white/80 dark:bg-dark-raised/80 shadow-card">
            <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center">
              <Upload className="w-8 h-8 text-primary" />
            </div>
            <p className="text-lg font-semibold text-primary">释放以导入书籍</p>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              EPUB · TXT · PDF · DOCX · MD · HTML · MOBI
            </p>
          </div>
        </div>
      )}

      {/* Album tabs：全部 + 收藏(常驻最前) + 其它专辑；仅顶栏展示 */}
      <div className="flex items-center gap-1.5 px-4 pt-3.5 overflow-x-auto flex-shrink-0">
        <button
          type="button"
          onClick={() => openAlbum(null)}
          className={`chip whitespace-nowrap ${!activeAlbumId ? 'bg-primary/10 text-primary' : 'chip-idle'}`}
        >
          全部书籍
        </button>
        {shelfAlbums.map((album) => {
          const isActive = activeAlbumId === album.id
          const isFav = isFavoritesAlbum(album)
          const count = album.items.filter((i) => i.resourceType === 'book').length
          return (
            <div
              key={album.id}
              className={`chip whitespace-nowrap inline-flex items-center gap-1 pr-1 group ${
                isActive ? 'bg-primary/10 text-primary' : 'chip-idle'
              }`}
            >
              <button
                type="button"
                onClick={() => openAlbum(album.id)}
                className="inline-flex items-center gap-1 min-w-0 max-w-[9rem]"
                title={isFav ? '常驻专辑：收藏' : album.title}
              >
                {isFav ? (
                  <Star className="w-3.5 h-3.5 opacity-90 fill-amber-400 text-amber-400 flex-shrink-0" />
                ) : (
                  <Folder className="w-3.5 h-3.5 opacity-80 flex-shrink-0" />
                )}
                <span className="truncate">{album.title}</span>
                <span className="text-[10px] opacity-60 flex-shrink-0">{count}</span>
              </button>
              {!isFav && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setAlbumDeleteTarget(album)
                  }}
                  className="p-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/10 dark:hover:bg-white/10 text-gray-400 hover:text-red-500 flex-shrink-0"
                  title="删除专辑"
                  aria-label={`删除专辑 ${album.title}`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )
        })}
        <button type="button" onClick={handleCreateAlbum} className="icon-btn-sm" title="新建专辑">
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {activeAlbum && (
        <div className="flex items-center gap-2 px-4 pt-2 text-xs text-gray-500 dark:text-gray-400 flex-shrink-0">
          <button type="button" onClick={() => openAlbum(null)} className="hover:text-primary">
            全部书籍
          </button>
          <ChevronRight className="w-3 h-3" />
          <span className="inline-flex items-center gap-1.5 max-w-xs">
            <span className="truncate font-medium text-gray-600 dark:text-gray-300" title={activeAlbum.title}>
              {activeAlbum.title}
            </span>
            {!isFavoritesAlbum(activeAlbum) && (
              <button
                type="button"
                onClick={() => handleRenameAlbum(activeAlbum)}
                className="p-1 hover:text-primary"
                title="编辑专辑标题"
              >
                <Pencil className="w-3 h-3" />
              </button>
            )}
            {isFavoritesAlbum(activeAlbum) && (
              <span className="text-[10px] text-amber-500/80">常驻</span>
            )}
          </span>
        </div>
      )}

      {/* Top toolbar */}
      <div className="panel-chrome flex items-center gap-3 px-4 py-3 border-b border-gray-200/60 dark:border-dark-border flex-shrink-0">
        <div className="flex-1 relative max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
          <input
            type="text"
            placeholder="搜索书名或作者"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            className="field-input pl-9 pr-3 py-1.5"
          />
        </div>

        <AppSelect<SortBy | 'custom'>
          value={sortBy}
          onChange={setSortBy}
          ariaLabel="排序方式"
          options={[
            { value: 'recent', label: '最近阅读' },
            { value: 'added', label: '添加时间' },
            { value: 'title', label: '书名' },
            ...(activeAlbum ? [{ value: 'custom' as const, label: '专辑顺序' }] : [])
          ]}
        />

        <SegmentedControl<ViewMode>
          value={viewMode}
          onChange={setViewMode}
          ariaLabel="视图切换"
          options={[
            { value: 'grid', label: '网格' },
            { value: 'list', label: '列表' }
          ]}
        />

        {/* 书架缩放滑块 — 仅网格视图下显示 */}
        {viewMode === 'grid' && (
          <div className="flex items-center gap-1 bg-gray-100/90 dark:bg-white/[0.05] rounded-xl px-1.5 py-1">
            <button
              onClick={() => setShelfScale((s) => Math.max(SHELF_SCALE_MIN, s - 1))}
              disabled={shelfScale <= SHELF_SCALE_MIN}
              className="icon-btn-sm disabled:opacity-30"
              title="缩小"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={SHELF_SCALE_MIN}
              max={SHELF_SCALE_MAX}
              step={1}
              value={shelfScale}
              onChange={(e) => setShelfScale(Number(e.target.value))}
              className="w-20 h-1 accent-primary cursor-pointer"
              title={`缩放：${shelfScale}/${SHELF_SCALE_MAX}`}
            />
            <button
              onClick={() => setShelfScale((s) => Math.min(SHELF_SCALE_MAX, s + 1))}
              disabled={shelfScale >= SHELF_SCALE_MAX}
              className="icon-btn-sm disabled:opacity-30"
              title="放大"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 导入 / 建专辑：一个 icon-btn 收进下拉菜单 */}
        <button
          ref={toolbarMenuBtnRef}
          type="button"
          onClick={toggleToolbarMenu}
          aria-haspopup="menu"
          aria-expanded={toolbarMenuOpen}
          className="icon-btn-sm"
          title="导入 / 新建专辑"
        >
          <Plus className="w-4 h-4" />
        </button>
        <AnchoredDropdown
          open={toolbarMenuOpen}
          anchor={toolbarMenuAnchor}
          onClose={() => setToolbarMenuOpen(false)}
          align="right"
          minWidth={168}
        >
          <button
            type="button"
            onClick={() => {
              setToolbarMenuOpen(false)
              void handleSelectFile()
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5"
          >
            <Upload className="w-4 h-4" />
            <span>导入书籍</span>
          </button>
          {activeAlbum && (
            <button
              type="button"
              onClick={() => {
                setToolbarMenuOpen(false)
                setIsAddContentOpen(true)
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5"
            >
              <Plus className="w-4 h-4" />
              <span>添加内容</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setToolbarMenuOpen(false)
              handleCreateAlbum()
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5"
          >
            <FolderPlus className="w-4 h-4" />
            <span>新建专辑</span>
          </button>
        </AnchoredDropdown>

        <span className="ml-auto text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">
          共 {displayBooks.length} 本
        </span>
      </div>

      <BatchActionBar
        selectedCount={selectedCount}
        allSelected={allSelected}
        multiSelectMode={multiSelectMode}
        reprocessProgress={reprocessProgress}
        kbSyncProgress={kbSyncProgress}
        albums={albums}
        activeAlbumId={activeAlbumId}
        onSelectAll={selectAll}
        onClearSelection={clearSelection}
        onExitSelection={exitSelection}
        onBatchReprocess={handleBatchReprocess}
        onBatchKbSync={handleBatchKbSync}
        onBatchAskInChat={() => {
          const ids = [...selectedIds]
          exitSelection()
          handleAskInChat(ids)
        }}
        onBatchExportBookmarks={handleBatchExportBookmarks}
        onBatchExportAudio={handleBatchExportAudio}
        onBatchDelete={handleBatchDelete}
        onAddToAlbum={handleBatchAddToAlbum}
        onCreateAlbumWithSelected={handleCreateAlbumWithSelected}
        onRemoveFromCurrentAlbum={activeAlbum ? handleBatchRemoveFromAlbum : undefined}
      />

      {/* Book list / Empty state — 书多时虚拟滚动，避免一次挂载上百张卡片 */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-shrink-0 px-4 pt-4">
          {continueReadingBooks.length > 0 && (
            <div className="flex gap-3 overflow-x-auto pb-1 mb-4">
              {continueReadingBooks.map((book) => (
                <ContinueReadingCard
                  key={book.id}
                  book={book}
                  coverUrl={resolveCoverSrc(book)}
                  onOpen={onOpenBook}
                  onCoverError={ensureCover}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 min-h-0 px-4 pb-4">
          {displayBooks.length === 0 ? (
            <div
              className={`h-full flex flex-col items-center justify-center border-2 border-dashed rounded-3xl transition-all mx-1 ${
                isDragOver
                  ? 'border-primary bg-primary/5'
                  : 'panel-empty border-gray-200 dark:border-dark-border bg-white/40 dark:bg-dark-surface/40'
              }`}
            >
              {shelfEmptyKind === 'library' && (
                <EmptyState
                  icon={<FileText className="w-6 h-6" />}
                  title="书架还是空的"
                  description="拖入 EPUB / TXT / PDF / DOCX / MD / HTML / MOBI"
                  action={
                    <button onClick={handleSelectFile} className="btn-primary px-6 py-2.5">
                      <Upload className="w-4 h-4" />
                      <span>导入书籍</span>
                    </button>
                  }
                />
              )}
              {shelfEmptyKind === 'album' && (
                <EmptyState
                  icon={<Folder className="w-6 h-6" />}
                  title="这个专辑还是空的"
                  description="从「全部书籍」加入，或导入新书"
                  action={
                    <button
                      type="button"
                      onClick={() => openAlbum(null)}
                      className="btn-secondary px-6 py-2.5"
                    >
                      返回全部书籍
                    </button>
                  }
                />
              )}
              {shelfEmptyKind === 'search' && (
                <EmptyState
                  icon={<Search className="w-6 h-6" />}
                  title={`没有匹配「${searchKeyword.trim()}」的书`}
                  action={
                    <button
                      type="button"
                      onClick={() => setSearchKeyword('')}
                      className="btn-secondary px-6 py-2.5"
                    >
                      清除搜索
                    </button>
                  }
                />
              )}
            </div>
          ) : viewMode === 'grid' ? (
            displayBooks.length >= VIRTUALIZE_THRESHOLD ? (
              <VirtualBookGrid
                books={displayBooks}
                shelfScale={shelfScale}
                gridClassName={shelfGridClassName(shelfScale)}
                renderItem={(book) => (
                  <BookGridCard
                    key={book.id}
                    book={book}
                    shelfScale={shelfScale}
                    coverUrl={resolveCoverSrc(book)}
                    selected={selectedIds.has(book.id)}
                    favorited={favoriteIds.has(book.id)}
                    multiSelectMode={multiSelectMode}
                    onToggleSelect={toggleSelect}
                    onCardClick={handleCardClick}
                    onToggleFavorite={toggleFavorite}
                    onOpen={openBookSafe}
                    onUploadCover={handleCoverClick}
                    onContextMenu={handleContextMenu}
                    onMenuButtonClick={handleMenuButtonClick}
                    onKeyDown={handleBookCardKeyDown}
                    onCoverError={ensureCover}
                    onSelectPointerDown={handleSelectPointerDown}
                    onSelectPointerEnter={handleSelectPointerEnter}
                    onSelectPointerUp={handleSelectPointerUp}
                  />
                )}
              />
            ) : (
              <div className={`h-full overflow-y-auto ${shelfGridClassName(shelfScale)} content-start`}>
                {displayBooks.map((book) => (
                  <BookGridCard
                    key={book.id}
                    book={book}
                    shelfScale={shelfScale}
                    coverUrl={resolveCoverSrc(book)}
                    selected={selectedIds.has(book.id)}
                    favorited={favoriteIds.has(book.id)}
                    multiSelectMode={multiSelectMode}
                    onToggleSelect={toggleSelect}
                    onCardClick={handleCardClick}
                    onToggleFavorite={toggleFavorite}
                    onOpen={openBookSafe}
                    onUploadCover={handleCoverClick}
                    onContextMenu={handleContextMenu}
                    onMenuButtonClick={handleMenuButtonClick}
                    onKeyDown={handleBookCardKeyDown}
                    onCoverError={ensureCover}
                    onSelectPointerDown={handleSelectPointerDown}
                    onSelectPointerEnter={handleSelectPointerEnter}
                    onSelectPointerUp={handleSelectPointerUp}
                  />
                ))}
              </div>
            )
          ) : displayBooks.length >= VIRTUALIZE_THRESHOLD ? (
            <VirtualBookList
              books={displayBooks}
              renderItem={(book) => (
                <BookListRow
                  key={book.id}
                  book={book}
                  coverUrl={resolveCoverSrc(book)}
                  selected={selectedIds.has(book.id)}
                  favorited={favoriteIds.has(book.id)}
                  multiSelectMode={multiSelectMode}
                  onToggleSelect={toggleSelect}
                  onCardClick={handleCardClick}
                  onToggleFavorite={toggleFavorite}
                  onOpen={openBookSafe}
                  onUploadCover={handleCoverClick}
                  onContextMenu={handleContextMenu}
                  onMenuButtonClick={handleMenuButtonClick}
                  onKeyDown={handleBookCardKeyDown}
                  onCoverError={ensureCover}
                  onSelectPointerDown={handleSelectPointerDown}
                  onSelectPointerEnter={handleSelectPointerEnter}
                  onSelectPointerUp={handleSelectPointerUp}
                />
              )}
            />
          ) : (
            <div className="h-full overflow-y-auto flex flex-col gap-2">
              {displayBooks.map((book) => (
                <BookListRow
                  key={book.id}
                  book={book}
                  coverUrl={resolveCoverSrc(book)}
                  selected={selectedIds.has(book.id)}
                  favorited={favoriteIds.has(book.id)}
                  multiSelectMode={multiSelectMode}
                  onToggleSelect={toggleSelect}
                  onCardClick={handleCardClick}
                  onToggleFavorite={toggleFavorite}
                  onOpen={openBookSafe}
                  onUploadCover={handleCoverClick}
                  onContextMenu={handleContextMenu}
                  onMenuButtonClick={handleMenuButtonClick}
                  onKeyDown={handleBookCardKeyDown}
                  onCoverError={ensureCover}
                  onSelectPointerDown={handleSelectPointerDown}
                  onSelectPointerEnter={handleSelectPointerEnter}
                  onSelectPointerUp={handleSelectPointerUp}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <ContextMenu
        open={contextMenu !== null}
        point={{ x: contextMenu?.x ?? 0, y: contextMenu?.y ?? 0 }}
        groups={bookMenuGroups}
        ariaLabel="书籍操作"
        triggerElement={contextMenu?.triggerElement}
        onClose={() => setContextMenu(null)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget?.mode === 'single'
            ? `删除《${deleteTarget.book.title}》`
            : deleteTarget
              ? `删除选中的 ${deleteTarget.ids.length} 本书`
              : ''
        }
        description="进度和书签将一并清除。"
        checkboxLabel="同时删除远程知识库源"
        checkboxChecked={deleteRemoteChecked}
        onCheckboxChange={setDeleteRemoteChecked}
        danger
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => {
          setDeleteTarget(null)
          setDeleteRemoteChecked(false)
        }}
      />

      <ConfirmDialog
        open={albumDeleteTarget !== null}
        title={albumDeleteTarget ? `删除专辑「${albumDeleteTarget.title}」` : ''}
        description="专辑内的书籍不会被删除，只是移出该专辑。"
        danger
        confirmLabel="删除"
        onConfirm={() => {
          const album = albumDeleteTarget
          setAlbumDeleteTarget(null)
          if (album) void handleDeleteAlbum(album)
        }}
        onCancel={() => setAlbumDeleteTarget(null)}
      />

      {bookTitleEditor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setBookTitleEditor(null)}
        >
          <form
            onSubmit={handleSubmitBookTitle}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md rounded-lg bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">编辑文章标题</h3>
              <button
                type="button"
                onClick={() => setBookTitleEditor(null)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <label
              className="block text-sm text-gray-600 dark:text-gray-300 mb-2"
              htmlFor="book-title-input"
            >
              文章标题（1-{BOOK_TITLE_MAX_LENGTH} 个字符）
            </label>
            <input
              id="book-title-input"
              autoFocus
              value={bookTitleDraft}
              maxLength={BOOK_TITLE_MAX_LENGTH}
              onChange={(event) => setBookTitleDraft(event.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setBookTitleEditor(null)}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {proofreadPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setProofreadPreview(null)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                导入校对稿 · 《{proofreadPreview.book.title}》
              </h3>
              <button
                type="button"
                onClick={() => setProofreadPreview(null)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-400 mb-3">
              请确认校对稿内容后再导入；导入前当前文本会备份为「外部校对」版本，可从阅读器版本菜单回退。
            </p>
            <div className="grid grid-cols-4 gap-2 mb-3 text-center">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.oldCount}
                </div>
                <div className="text-[10px] text-gray-400">原句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.newCount}
                </div>
                <div className="text-[10px] text-gray-400">新句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.unchanged}
                </div>
                <div className="text-[10px] text-gray-400">完全相同</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  +{proofreadPreview.stats.added} / -{proofreadPreview.stats.removed}
                </div>
                <div className="text-[10px] text-gray-400">新增 / 删除</div>
              </div>
            </div>
            <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-56 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line">
              {proofreadPreview.preview.join('\n')}
              {proofreadPreview.stats.newCount > proofreadPreview.preview.length && (
                <span className="text-gray-400">
                  {'\n'}(…共 {proofreadPreview.stats.newCount} 句，导入后可全文查看)
                </span>
              )}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setProofreadPreview(null)}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmImportProofread()}
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {exportProofreadConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setExportProofreadConfirm(null)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                导出校对稿 · 《{exportProofreadConfirm.book.title}》
              </h3>
              <button
                type="button"
                onClick={() => setExportProofreadConfirm(null)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-400 mb-3">
              将导出当前正文为 TXT（每句一行，UTF-8），供外部 AI 校对；校对结果通过「导入校对稿」回写，
              导入前文本会自动备份，可在阅读器版本菜单回退。
            </p>
            <div className="grid grid-cols-3 gap-2 mb-3 text-center">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {exportProofreadConfirm.sentenceCount}
                </div>
                <div className="text-[10px] text-gray-400">句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {exportProofreadConfirm.charCount.toLocaleString()}
                </div>
                <div className="text-[10px] text-gray-400">字符数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">每句一行</div>
                <div className="text-[10px] text-gray-400">TXT · UTF-8</div>
              </div>
            </div>
            <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-40 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line mb-3">
              {exportProofreadConfirm.preview.join('\n')}
              {exportProofreadConfirm.sentenceCount > exportProofreadConfirm.preview.length && (
                <span className="text-gray-400">
                  {'\n'}(…共 {exportProofreadConfirm.sentenceCount} 句，导出后可全文查看)
                </span>
              )}
            </div>
            <div className="mb-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                  推荐 AI 提示词（连同校对稿一起发给 AI）
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyProofreadPrompt()}
                  className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Copy className="w-3.5 h-3.5" />复制提示词
                </button>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-40 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line">
                {buildProofreadPrompt(exportProofreadConfirm.book.title)}
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setExportProofreadConfirm(null)}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmExportProofread()}
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                确认导出
              </button>
            </div>
          </div>
        </div>
      )}

      {albumEditor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setAlbumEditor(null)}
        >
          <form
            onSubmit={handleSubmitAlbum}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                {albumEditor.mode === 'create' ? '新建专辑' : '编辑专辑标题'}
              </h3>
              <button
                type="button"
                onClick={() => setAlbumEditor(null)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <label
              className="block text-sm text-gray-600 dark:text-gray-300 mb-2"
              htmlFor="album-title-input"
            >
              专辑标题（1-{ALBUM_TITLE_MAX_LENGTH} 个字符）
            </label>
            <input
              id="album-title-input"
              autoFocus
              value={albumTitleDraft}
              maxLength={ALBUM_TITLE_MAX_LENGTH}
              onChange={(event) => setAlbumTitleDraft(event.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary/30"
              placeholder="例如：通勤听书"
            />
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setAlbumEditor(null)}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {isAddContentOpen && activeAlbum && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setIsAddContentOpen(false)}
        >
          <div
            className="w-full max-w-lg max-h-[80vh] flex flex-col rounded-xl bg-white dark:bg-dark-raised shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-gray-700">
              <div>
                <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                  添加内容到“{activeAlbum.title}”
                </h3>
                <p className="text-xs text-gray-400 mt-1">当前支持添加书籍；勾选后会立即保存。</p>
              </div>
              <button
                onClick={() => setIsAddContentOpen(false)}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {books.length === 0 ? (
                <p className="p-6 text-center text-sm text-gray-400">请先导入书籍。</p>
              ) : (
                books.map((book) => {
                  const checked = activeAlbum.items.some(
                    (item) => item.resourceType === 'book' && item.resourceId === book.id
                  )
                  return (
                    <label
                      key={book.id}
                      className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleAlbumBook(book.id)}
                        className="w-4 h-4 accent-primary"
                      />
                      <span
                        className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200"
                        title={book.title}
                      >
                        {book.title}
                      </span>
                      <span className="text-xs text-gray-400 truncate max-w-28">{book.author}</span>
                    </label>
                  )
                })
              )}
            </div>
            <div className="flex justify-end px-5 py-3 border-t border-gray-100 dark:border-gray-700">
              <button
                onClick={() => setIsAddContentOpen(false)}
                className="px-4 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 导入/解析进度统一走 App 级 LoadingOverlay（isLoading），不再本地重复遮罩 */}
    </div>
  )
}
