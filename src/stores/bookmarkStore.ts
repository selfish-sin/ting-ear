import { create } from 'zustand'
import { v4 as uuidv4 } from 'uuid'
import type { Bookmark } from '../global'

interface BookmarkState {
  bookmarks: Bookmark[]
  loadBookmarks: () => Promise<void>
  addBookmark: (bookmark: Omit<Bookmark, 'id' | 'createdAt'>) => Promise<Bookmark | null>
  /**
   * 选区片段笔记：与 addBookmark 的区别是**不做句级去重**（同一句可有多条笔记），
   * 只按 (bookId, sentenceIndex, quote) 幂等；写盘失败会回滚乐观更新并返回 'failed'。
   */
  addNote: (
    note: Omit<Bookmark, 'id' | 'createdAt' | 'note'> & { note?: string }
  ) => Promise<'added' | 'duplicate' | 'failed'>
  updateBookmark: (id: string, updates: Partial<Bookmark>) => Promise<void>
  deleteBookmark: (id: string) => Promise<void>
  /** 切换书签：该句已有书签则删除，否则新增；返回 'removed' | 'added' | 'failed' */
  toggleBookmark: (bookmark: Omit<Bookmark, 'id' | 'createdAt'>) => Promise<'removed' | 'added' | 'failed'>
  getBookmarksByBook: (bookId: string) => Bookmark[]
  clearAll: () => Promise<void>
}

/**
 * 记录类型判定：旧记录没有 `kind` 字段，一律按整句书签处理。
 * 书签的句级去重与切换只能看这一类记录，否则同一句的片段笔记会被当成书签删掉。
 */
export function isBookmarkEntry(bookmark: Bookmark): boolean {
  return (bookmark.kind ?? 'bookmark') === 'bookmark'
}

export const useBookmarkStore = create<BookmarkState>((set, get) => ({
  bookmarks: [],

  loadBookmarks: async () => {
    try {
      const bookmarks = (await window.api?.loadBookmarks()) as Bookmark[]
      set({ bookmarks: bookmarks || [] })
    } catch {
      // ignore
    }
  },

  addBookmark: async (bookmark) => {
    // Check if already bookmarked（只看书签，同句的笔记不参与去重）
    const exists = get().bookmarks.find(
      (b) =>
        isBookmarkEntry(b) && b.bookId === bookmark.bookId && b.sentenceIndex === bookmark.sentenceIndex
    )
    if (exists) return null

    const newBookmark: Bookmark = {
      ...bookmark,
      kind: 'bookmark',
      id: uuidv4(),
      createdAt: new Date().toISOString()
    }
    const updated = [...get().bookmarks, newBookmark]
    set({ bookmarks: updated })
    try {
      await window.api?.saveBookmarks(updated)
    } catch {
      // ignore
    }
    return newBookmark
  },

  addNote: async (note) => {
    const quote = note.quote?.trim()
    if (!quote) return 'failed'
    const duplicated = get().bookmarks.some(
      (b) => b.bookId === note.bookId && b.sentenceIndex === note.sentenceIndex && b.quote === quote
    )
    if (duplicated) return 'duplicate'

    const newNote: Bookmark = {
      ...note,
      kind: 'note',
      quote,
      note: note.note?.trim() ?? '',
      id: uuidv4(),
      createdAt: new Date().toISOString()
    }
    const updated = [...get().bookmarks, newNote]
    set({ bookmarks: updated })
    try {
      await window.api?.saveBookmarks(updated)
      return 'added'
    } catch {
      // 写盘失败必须回滚乐观更新，避免界面显示已保存而磁盘没有
      set({ bookmarks: get().bookmarks.filter((b) => b.id !== newNote.id) })
      return 'failed'
    }
  },

  updateBookmark: async (id, updates) => {
    const updated = get().bookmarks.map((b) => (b.id === id ? { ...b, ...updates } : b))
    set({ bookmarks: updated })
    try {
      await window.api?.saveBookmarks(updated)
    } catch {
      // ignore
    }
  },

  deleteBookmark: async (id) => {
    const updated = get().bookmarks.filter((b) => b.id !== id)
    set({ bookmarks: updated })
    try {
      await window.api?.saveBookmarks(updated)
    } catch {
      // ignore
    }
  },

  getBookmarksByBook: (bookId) => {
    return get().bookmarks.filter((b) => b.bookId === bookId)
  },

  toggleBookmark: async (bookmark) => {
    // 只切换书签；同一句上的片段笔记必须保持原样
    const exists = get().bookmarks.find(
      (b) =>
        isBookmarkEntry(b) && b.bookId === bookmark.bookId && b.sentenceIndex === bookmark.sentenceIndex
    )
    if (exists) {
      await get().deleteBookmark(exists.id)
      return 'removed'
    }
    const added = await get().addBookmark(bookmark)
    return added ? 'added' : 'failed'
  },

  clearAll: async () => {
    set({ bookmarks: [] })
    try {
      await window.api?.saveBookmarks([])
    } catch {
      // ignore
    }
  }
}))
