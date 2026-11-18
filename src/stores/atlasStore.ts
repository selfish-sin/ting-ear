import { create } from 'zustand'
import type { AtlasFile, AtlasProgress } from '../global'

interface AtlasState {
  bookId: string | null
  atlas: AtlasFile | null
  /** 索引存在但正文已变（清洗重跑 / 校对稿导入）：UI 标黄，实体仍可读 */
  stale: boolean
  loading: boolean
  generating: boolean
  error: string | null
  progress: AtlasProgress | null
  load: (bookId: string, options?: { force?: boolean }) => Promise<void>
  generateChapter: (bookId: string, chapterIndex: number, force?: boolean) => Promise<boolean>
  browseBook: (bookId: string, force?: boolean) => Promise<boolean>
  cancel: () => Promise<void>
  reset: () => void
}

let unsubscribeProgress: (() => void) | null = null

function ensureProgressSubscription(): void {
  if (unsubscribeProgress) return
  unsubscribeProgress =
    window.api?.onAtlasProgress?.((progress) => {
      useAtlasStore.setState({ progress })
    }) ?? null
}

export const useAtlasStore = create<AtlasState>((set, get) => ({
  bookId: null,
  atlas: null,
  stale: false,
  loading: false,
  generating: false,
  error: null,
  progress: null,

  load: async (bookId, options) => {
    if (!options?.force && get().bookId === bookId && get().atlas) return
    const isBookChange = get().bookId !== bookId
    set({
      loading: true,
      error: null,
      bookId,
      // 切书先清空：否则请求返回前会短暂显示上一本书的实体
      ...(isBookChange ? { atlas: null, stale: false, progress: null } : {})
    })
    try {
      const result = await window.api?.atlasGet(bookId)
      if (result?.success) {
        set({
          atlas: result.atlas ?? null,
          stale: Boolean(result.stale),
          loading: false
        })
      } else {
        set({
          atlas: null,
          stale: false,
          loading: false,
          error: result?.error || '读取书籍索引失败'
        })
      }
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : String(error) })
    }
  },

  generateChapter: async (bookId, chapterIndex, force) => {
    set({ error: null })
    try {
      const result = await window.api?.atlasGenerate({ bookId, chapterIndex, force })
      if (result?.success && result.atlas) {
        set({ atlas: result.atlas, stale: false, bookId })
        return true
      }
      set({ error: result?.error || '本章索引生成失败' })
      return false
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
      return false
    }
  },

  browseBook: async (bookId, force) => {
    ensureProgressSubscription()
    set({ generating: true, error: null, progress: null })
    try {
      const result = await window.api?.atlasBrowse({ bookId, force })
      const refreshed = await window.api?.atlasGet(bookId)
      if (refreshed?.success) {
        set({ atlas: refreshed.atlas ?? null, stale: Boolean(refreshed.stale), bookId })
      }
      if (!result?.success) {
        set({ error: result?.error || '全书索引生成失败' })
        return false
      }
      return true
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
      return false
    } finally {
      set({ generating: false, progress: null })
    }
  },

  cancel: async () => {
    try {
      await window.api?.atlasCancel()
    } catch {
      // 取消失败不阻塞 UI；下一轮生成会重新判断
    }
  },

  reset: () => {
    set({
      bookId: null,
      atlas: null,
      stale: false,
      loading: false,
      generating: false,
      error: null,
      progress: null
    })
  }
}))
