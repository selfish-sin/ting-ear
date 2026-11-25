import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  Download,
  FolderPlus,
  FolderInput,
  MessagesSquare,
  MoreHorizontal,
  RefreshCw,
  Star,
  Trash2,
  CloudUpload,
  FileUp,
  Upload,
  X
} from 'lucide-react'
import type { BookData, BookExportFormatChoice, CustomAlbum } from '../../global'
import { isFavoritesAlbum, sortAlbumsForDisplay } from '../../utils/albumUtils'
import AnchoredDropdown, { type DropdownAnchor } from '../ui/AnchoredDropdown'

interface Progress {
  done: number
  total: number
}

interface WikiProgress extends Progress {
  phase: 'scan' | 'export'
}

interface Props {
  selectedCount: number
  allSelected: boolean
  multiSelectMode: boolean
  reprocessProgress: Progress | null
  kbSyncProgress: Progress | null
  wikiExportProgress: WikiProgress | null
  albums: CustomAlbum[]
  books: BookData[]
  activeAlbumId: string | null
  onSelectAll: () => void
  /** 清空勾选但保持多选模式 */
  onClearSelection: () => void
  /** 退出多选模式 */
  onExitSelection: () => void
  onBatchReprocess: () => void
  onBatchKbSync: () => void
  /** 批量导出整本到 LLM Wiki */
  onBatchExportWiki: () => void
  /** 到全库对话中询问选中的书（设为指定书并跳转对话页） */
  onBatchAskInChat: () => void
  /** 批量导出整本正文：auto=跟随原格式 / markdown / txt */
  onBatchExportBooks: (format: BookExportFormatChoice) => void
  onBatchExportBookmarks: () => void
  onBatchExportAudio: () => void
  onBatchDelete: () => void
  /** 把选中书加入已有专辑 */
  onAddToAlbum: (albumId: string) => void
  /** 新建专辑并把选中书放进去 */
  onCreateAlbumWithSelected: (title: string) => void
  /** 当前在专辑内时，批量移出 */
  onRemoveFromCurrentAlbum?: () => void
}

export default function BatchActionBar({
  selectedCount,
  allSelected,
  multiSelectMode,
  reprocessProgress,
  kbSyncProgress,
  wikiExportProgress,
  albums,
  books,
  activeAlbumId,
  onSelectAll,
  onClearSelection,
  onExitSelection,
  onBatchReprocess,
  onBatchKbSync,
  onBatchExportWiki,
  onBatchAskInChat,
  onBatchExportBooks,
  onBatchExportBookmarks,
  onBatchExportAudio,
  onBatchDelete,
  onAddToAlbum,
  onCreateAlbumWithSelected,
  onRemoveFromCurrentAlbum
}: Props) {
  const [albumMenuOpen, setAlbumMenuOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [moreMenuAnchor, setMoreMenuAnchor] = useState<DropdownAnchor | null>(null)
  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!multiSelectMode) {
      setAlbumMenuOpen(false)
      setMoreMenuOpen(false)
      setMoreMenuAnchor(null)
      setCreating(false)
      setNewTitle('')
    }
  }, [multiSelectMode])

  useEffect(() => {
    if (!albumMenuOpen) return
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setAlbumMenuOpen(false)
        setCreating(false)
        setNewTitle('')
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [albumMenuOpen])

  useEffect(() => {
    if (creating) inputRef.current?.focus()
  }, [creating])

  // 数量只统计真实存在书架里的书，避免残留引用造成「空专辑却显示数字」
  const bookIdSet = useMemo(() => new Set(books.map((b) => b.id)), [books])

  if (!multiSelectMode) return null

  const otherAlbums = sortAlbumsForDisplay(albums.filter((a) => a.id !== activeAlbumId))

  const submitCreate = () => {
    const title = newTitle.trim()
    if (!title) return
    onCreateAlbumWithSelected(title)
    setCreating(false)
    setNewTitle('')
    setAlbumMenuOpen(false)
  }

  const toggleMoreMenu = () => {
    const el = moreButtonRef.current
    if (!el) return
    if (!moreMenuOpen) {
      const rect = el.getBoundingClientRect()
      setMoreMenuAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    }
    setMoreMenuOpen((v) => !v)
  }

  const moreBusy = kbSyncProgress !== null || wikiExportProgress !== null || reprocessProgress !== null
  const moreLabel =
    kbSyncProgress !== null
      ? `同步中 ${kbSyncProgress.done}/${kbSyncProgress.total}`
      : wikiExportProgress !== null
        ? `${wikiExportProgress.phase === 'scan' ? '预检' : '导出'} Wiki ${wikiExportProgress.done}/${wikiExportProgress.total}`
        : reprocessProgress !== null
          ? `清理中 ${reprocessProgress.done}/${reprocessProgress.total}`
          : '更多'
  const moreIcon =
    kbSyncProgress !== null ? (
      <CloudUpload className={`w-3 h-3 ${moreBusy ? 'animate-spin' : ''}`} />
    ) : wikiExportProgress !== null ? (
      <FileUp className="w-3 h-3 animate-spin" />
    ) : reprocessProgress !== null ? (
      <RefreshCw className="w-3 h-3 animate-spin" />
    ) : (
      <MoreHorizontal className="w-3 h-3" />
    )

  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-primary/5 dark:bg-primary/10 border-b border-primary/20 flex-shrink-0 text-sm">
      <button
        type="button"
        onClick={onExitSelection}
        className="px-2 py-1 text-xs font-medium text-fg hover:text-primary rounded hover:bg-primary/10 transition-colors flex items-center gap-1"
        title="退出多选"
      >
        <X className="w-3.5 h-3.5" /> 退出
      </button>
      <span className="font-medium text-primary">
        已选 <span className="text-base">{selectedCount}</span> 本
      </span>
      <div className="flex-1" />
      <button
        type="button"
        onClick={allSelected ? onClearSelection : onSelectAll}
        className="px-2 py-1 text-xs text-fg-muted hover:text-primary rounded hover:bg-primary/10 transition-colors"
      >
        {allSelected ? '取消全选' : '全选'}
      </button>

      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => {
            setAlbumMenuOpen((v) => !v)
            setCreating(false)
            setNewTitle('')
          }}
          disabled={selectedCount === 0}
          className="px-2 py-1 text-xs text-fg-muted hover:text-primary rounded hover:bg-primary/10 transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
          title="把选中书籍加入专辑"
        >
          <FolderInput className="w-3 h-3" /> 加入专辑
        </button>
        {albumMenuOpen && (
          <div className="absolute right-0 top-full mt-1 z-40 w-56 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface shadow-xl py-1">
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-primary hover:bg-primary/5"
            >
              <FolderPlus className="w-3.5 h-3.5" /> 新建专辑并放入…
            </button>
            {creating && (
              <div className="px-3 py-2 border-b border-line space-y-2">
                <input
                  ref={inputRef}
                  value={newTitle}
                  maxLength={40}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      submitCreate()
                    }
                    if (e.key === 'Escape') {
                      setCreating(false)
                      setNewTitle('')
                    }
                  }}
                  placeholder="专辑名称"
                  className="w-full px-2 py-1.5 text-xs rounded border border-line bg-surface-muted text-fg focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreating(false)
                      setNewTitle('')
                    }}
                    className="px-2 py-0.5 text-[11px] text-fg-muted hover:bg-surface-muted dark:hover:bg-surface-raised rounded"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={submitCreate}
                    disabled={!newTitle.trim()}
                    className="px-2 py-0.5 text-[11px] bg-primary text-white rounded disabled:opacity-50"
                  >
                    创建
                  </button>
                </div>
              </div>
            )}
            {otherAlbums.length === 0 && !creating && (
              <p className="px-3 py-2 text-[11px] text-fg-subtle">暂无其他专辑，可新建</p>
            )}
            {otherAlbums.map((album) => (
              <button
                key={album.id}
                type="button"
                onClick={() => {
                  onAddToAlbum(album.id)
                  setAlbumMenuOpen(false)
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-fg hover:bg-surface-muted dark:hover:bg-surface-raised/60 truncate"
                title={album.title}
              >
                {isFavoritesAlbum(album) ? (
                  <Star className="w-3 h-3 text-amber-400 fill-amber-400 flex-shrink-0" />
                ) : null}
                <span className="truncate">{album.title}</span>
                <span className="ml-auto text-[10px] text-fg-subtle flex-shrink-0">
                  {album.items.filter((i) => i.resourceType === 'book' && bookIdSet.has(i.resourceId)).length}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {onRemoveFromCurrentAlbum && (
        <button
          type="button"
          onClick={onRemoveFromCurrentAlbum}
          disabled={selectedCount === 0}
          className="px-2 py-1 text-xs text-fg-muted hover:text-primary rounded hover:bg-primary/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          移出专辑
        </button>
      )}

      <button
        type="button"
        onClick={onBatchAskInChat}
        disabled={selectedCount === 0}
        className="px-2 py-1 text-xs text-fg-muted hover:text-primary rounded hover:bg-primary/10 transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
        title="到全库对话中询问这几本书"
      >
        <MessagesSquare className="w-3 h-3" /> 到对话中询问
      </button>

      <div className="w-px h-4 bg-line-strong" />

      <div className="relative">
        <button
          ref={moreButtonRef}
          type="button"
          onClick={toggleMoreMenu}
          disabled={selectedCount === 0}
          className="px-2 py-1 text-xs text-fg-muted hover:text-primary rounded hover:bg-primary/10 transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
          title="更多批量操作"
        >
          {moreIcon}
          {moreLabel}
          <ChevronDown className="w-3 h-3 opacity-50" />
        </button>
        <AnchoredDropdown
          open={moreMenuOpen}
          anchor={moreMenuAnchor}
          onClose={() => setMoreMenuOpen(false)}
          align="right"
        >
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchKbSync()
            }}
            disabled={kbSyncProgress !== null || selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
            title="把选中的书同步到远程知识库（nmem）"
          >
            <CloudUpload className={`w-3.5 h-3.5 ${kbSyncProgress ? 'animate-spin' : ''}`} />
            {kbSyncProgress
              ? `同步中 ${kbSyncProgress.done}/${kbSyncProgress.total}`
              : '同步知识库'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchReprocess()
            }}
            disabled={reprocessProgress !== null || selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reprocessProgress ? 'animate-spin' : ''}`} />
            {reprocessProgress
              ? `清理中 ${reprocessProgress.done}/${reprocessProgress.total}`
              : '批量清理'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportWiki()
            }}
            disabled={wikiExportProgress !== null || selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
            title="把选中的书整本导出到 LLM Wiki"
          >
            <FileUp className={`w-3.5 h-3.5 ${wikiExportProgress ? 'animate-spin' : ''}`} />
            {wikiExportProgress
              ? `${wikiExportProgress.phase === 'scan' ? '预检' : '导出'} Wiki ${wikiExportProgress.done}/${wikiExportProgress.total}`
              : '导出到 Wiki'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportBooks('auto')
            }}
            disabled={selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
            title="按每本书的原格式导出正文（PDF/DOCX/MOBI 回退 Markdown）"
          >
            <Download className="w-3.5 h-3.5" /> 导出正文（原格式）
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportBooks('markdown')
            }}
            disabled={selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" /> 导出正文 Markdown
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportBooks('txt')
            }}
            disabled={selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" /> 导出正文 TXT
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportBookmarks()
            }}
            disabled={selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Upload className="w-3.5 h-3.5" /> 导出书签
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false)
              onBatchExportAudio()
            }}
            disabled={selectedCount === 0}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted dark:hover:bg-surface/5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" /> 导出音频
          </button>
        </AnchoredDropdown>
      </div>

      <button
        type="button"
        onClick={onBatchDelete}
        disabled={selectedCount === 0}
        className="px-2 py-1 text-xs text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <Trash2 className="w-3 h-3" /> 删除
      </button>
    </div>
  )
}
