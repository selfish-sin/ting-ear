import { useCallback, useState } from 'react'
import { useBookStore } from '../../stores/bookStore'
import { useAlbumStore } from '../../stores/albumStore'
import { useAiStore } from '../../stores/aiStore'
import { BOOK_TITLE_MAX_LENGTH, normalizeBookTitle } from '../../utils/bookData'
import { generateChapterTitlesForShelf } from '../../utils/aiChapterTitleRun'
import type { BookData, BookExportFormatChoice } from '../../global'

/** 删除确认弹窗目标：单书或批量；null 表示未打开 */
export type ShelfDeleteTarget =
  | { mode: 'single'; book: BookData }
  | { mode: 'batch'; ids: string[] }
  | null

interface UseShelfBookOpsParams {
  removeBook: (bookId: string, onWarning?: (message: string) => void) => Promise<boolean>
  renameBook: (bookId: string, title: string) => Promise<boolean>
  loadBooks: () => Promise<void>
  exitSelection: () => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 单书操作：改名/删除（含远程源清理勾选）/导出正文/导出书签/导出音频/切除空格/打开所在文件夹/到对话询问 */
export function useShelfBookOps({
  removeBook,
  renameBook,
  loadBooks,
  exitSelection,
  showToast
}: UseShelfBookOpsParams) {
  const [bookTitleEditor, setBookTitleEditor] = useState<BookData | null>(null)
  const [bookTitleDraft, setBookTitleDraft] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ShelfDeleteTarget>(null)
  const [deleteRemoteChecked, setDeleteRemoteChecked] = useState(false)

  /** 打开删除确认（单书/批量共用入口，重置远程清理勾选） */
  const requestDelete = useCallback((target: NonNullable<ShelfDeleteTarget>) => {
    setDeleteRemoteChecked(false)
    setDeleteTarget(target)
  }, [])

  const handleEditBookTitle = useCallback((book: BookData) => {
    setBookTitleEditor(book)
    setBookTitleDraft(book.title)
  }, [])

  const handleSubmitBookTitle = useCallback(
    async (event: React.FormEvent) => {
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
    },
    [bookTitleEditor, bookTitleDraft, renameBook, showToast]
  )

  const handleDeleteBook = useCallback(
    (book: BookData) => {
      requestDelete({ mode: 'single', book })
    },
    [requestDelete]
  )

  /** 确认删除：按 checkbox 决定是否先清理远程知识库源；远程失败只 warn，不阻断本地 */
  const handleDeleteConfirm = useCallback(async () => {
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
        const deleted = await removeBook(book.id, (message) => showToast('warning', message))
        if (!deleted) throw new Error('删除书籍失败')
        void useAlbumStore.getState().removeBookRefs(book.id)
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
        const ok = await removeBook(id, (message) => showToast('warning', message))
        if (!ok) continue
        void useAlbumStore.getState().removeBookRefs(id)
        deleted++
      } catch {
        // skip failures
      }
    }
    exitSelection()
    if (deleted > 0) showToast('success', `已删除 ${deleted} 本书${removeRemote ? '（远程源已清理）' : ''}`)
  }, [deleteTarget, deleteRemoteChecked, removeBook, exitSelection, showToast])

  const handleExportBookmarks = useCallback(
    async (book: BookData) => {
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
    },
    [showToast]
  )

  /** 导出整本正文：主进程弹保存框并写文件；取消不报错 */
  const handleExportBook = useCallback(
    async (book: BookData, format: BookExportFormatChoice = 'auto') => {
      try {
        const result = await window.api?.exportBook(book.id, format)
        if (result?.success) {
          showToast('success', `已导出《${book.title}》${result.format ? `（${result.format}）` : ''}`)
        } else if (!result?.canceled) {
          showToast('error', result?.error || '导出失败')
        }
      } catch (error) {
        showToast('error', `导出失败: ${String(error)}`)
      }
    },
    [showToast]
  )

  const handleReprocessBook = useCallback(
    async (book: BookData) => {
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
    },
    [loadBooks, showToast]
  )

  const handleShowInFolder = useCallback(
    async (book: BookData) => {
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
    },
    [showToast]
  )

  const handleExportAudio = useCallback(
    async (book: BookData) => {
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
        if (result.failed) {
          showToast('warning', `《${fullBook.title}》音频已导出，但 ${result.failed} 句合成失败`)
        } else {
          showToast('success', `《${fullBook.title}》音频导出完成`)
        }
      } else if (result?.error !== '取消导出') {
        showToast('error', result?.error || '导出失败')
      }
    },
    [showToast]
  )

  /** 到对话中询问：把书设为全库对话的指定书并跳到对话页（会话就绪后自动应用） */
  const handleAskInChat = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    useAiStore.getState().requestGlobalFocusBooks(ids)
    useBookStore.getState().setCurrentView('chat')
  }, [])

  /** AI 章节名（书架右键）：loadFullBook → 形态过滤 → aux 引擎生成 → 批量落库（与阅读页顶栏同链路） */
  const handleGenerateChapterTitles = useCallback(
    (book: BookData) => {
      void generateChapterTitlesForShelf(book, showToast)
    },
    [showToast]
  )

  return {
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
    handleExportBookmarks,
    handleExportBook,
    handleReprocessBook,
    handleShowInFolder,
    handleExportAudio,
    handleAskInChat,
    handleGenerateChapterTitles
  }
}
