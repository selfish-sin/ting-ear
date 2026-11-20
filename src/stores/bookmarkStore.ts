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
  /** 写盘失败会回滚并抛错，调用方需捕获并提示失败 */
  updateBookmark: (id: string, updates: Partial<Bookmark>) => Promise<void>
  /** 写盘失败会回滚并抛错，调用方需捕获并提示失败 */
  deleteBookmark: (id: string) => Promise<void>
  /** 切换书签：该句已有书签则删除，否则新增；返回 'removed' | 'added' | 'failed' */
  toggleBookmark: (bookmark: Omit<Bookmark, 'id' | 'createdAt'>) => Promise<'removed' | 'added' | 'failed'>
  getBookmarksByBook: (bookId: string) => Bookmark[]
  /** 写盘失败会回滚并抛错 */
  clearAll: () => Promise<void>
}

/**
 * 记录类型判定：旧记录没有 `kind` 字段，一律按整句书签处理。
 * 书签的句级去重与切换只能看这一类记录，否则同一句的片段笔记会被当成书签删掉。
 */
export function isBookmarkEntry(bookmark: Bookmark): boolean {
  return (bookmark.kind ?? 'bookmark') === 'bookmark'
}

/**
 * 落盘。主进程真实 handler 用返回值表达失败（不抛异常），
 * 只写 try/catch 会漏掉这类失败，界面照旧提示「已保存」——所以这里统一抛。
 */
async function persistBookmarks(list: Bookmark[]): Promise<void> {
  const api = window.api
  if (!api?.saveBookmarks) return
  const result = await api.saveBookmarks(list)
  if (result && typeof result === 'object' && result.success === false) {
    throw new Error(result.error || '保存笔记与书签失败')
  }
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
      await persistBookmarks(updated)
    } catch (error) {
      // 没落盘就不能留在界面上，否则用户以为书签已保存
      set({ bookmarks: get().bookmarks.filter((b) => b.id !== newBookmark.id) })
      throw error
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
      await persistBookmarks(updated)
      return 'added'
    } catch {
      // 写盘失败必须回滚乐观更新，避免界面显示已保存而磁盘没有
      set({ bookmarks: get().bookmarks.filter((b) => b.id !== newNote.id) })
      return 'failed'
    }
  },

  updateBookmark: async (id, updates) => {
    const previous = get().bookmarks
    const updated = previous.map((b) => (b.id === id ? { ...b, ...updates } : b))
    set({ bookmarks: updated })
    try {
      await persistBookmarks(updated)
    } catch (error) {
      set({ bookmarks: previous })
      throw error
    }
  },

  deleteBookmark: async (id) => {
    const previous = get().bookmarks
    set({ bookmarks: previous.filter((b) => b.id !== id) })
    try {
      await persistBookmarks(get().bookmarks)
    } catch (error) {
      set({ bookmarks: previous })
      throw error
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
    try {
      if (exists) {
        await get().deleteBookmark(exists.id)
        return 'removed'
      }
      const added = await get().addBookmark(bookmark)
      return added ? 'added' : 'failed'
    } catch {
      return 'failed'
    }
  },

  clearAll: async () => {
    const previous = get().bookmarks
    set({ bookmarks: [] })
    try {
      await persistBookmarks([])
    } catch (error) {
      set({ bookmarks: previous })
      throw error
    }
  }
}))
