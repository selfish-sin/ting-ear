import { memo } from 'react'
import { CheckSquare, MoreHorizontal, Square, Star } from 'lucide-react'
import type { BookData } from '../../global'
import { formatBookProgress } from '../../utils/shelfCopy'
import {
  FORMAT_BADGE_COLORS,
  SCALE_TO_META,
  SCALE_TO_PAD,
  SCALE_TO_TITLE
} from './shelfScale'

interface Props {
  book: BookData
  shelfScale: number
  coverUrl?: string
  selected: boolean
  favorited: boolean
  multiSelectMode: boolean
  onToggleSelect: (id: string, e?: React.MouseEvent) => void
  /** 整卡点击（桌面多选修饰键 / 多选切换），非多选不吞子区域打开 */
  onCardClick: (id: string, e: React.MouseEvent) => void
  onToggleFavorite: (id: string, e?: React.MouseEvent) => void
  onOpen: (book: BookData) => void
  onUploadCover: (book: BookData) => void
  onContextMenu: (e: React.MouseEvent<HTMLElement>, book: BookData) => void
  onMenuButtonClick: (e: React.MouseEvent<HTMLButtonElement>, book: BookData) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>, book: BookData) => void
  onCoverError?: (book: BookData) => void
  onSelectPointerDown: (id: string, e: React.PointerEvent) => void
  onSelectPointerEnter: (id: string) => void
  onSelectPointerUp: (id: string, e: React.PointerEvent) => void
}

function BookGridCardImpl({
  book,
  shelfScale,
  coverUrl,
  selected,
  favorited,
  multiSelectMode,
  onToggleSelect,
  onCardClick,
  onToggleFavorite,
  onOpen,
  onContextMenu,
  onMenuButtonClick,
  onKeyDown,
  onCoverError,
  onSelectPointerDown,
  onSelectPointerEnter,
  onSelectPointerUp
}: Props) {
  const chapterTitle = book.chapters?.[book.currentChapterIndex]?.title
  return (
    <div
      data-book-id={book.id}
      onPointerDown={(e) => onSelectPointerDown(book.id, e)}
      onPointerEnter={() => onSelectPointerEnter(book.id)}
      onPointerUp={(e) => onSelectPointerUp(book.id, e)}
      onPointerCancel={(e) => onSelectPointerUp(book.id, e)}
      onClick={(e) => onCardClick(book.id, e)}
      onContextMenu={(e) => onContextMenu(e, book)}
      onKeyDown={(e) => onKeyDown(e, book)}
      tabIndex={0}
      className={`group relative cursor-pointer book-card select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
        multiSelectMode ? 'touch-none' : ''
      } ${SCALE_TO_PAD[shelfScale]} ${selected ? 'ring-2 ring-primary/30' : ''}`}
      style={{ WebkitUserSelect: 'none', userSelect: 'none' }}
    >
      {/* 勾选框：始终可点（data-no-drag-select 避免触发长按刷选） */}
      <button
        type="button"
        data-no-drag-select
        onClick={(e) => onToggleSelect(book.id, e)}
        onPointerDown={(e) => e.stopPropagation()}
        className={`absolute top-2 left-2 z-10 w-6 h-6 rounded flex items-center justify-center transition-all ${
          selected
            ? 'bg-primary text-white shadow-sm'
            : multiSelectMode
              ? 'bg-white/90 dark:bg-dark-raised/90 text-gray-400 hover:text-primary'
              : 'bg-white/80 dark:bg-dark-raised/80 text-gray-300 hover:text-primary opacity-0 group-hover:opacity-100'
        }`}
        title={selected ? '取消选择' : '选择'}
      >
        {selected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
      </button>

      <button
        type="button"
        data-no-drag-select
        onClick={(e) => onMenuButtonClick(e, book)}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute left-10 top-2 z-10 flex h-6 w-6 items-center justify-center rounded bg-white/85 text-gray-500 opacity-0 shadow-sm transition group-hover:opacity-100 hover:opacity-100 focus-visible:opacity-100 dark:bg-dark-raised/85 dark:text-gray-300"
        aria-label="更多书籍操作"
        title="更多操作"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      <div
        className="w-full aspect-[3/4] rounded-xl bg-gradient-to-br from-slate-100 to-slate-50 dark:from-slate-800 dark:to-slate-900 flex items-center justify-center mb-2.5 overflow-hidden cursor-pointer shadow-sm ring-1 ring-black/[0.06] dark:ring-white/[0.08]"
        onClick={(e) => {
          // 修饰键点击不吞：冒泡到整卡 onClick 走桌面多选/范围选
          if (e.ctrlKey || e.metaKey || e.shiftKey) return
          if (multiSelectMode) return
          e.stopPropagation()
          onOpen(book)
        }}
      >
        {coverUrl ? (
          <img
            src={coverUrl}
            alt=""
            draggable={false}
            className="w-full h-full object-cover pointer-events-none"
            onError={() => onCoverError?.(book)}
          />
        ) : (
          <span className="text-4xl font-bold text-primary/40 dark:text-primary/30">
            {book.title.charAt(0)}
          </span>
        )}
      </div>

      <div
        onClick={(e) => {
          // 修饰键点击不吞：冒泡到整卡 onClick 走桌面多选/范围选
          if (e.ctrlKey || e.metaKey || e.shiftKey) return
          e.stopPropagation()
          onOpen(book)
        }}
        className="cursor-pointer select-text"
      >
        <div className="flex items-center gap-1">
          <h4
            className={`${SCALE_TO_TITLE[shelfScale]} font-medium text-gray-800 dark:text-gray-100 truncate min-w-0`}
            title={book.title}
          >
            {book.title}
          </h4>
          <span
            className={`flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded ${
              FORMAT_BADGE_COLORS[book.format] || 'bg-gray-100 text-gray-600'
            }`}
          >
            {book.format.toUpperCase()}
          </span>
        </div>
        <p className={`${SCALE_TO_META[shelfScale]} text-gray-400 dark:text-gray-500 truncate`}>
          {book.author}
        </p>
        <button
          type="button"
          data-no-drag-select
          onClick={(e) => onToggleFavorite(book.id, e)}
          onPointerDown={(e) => e.stopPropagation()}
          className={`absolute bottom-14 right-2 p-1 rounded transition-opacity ${
            favorited
              ? 'text-amber-400 opacity-100'
              : 'text-gray-300 dark:text-gray-600 opacity-0 group-hover:opacity-100'
          }`}
          title={favorited ? '取消收藏' : '收藏'}
        >
          <Star className={`w-4 h-4 ${favorited ? 'fill-amber-400' : ''}`} />
        </button>
        <div className="mt-2">
          <div className="h-1 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-primary rounded-full"
              style={{ width: `${book.progressPercent}%` }}
            />
          </div>
          <p className={`${SCALE_TO_META[shelfScale]} text-gray-400 dark:text-gray-500 mt-0.5 truncate`}>
            {formatBookProgress(chapterTitle, book.progressPercent)}
          </p>
        </div>
      </div>
    </div>
  )
}

/** memo：播放进度每 1.2s 刷新 books 引用时，未变化的卡片不再重渲染 */
export default memo(BookGridCardImpl)
