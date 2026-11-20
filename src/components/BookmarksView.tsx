import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bookmark as BookmarkIcon,
  Download,
  Locate,
  Trash2,
  Edit2,
  ChevronDown,
  ChevronRight,
  Search,
  BookOpen
} from 'lucide-react'
import { useBookmarkStore } from '../stores/bookmarkStore'
import { useBookStore } from '../stores/bookStore'
import { PageToolbar } from './ui/PageToolbar'
import { EmptyState } from './ui/EmptyState'
import { AppSelect } from './ui/AppSelect'
import { ConfirmDialog } from './ui/ConfirmDialog'
import type { BookData, Bookmark } from '../global'

interface BookmarksViewProps {
  showToast: (
    type: 'success' | 'error' | 'warning' | 'info',
    message: string,
    duration?: number,
    action?: { label: string; onClick: () => void }
  ) => void
  onOpenBookAt: (book: BookData, sentenceIndex: number) => void
}

export default function BookmarksView({ showToast, onOpenBookAt }: BookmarksViewProps) {
  const { bookmarks, loadBookmarks, deleteBookmark, updateBookmark } = useBookmarkStore()
  const { books } = useBookStore()
  const [searchKeyword, setSearchKeyword] = useState('')
  const [sortBy, setSortBy] = useState<'time' | 'position'>('time')
  const [filterBookId, setFilterBookId] = useState<string>('all')
  const [filterKind, setFilterKind] = useState<'all' | 'note' | 'bookmark'>('all')
  const [collapsedBooks, setCollapsedBooks] = useState<Set<string>>(new Set())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<Bookmark | null>(null)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    loadBookmarks()
  }, [loadBookmarks])

  // 书籍筛选项只包含「有书签的 bookId」
  const bookFilterOptions = useMemo(() => {
    const byId = new Map<string, string>()
    for (const bm of bookmarks) {
      if (!byId.has(bm.bookId)) {
        const book = books.find((b) => b.id === bm.bookId)
        byId.set(bm.bookId, book?.title || bm.bookTitle || '未知书籍')
      }
    }
    return [
      { value: 'all', label: '全部书籍' },
      ...Array.from(byId.entries()).map(([value, label]) => ({ value, label }))
    ]
  }, [bookmarks, books])

  // 筛选的书籍已无书签时回退到「全部书籍」，避免删除最后一本书签后出现误导空状态
  const effectiveFilterBookId = bookFilterOptions.some((o) => o.value === filterBookId)
    ? filterBookId
    : 'all'

  // 合集统计：对全部记录计算，不随当前筛选变化（筛选结果条数在统计条左侧单独显示）
  const stats = useMemo(() => {
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
    let noteCount = 0
    let bookmarkCount = 0
    let weekAdded = 0
    const bookIds = new Set<string>()
    for (const item of bookmarks) {
      if ((item.kind ?? 'bookmark') === 'note') noteCount += 1
      else bookmarkCount += 1
      bookIds.add(item.bookId)
      const created = new Date(item.createdAt).getTime()
      if (Number.isFinite(created) && created >= weekAgo) weekAdded += 1
    }
    return {
      total: bookmarks.length,
      noteCount,
      bookmarkCount,
      bookCount: bookIds.size,
      weekAdded
    }
  }, [bookmarks])

  // Filtered bookmarks
  const filteredBookmarks = useMemo(() => {
    let filtered = bookmarks
    if (effectiveFilterBookId !== 'all') {
      filtered = filtered.filter((b) => b.bookId === effectiveFilterBookId)
    }
    if (filterKind !== 'all') {
      filtered = filtered.filter((b) => (b.kind ?? 'bookmark') === filterKind)
    }
    if (searchKeyword.trim()) {
      const kw = searchKeyword.trim().toLowerCase()
      filtered = filtered.filter(
        (b) =>
          b.content.toLowerCase().includes(kw) ||
          (b.quote || '').toLowerCase().includes(kw) ||
          b.note.toLowerCase().includes(kw) ||
          (b.bookTitle || '').toLowerCase().includes(kw)
      )
    }
    // Sort
    const sorted = [...filtered]
    if (sortBy === 'time') {
      sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    } else {
      sorted.sort((a, b) => a.sentenceIndex - b.sentenceIndex)
    }
    return sorted
  }, [bookmarks, effectiveFilterBookId, filterKind, searchKeyword, sortBy])

  // Group by book
  const groupedBookmarks = useMemo(() => {
    const groups = new Map<string, { bookTitle: string; bookmarks: Bookmark[] }>()
    for (const bm of filteredBookmarks) {
      if (!groups.has(bm.bookId)) {
        groups.set(bm.bookId, { bookTitle: bm.bookTitle || '未知书籍', bookmarks: [] })
      }
      groups.get(bm.bookId)!.bookmarks.push(bm)
    }
    return Array.from(groups.entries())
  }, [filteredBookmarks])

  const toggleCollapse = useCallback((bookId: string) => {
    setCollapsedBooks((prev) => {
      const next = new Set(prev)
      if (next.has(bookId)) next.delete(bookId)
      else next.add(bookId)
      return next
    })
  }, [])

  const handleJumpToBookmark = useCallback(
    (bookmark: Bookmark) => {
      const book = books.find((b) => b.id === bookmark.bookId)
      if (!book) {
        showToast('error', '找不到对应书籍')
        return
      }
      onOpenBookAt(book, bookmark.sentenceIndex)
      showToast('info', `跳转到第 ${bookmark.sentenceIndex + 1} 句`)
    },
    [books, onOpenBookAt, showToast]
  )

  const handleDelete = useCallback((bookmark: Bookmark) => {
    setDeleteTarget(bookmark)
  }, [])

  /** 删除失败可直接重试（target 已从对话框状态移走，用参数持有） */
  const deleteOne = async (target: Bookmark): Promise<void> => {
    try {
      await deleteBookmark(target.id)
      showToast('success', '书签已删除')
    } catch (error) {
      showToast('error', `删除失败：${(error as Error).message || '写盘失败'}`, undefined, {
        label: '重试',
        onClick: () => void deleteOne(target)
      })
    }
  }

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await deleteOne(target)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deleteOne 每次渲染重建，行为等价
  }, [deleteTarget, deleteBookmark, showToast])

  const handleExportAllNotes = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    try {
      const result = await window.api?.exportAllNotes()
      if (result?.success) {
        showToast('success', `已导出 ${result.count ?? 0} 条笔记`)
      } else if (result?.error && result.error !== '取消导出') {
        showToast('warning', result.error)
      }
    } catch (error) {
      showToast('error', `导出失败: ${String(error)}`)
    } finally {
      setExporting(false)
    }
  }, [exporting, showToast])

  const startEdit = useCallback((bookmark: Bookmark) => {
    setEditingId(bookmark.id)
    setEditValue(bookmark.note)
  }, [])

  const saveNote = async (id: string, value: string): Promise<void> => {
    try {
      await updateBookmark(id, { note: value.trim() })
      showToast('success', '书签已更新')
      setEditingId(null)
      setEditValue('')
    } catch (error) {
      // 未落盘：保留输入框与草稿，只提示失败，并给一个就地重试
      showToast('error', `保存失败：${(error as Error).message || '写盘失败'}`, undefined, {
        label: '重试',
        onClick: () => void saveNote(id, value)
      })
    }
  }

  const submitEdit = useCallback(async () => {
    if (!editingId) return
    await saveNote(editingId, editValue)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveNote 每次渲染重建，行为等价
  }, [editingId, editValue, updateBookmark, showToast])

  // Format relative time
  const formatRelativeTime = (iso: string): string => {
    const date = new Date(iso)
    const now = new Date()
    const diff = now.getTime() - date.getTime()
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))
    if (days === 0) return '今天'
    if (days === 1) return '昨天'
    if (days < 7) return `${days}天前`
    if (days < 30) return `${Math.floor(days / 7)}周前`
    return `${Math.floor(days / 30)}月前`
  }

  return (
    <div className="flex-1 flex flex-col bg-transparent overflow-hidden">
      {/* Top toolbar */}
      <PageToolbar
        left={
          <div className="flex items-center gap-2">
            <AppSelect<string>
              value={effectiveFilterBookId}
              onChange={setFilterBookId}
              ariaLabel="筛选书籍"
              options={bookFilterOptions}
            />
            <AppSelect<'all' | 'note' | 'bookmark'>
              value={filterKind}
              onChange={setFilterKind}
              ariaLabel="筛选类型"
              options={[
                { value: 'all', label: '全部类型' },
                { value: 'note', label: '只看笔记' },
                { value: 'bookmark', label: '只看书签' }
              ]}
            />
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-subtle pointer-events-none" />
              <input
                type="text"
                placeholder="搜索书签备注或内容"
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                className="field-input pl-9 pr-3 py-1.5"
              />
            </div>
          </div>
        }
        right={
          <div className="flex items-center gap-2">
            <AppSelect<'time' | 'position'>
              value={sortBy}
              onChange={setSortBy}
              ariaLabel="排序方式"
              options={[
                { value: 'time', label: '按时间' },
                { value: 'position', label: '按位置' }
              ]}
            />
            <button
              type="button"
              onClick={() => void handleExportAllNotes()}
              disabled={exporting || stats.total === 0}
              title="把全部笔记与书签导出为一个 Markdown 文件（按书分组）"
              className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              导出全部
            </button>
          </div>
        }
      />

      {/* 合集统计：全量口径，左侧单独显示当前筛选命中条数 */}
      {stats.total > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line/60 px-4 py-2 text-xs text-fg-subtle">
          <span>
            当前 <span className="font-medium text-fg">{filteredBookmarks.length}</span> 条
          </span>
          <span className="h-3 w-px bg-line" aria-hidden />
          <span>全部 {stats.total} 条</span>
          <span>· 笔记 {stats.noteCount}</span>
          <span>· 书签 {stats.bookmarkCount}</span>
          <span>· 涉及 {stats.bookCount} 本书</span>
          {stats.weekAdded > 0 && <span>· 近 7 天新增 {stats.weekAdded}</span>}
        </div>
      )}

      {/* Bookmark list */}
      <div className="flex-1 overflow-y-auto p-4">
        {filteredBookmarks.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            {stats.total > 0 ? (
              <EmptyState
                icon={<Search className="w-6 h-6" />}
                title="没有符合条件的记录"
                description="换个关键词，或把筛选条件改回「全部书籍 / 全部类型」"
              />
            ) : (
              <EmptyState
                icon={<BookmarkIcon className="w-6 h-6" />}
                title="还没有书签或笔记"
                description="在 AI 阅读正文中选中文字存为笔记，或在播放器中点击句子旁的书签图标添加"
                action={
                  <button
                    onClick={() => useBookStore.getState().setCurrentView('shelf')}
                    className="btn-primary px-6 py-2.5"
                  >
                    <BookOpen className="w-4 h-4" />
                    去阅读
                  </button>
                }
              />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {groupedBookmarks.map(([bookId, group]) => {
              const isCollapsed = collapsedBooks.has(bookId)
              return (
                <div
                  key={bookId}
                  className="panel-surface border border-line rounded-lg overflow-hidden bg-surface/80"
                >
                  {/* Book header */}
                  <button
                    onClick={() => toggleCollapse(bookId)}
                    className="w-full flex items-center gap-2 px-4 py-2.5 bg-surface-muted text-left"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                    <span className="text-sm font-medium text-fg">
                      {group.bookTitle}
                    </span>
                    <span className="text-xs px-1.5 py-0.5 bg-primary/10 text-primary rounded">
                      {group.bookmarks.length}
                    </span>
                  </button>

                  {/* Bookmarks */}
                  {!isCollapsed && (
                    <div className="flex flex-col">
                      {group.bookmarks.map((bm) => (
                        <div
                          key={bm.id}
                          className="flex items-start gap-3 px-4 py-3 border-t border-line hover:bg-surface-muted"
                        >
                          {/* Content */}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 text-xs text-fg-subtle mb-1">
                              {bm.kind === 'note' && (
                                <span className="rounded bg-primary/10 px-1 py-0.5 text-[10px] text-primary">
                                  笔记
                                </span>
                              )}
                              <span>第 {bm.sentenceIndex + 1} 句</span>
                              <span>·</span>
                              <span>{formatRelativeTime(bm.createdAt)}</span>
                            </div>
                            <p className="text-sm text-fg line-clamp-2">
                              {bm.quote || bm.content}
                            </p>
                            {editingId === bm.id ? (
                              <div className="mt-2 flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') submitEdit()
                                    if (e.key === 'Escape') {
                                      setEditingId(null)
                                      setEditValue('')
                                    }
                                  }}
                                  className="flex-1 text-xs px-2 py-1 border rounded bg-surface text-fg"
                                  placeholder="书签备注"
                                />
                                <button
                                  onClick={submitEdit}
                                  className="text-xs text-primary hover:underline"
                                >
                                  保存
                                </button>
                                <button
                                  onClick={() => {
                                    setEditingId(null)
                                    setEditValue('')
                                  }}
                                  className="text-xs text-fg-subtle hover:underline"
                                >
                                  取消
                                </button>
                              </div>
                            ) : bm.note ? (
                              <p className="text-xs text-fg-muted mt-1 italic">
                                {bm.note}
                              </p>
                            ) : null}
                          </div>

                          {/* Actions */}
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <button
                              onClick={() => handleJumpToBookmark(bm)}
                              className="p-1.5 text-primary hover:bg-primary/10 rounded"
                              title="跳转到此处"
                            >
                              <Locate className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => startEdit(bm)}
                              className="p-1.5 text-fg-subtle hover:text-primary hover:bg-surface-muted dark:hover:bg-surface-raised rounded"
                              title="编辑备注"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDelete(bm)}
                              className="p-1.5 text-fg-subtle hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                              title="删除"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除书签"
        description="删除后无法恢复。"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}
