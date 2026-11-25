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
  Sparkles,
  Star,
  X,
  Download,
  Plus,
  Folder,
  FolderPlus,
  Pencil,
  ChevronRight,
  ListChecks,
  CloudUpload,
  MessagesSquare
} from 'lucide-react'
import { ScaleSlider } from './ui/ScaleSlider'
import { useBookStore } from '../stores/bookStore'
import { useAlbumStore } from '../stores/albumStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useBookmarkStore } from '../stores/bookmarkStore'
import {
  FAVORITES_ALBUM_ID,
  isFavoritesAlbum,
  sortAlbumsForDisplay
} from '../utils/albumUtils'
import { resolveShelfEmptyKind } from '../utils/shelfCopy'
import type { BookData } from '../global'
import { type ContextMenuGroup } from './ui/ContextMenu'
import { EmptyState } from './ui/EmptyState'
import { AppSelect } from './ui/AppSelect'
import { SegmentedControl } from './ui/SegmentedControl'

interface BookShelfProps {
  /** 导入单文件；成功返回书籍，失败返回 null */
  onImportFile: (
    filePath: string,
    options?: { quiet?: boolean; holdLoading?: boolean }
  ) => Promise<BookData | null>
  onOpenBook: (book: BookData) => void
  /** 直接打开章节选择页（跳过缓存，进入预选页章节页） */
  onSelectChapters?: (book: BookData) => void
  /** 未配置 Wiki 时，从右键入口跳到设置 Wiki 页 */
  onOpenWikiSettings?: () => void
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
import BookShelfDialogs from './bookshelf/BookShelfDialogs'
import { useShelfCovers } from './bookshelf/useShelfCovers'
import { useShelfImport } from './bookshelf/useShelfImport'
import { useShelfAlbumOps } from './bookshelf/useShelfAlbumOps'
import { useShelfBookOps } from './bookshelf/useShelfBookOps'
import { useShelfBatchOps } from './bookshelf/useShelfBatchOps'
import { useShelfProofread } from './bookshelf/useShelfProofread'
import WikiExportDialog from './bookshelf/WikiExportDialog'

export default function BookShelf({
  onImportFile,
  onOpenBook,
  onSelectChapters,
  onOpenWikiSettings,
  showToast
}: BookShelfProps) {
  const books = useBookStore((s) => s.books)
  const [wikiExportBook, setWikiExportBook] = useState<BookData | null>(null)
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
  const [searchKeyword, setSearchKeyword] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Ctrl+F：书架页聚焦搜索框（本视图独占挂载，window 监听随卸载自动移除）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f') return
      const target = e.target as HTMLElement
      // 弹窗等其它输入框正在编辑时不抢焦点；已在搜索框则重选中
      if (
        target &&
        target !== searchInputRef.current &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const [sortBy, setSortBy] = useState<SortBy | 'custom'>('recent')
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  /** 工具条「导入 / 建专辑」下拉菜单 */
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
  const [isAddContentOpen, setIsAddContentOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshSpin, setRefreshSpin] = useState(false)

  /** 当前书架存在的书 id 集合：专辑数量只统计真实存在的书，过滤历史残留引用 */
  const bookIdSet = useMemo(() => new Set(books.map((b) => b.id)), [books])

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

  useEffect(() => {
    loadAlbums()
  }, [loadAlbums])

  useEffect(() => {
    loadBookmarks()
  }, [loadBookmarks])

  /** 手动刷新：重新拉取书/专辑/书签；短暂旋转动画避免无反馈 */
  const handleRefresh = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    setRefreshSpin(true)
    try {
      await Promise.all([loadBooks(), loadAlbums(), loadBookmarks()])
      showToast('success', '已刷新书架')
    } catch (error) {
      showToast('error', `刷新失败: ${String(error)}`)
    } finally {
      setRefreshing(false)
      setTimeout(() => setRefreshSpin(false), 600)
    }
  }, [loadBooks, loadAlbums, loadBookmarks, refreshing, showToast])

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

  // ---- 操作 hooks（封面/导入/专辑/单书/批量/校对稿；状态与 handler 各归其位）----
  const {
    resolveCoverSrc,
    ensureCover,
    handleCoverClick,
    handleUploadCover,
    handleRegenerateCover,
    handleAiCover,
    aiCoverRunning
  } = useShelfCovers({ books, coverClickSafe, showToast })

  const {
    isDragOver,
    isFileDrag,
    handleSelectFile,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop
  } = useShelfImport({ onImportFile, activeAlbumId, addItem, showToast })

  const {
    albumEditor,
    setAlbumEditor,
    albumTitleDraft,
    setAlbumTitleDraft,
    albumDeleteTarget,
    setAlbumDeleteTarget,
    handleCreateAlbum,
    handleRenameAlbum,
    handleSubmitAlbum,
    handleDeleteAlbum,
    handleToggleAlbumBook,
    handleRemoveFromAlbum,
    openAlbum
  } = useShelfAlbumOps({
    activeAlbum,
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addItem,
    removeItem,
    setActiveAlbumId,
    exitSelection,
    setSortBy,
    showToast
  })

  const {
    bookTitleEditor,
    setBookTitleEditor,
    bookTitleDraft,
    setBookTitleDraft,
    deleteTarget,
    setDeleteTarget,
    deleteRemoteChecked,
    setDeleteRemoteChecked,
    requestDelete,
    handleEditBookTitle,
    handleSubmitBookTitle,
    handleDeleteBook,
    handleDeleteConfirm,
    handleExportBook,
    handleExportBookmarks,
    handleReprocessBook,
    handleShowInFolder,
    handleExportAudio,
    handleAskInChat,
    handleGenerateChapterTitles
  } = useShelfBookOps({ removeBook, renameBook, loadBooks, exitSelection, showToast })

  const {
    reprocessProgress,
    kbSyncProgress,
    wikiExportProgress,
    handleBatchDelete,
    handleBatchReprocess,
    handleBatchKbSync,
    handleBatchWikiExport,
    handleBatchExportBooks,
    handleBatchExportBookmarks,
    handleBatchAddToAlbum,
    handleCreateAlbumWithSelected,
    handleBatchRemoveFromAlbum,
    handleBatchExportAudio
  } = useShelfBatchOps({
    books,
    albums,
    activeAlbum,
    selectedIds,
    exitSelection,
    loadBooks,
    addItem,
    removeItem,
    createAlbum,
    requestDelete,
    showToast
  })

  const {
    proofreadPreview,
    setProofreadPreview,
    exportProofreadConfirm,
    setExportProofreadConfirm,
    handleExportProofread,
    handleConfirmExportProofread,
    handleCopyProofreadPrompt,
    handleImportProofread,
    handleConfirmImportProofread
  } = useShelfProofread({ loadBooks, showToast })

  /** 批量导出到 Wiki：未启用/未配置项目目录时先引导到设置 */
  const handleBatchExportWiki = useCallback(() => {
    const wiki = useSettingsStore.getState().settings.wiki
    if (!wiki?.enabled || !wiki.projectRoot) {
      showToast('warning', '请先在设置中启用 Wiki 并配置项目目录')
      onOpenWikiSettings?.()
      return
    }
    void handleBatchWikiExport()
  }, [handleBatchWikiExport, onOpenWikiSettings, showToast])

  const toggleFavorite = useCallback(
    (id: string, e?: React.MouseEvent) => {
      e?.stopPropagation()
      // 走专辑队列，避免与批量加入/移出互相覆盖
      void toggleFavoriteInStore(id)
    },
    [toggleFavoriteInStore]
  )

  // 以下卡片回调必须 useCallback 稳定引用：否则书架每次重渲染（播放进度 1.2s 一跳）
  // 都会让所有可见卡片 props 全变，卡片 memo 完全失效。
  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLElement>, book: BookData) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({
      book,
      x: e.clientX,
      y: e.clientY,
      triggerElement: e.currentTarget
    })
  }, [])

  const handleMenuButtonClick = useCallback((e: React.MouseEvent<HTMLButtonElement>, book: BookData) => {
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    setContextMenu({
      book,
      x: rect.right,
      y: rect.bottom + 4,
      triggerElement: e.currentTarget
    })
  }, [])

  const handleBookCardKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>, book: BookData) => {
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
    // F2：卡片自身聚焦时打开重命名（与右键菜单「重命名」同路径）
    if (e.key === 'F2' && e.target === e.currentTarget) {
      e.preventDefault()
      handleEditBookTitle(book)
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
  }, [handleBatchDelete, handleEditBookTitle, multiSelectMode, onOpenBook])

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
            },
            {
              id: 'export-book',
              label: '导出书籍',
              icon: <Download className="h-4 w-4" />,
              onSelect: () => undefined,
              submenu: [
                {
                  id: 'export-book-auto',
                  label: '跟随原格式（推荐）',
                  onSelect: () => void handleExportBook(contextMenu.book, 'auto')
                },
                {
                  id: 'export-book-markdown',
                  label: 'Markdown (.md)',
                  onSelect: () => void handleExportBook(contextMenu.book, 'markdown')
                },
                {
                  id: 'export-book-txt',
                  label: 'TXT (.txt)',
                  onSelect: () => void handleExportBook(contextMenu.book, 'txt')
                }
              ]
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
              id: 'rename',
              label: '重命名',
              icon: <Pencil className="h-4 w-4" />,
              shortcut: 'F2',
              onSelect: () => handleEditBookTitle(contextMenu.book)
            },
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
                  id: 'wiki-export',
                  label: '导出到 Wiki…',
                  icon: <CloudUpload className="h-4 w-4" />,
                  onSelect: () => {
                    const book = contextMenu.book
                    const wiki = useSettingsStore.getState().settings.wiki
                    if (!wiki?.enabled || !wiki.projectRoot) {
                      onOpenWikiSettings?.()
                      return
                    }
                    setWikiExportBook(book)
                  }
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
                  id: 'ai-chapter-titles',
                  label: 'AI 生成章节名',
                  icon: <Sparkles className="h-4 w-4" />,
                  onSelect: () => handleGenerateChapterTitles(contextMenu.book)
                },
                {
                  id: 'cover-ai',
                  label: aiCoverRunning[contextMenu.book?.id || '']
                    ? 'AI 生成封面中…'
                    : 'AI 生成封面',
                  icon: <Sparkles className="h-4 w-4" />,
                  disabled: Boolean(aiCoverRunning[contextMenu.book?.id || '']),
                  onSelect: () => handleAiCover(contextMenu.book)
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
          <div className="flex flex-col items-center gap-4 px-10 py-12 rounded-3xl border-2 border-dashed border-primary/60 bg-surface/80 shadow-card">
            <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center">
              <Upload className="w-8 h-8 text-primary" />
            </div>
            <p className="text-lg font-semibold text-primary">释放以导入书籍</p>
            <p className="text-sm text-fg-muted">
              EPUB · TXT · PDF · DOCX · MD · HTML · MOBI
            </p>
          </div>
        </div>
      )}

      {/* Album tabs：全部 + 收藏(常驻最前) + 其它专辑；仅顶栏展示 */}
      <div className="flex items-center gap-1.5 border-b border-line/60 px-4 pb-3 pt-3.5 overflow-x-auto flex-shrink-0">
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
          const count = album.items.filter(
            (i) => i.resourceType === 'book' && bookIdSet.has(i.resourceId)
          ).length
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
                  className="p-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/10 dark:hover:bg-surface/10 text-fg-subtle hover:text-red-500 flex-shrink-0"
                  title="删除专辑"
                  aria-label={`删除专辑 ${album.title}`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )
        })}
        <button
          type="button"
          onClick={handleCreateAlbum}
          className="icon-btn-sm"
          title="新建专辑"
          aria-label="新建专辑"
        >
          <FolderPlus className="w-4 h-4" />
        </button>
      </div>

      {activeAlbum && (
        <div className="flex items-center gap-2 px-4 pt-2 text-xs text-fg-muted flex-shrink-0">
          <button type="button" onClick={() => openAlbum(null)} className="hover:text-primary">
            全部书籍
          </button>
          <ChevronRight className="w-3 h-3" />
          <span className="inline-flex items-center gap-1.5 max-w-xs">
            <span className="truncate font-medium text-fg-muted" title={activeAlbum.title}>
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
          {!isFavoritesAlbum(activeAlbum) && (
            <button
              type="button"
              onClick={() => setIsAddContentOpen(true)}
              className="ml-1 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg dark:hover:bg-surface/10"
              title="把已有书籍加入这个专辑"
            >
              <Plus className="h-3 w-3" />
              添加内容
            </button>
          )}
        </div>
      )}

      {/* Top toolbar */}
      <div className="panel-chrome flex items-center gap-3 bg-surface/40 px-4 py-2.5 border-b border-line/60 flex-shrink-0">
        <div className="flex-1 relative max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-subtle pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="搜索书名或作者（Ctrl+F）"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            onKeyDown={(e) => {
              // Esc 快速清空；全局 Esc 处理器对输入框让路，无冲突
              if (e.key === 'Escape' && searchKeyword) {
                e.stopPropagation()
                setSearchKeyword('')
              }
            }}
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

        {/* 书架缩放滑块 — 仅网格视图下显示；与 AI 阅读页共用 ui/ScaleSlider */}
        {viewMode === 'grid' && (
          <ScaleSlider
            value={shelfScale}
            min={SHELF_SCALE_MIN}
            max={SHELF_SCALE_MAX}
            step={1}
            onChange={setShelfScale}
            label="书架缩放"
            valueLabel={`${shelfScale}/${SHELF_SCALE_MAX}`}
          />
        )}

        {/* 手动刷新数据 */}
        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="icon-btn-sm disabled:opacity-50"
          title="刷新书架"
          aria-label="刷新书架"
        >
          <RefreshCw
            className={`w-4 h-4 ${refreshSpin ? 'animate-spin text-primary' : ''}`}
          />
        </button>

        {/* 导入与建专辑分成两个明确入口：文字按钮管导入，文件夹加号管建专辑 */}
        <button
          type="button"
          onClick={() => void handleSelectFile()}
          className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg dark:hover:bg-surface/10 dark:hover:text-fg-subtle"
          title="导入书籍（支持 EPUB/TXT/PDF/DOCX/MD/HTML/MOBI）"
        >
          <Upload className="h-3.5 w-3.5" />
          导入书籍
        </button>
        <button
          type="button"
          onClick={handleCreateAlbum}
          className="icon-btn-sm"
          title="新建专辑"
          aria-label="新建专辑"
        >
          <FolderPlus className="h-4 w-4" />
        </button>

        <span className="ml-auto border-l border-line pl-3 text-xs text-fg-subtle whitespace-nowrap">
          共 {displayBooks.length} 本
        </span>
      </div>

      <BatchActionBar
        selectedCount={selectedCount}
        allSelected={allSelected}
        multiSelectMode={multiSelectMode}
        reprocessProgress={reprocessProgress}
        kbSyncProgress={kbSyncProgress}
        wikiExportProgress={wikiExportProgress}
        albums={albums}
        books={books}
        activeAlbumId={activeAlbumId}
        onSelectAll={selectAll}
        onClearSelection={clearSelection}
        onExitSelection={exitSelection}
        onBatchReprocess={handleBatchReprocess}
        onBatchKbSync={handleBatchKbSync}
        onBatchExportWiki={handleBatchExportWiki}
        onBatchAskInChat={() => {
          const ids = [...selectedIds]
          exitSelection()
          handleAskInChat(ids)
        }}
        onBatchExportBookmarks={handleBatchExportBookmarks}
        onBatchExportBooks={handleBatchExportBooks}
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
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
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
            <div className="flex h-full items-center justify-center overflow-y-auto">
              <div
                className={`w-full max-w-xl rounded-2xl border px-8 py-10 text-center shadow-card transition-all duration-200 ${
                  isDragOver ? 'border-primary bg-primary/5' : 'border-line bg-surface'
                }`}
              >
                {shelfEmptyKind === 'library' && (
                  <>
                    <div className="relative mx-auto mb-7 flex h-20 w-40 items-end justify-center gap-1.5">
                      <div className="pointer-events-none absolute inset-x-2 bottom-0 h-14 rounded-full bg-primary/10 blur-xl" />
                      <div className="relative flex h-14 w-9 -rotate-6 items-center justify-center rounded-md border border-primary/20 bg-primary/10 shadow-soft">
                        <BookOpen className="h-4 w-4 text-primary/70" />
                      </div>
                      <div className="relative flex h-20 w-11 items-center justify-center rounded-md border border-primary/30 bg-primary/20 shadow-card">
                        <Sparkles className="h-5 w-5 text-primary" />
                      </div>
                      <div className="relative flex h-14 w-9 rotate-6 items-center justify-center rounded-md border border-primary/20 bg-primary/10 shadow-soft">
                        <FileText className="h-4 w-4 text-primary/70" />
                      </div>
                    </div>
                    <p className="text-[11px] font-medium tracking-[0.2em] text-primary">
                      {isDragOver ? '释放即可导入' : '从这里开始'}
                    </p>
                    <h2 className="mt-2 text-xl font-semibold text-fg">把第一本书放上书架</h2>
                    <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-fg-muted">
                      导入后就能 AI 阅读、听书，也可以让「全库问答」帮你在整座书架里找答案。
                    </p>
                    <div className="mt-6 flex items-center justify-center gap-3">
                      <button onClick={handleSelectFile} className="btn-primary px-5 py-2.5">
                        <Upload className="h-4 w-4" />
                        <span>导入书籍</span>
                      </button>
                      <span className="text-xs text-fg-subtle">或把文件拖到这里</span>
                    </div>
                    <div className="mt-7 flex flex-wrap items-center justify-center gap-1.5 border-t border-line/70 pt-5">
                      {['EPUB', 'TXT', 'PDF', 'DOCX', 'MD', 'HTML', 'MOBI'].map((format) => (
                        <span
                          key={format}
                          className="rounded-md border border-line bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-fg-muted"
                        >
                          {format}
                        </span>
                      ))}
                    </div>
                  </>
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

      <BookShelfDialogs
        contextMenu={contextMenu}
        bookMenuGroups={bookMenuGroups}
        onCloseMenu={() => setContextMenu(null)}
        deleteTarget={deleteTarget}
        deleteRemoteChecked={deleteRemoteChecked}
        onDeleteRemoteChecked={setDeleteRemoteChecked}
        onDeleteConfirm={handleDeleteConfirm}
        onDeleteCancel={() => {
          setDeleteTarget(null)
          setDeleteRemoteChecked(false)
        }}
        albumDeleteTarget={albumDeleteTarget}
        onDeleteAlbum={handleDeleteAlbum}
        onAlbumDeleteCancel={() => setAlbumDeleteTarget(null)}
        bookTitleEditor={bookTitleEditor}
        bookTitleDraft={bookTitleDraft}
        onBookTitleDraft={setBookTitleDraft}
        onSubmitBookTitle={handleSubmitBookTitle}
        onCloseBookTitle={() => setBookTitleEditor(null)}
        proofreadPreview={proofreadPreview}
        onCloseProofreadPreview={() => setProofreadPreview(null)}
        onConfirmImportProofread={handleConfirmImportProofread}
        exportProofreadConfirm={exportProofreadConfirm}
        onCloseExportProofread={() => setExportProofreadConfirm(null)}
        onConfirmExportProofread={handleConfirmExportProofread}
        onCopyProofreadPrompt={handleCopyProofreadPrompt}
        albumEditor={albumEditor}
        albumTitleDraft={albumTitleDraft}
        onAlbumTitleDraft={setAlbumTitleDraft}
        onSubmitAlbum={handleSubmitAlbum}
        onCloseAlbumEditor={() => setAlbumEditor(null)}
        addContentOpen={isAddContentOpen}
        addContentAlbum={activeAlbum}
        books={books}
        onToggleAlbumBook={handleToggleAlbumBook}
        onCloseAddContent={() => setIsAddContentOpen(false)}
      />

      <WikiExportDialog
        book={wikiExportBook}
        onClose={() => setWikiExportBook(null)}
        showToast={showToast}
      />

      {/* 导入/解析进度统一走 App 级 LoadingOverlay（isLoading），不再本地重复遮罩 */}
    </div>
  )
}
