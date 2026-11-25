import { useCallback, useState } from 'react'
import { useBookStore } from '../../stores/bookStore'
import type {
  BookData,
  BookExportFormatChoice,
  CustomAlbum,
  WikiExportPreview,
  WikiExportResult,
  WikiOpError
} from '../../global'
import { classifyWikiBatch } from '../../utils/wikiBatchPlan'
import type { ShelfDeleteTarget } from './useShelfBookOps'

interface UseShelfBatchOpsParams {
  books: BookData[]
  albums: CustomAlbum[]
  activeAlbum: CustomAlbum | null
  selectedIds: Set<string>
  exitSelection: () => void
  loadBooks: () => Promise<void>
  addItem: (albumId: string, item: { resourceType: 'book'; resourceId: string }) => Promise<boolean>
  removeItem: (albumId: string, item: { resourceType: 'book'; resourceId: string }) => Promise<boolean>
  createAlbum: (title: string, parentId: string | null) => Promise<CustomAlbum | null>
  /** 打开删除确认（与单书共用弹窗） */
  requestDelete: (target: NonNullable<ShelfDeleteTarget>) => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 批量操作：删除/切除空格/同步知识库/导出 Wiki/导出正文/导出书签/导出音频/加入·新建·移出专辑 */
export function useShelfBatchOps({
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
}: UseShelfBatchOpsParams) {
  const [reprocessProgress, setReprocessProgress] = useState<{ done: number; total: number } | null>(null)
  const [kbSyncProgress, setKbSyncProgress] = useState<{ done: number; total: number } | null>(null)
  const [wikiExportProgress, setWikiExportProgress] = useState<{
    phase: 'scan' | 'export'
    done: number
    total: number
  } | null>(null)

  const handleBatchDelete = useCallback(() => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    requestDelete({ mode: 'batch', ids })
  }, [selectedIds, requestDelete])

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

  const handleBatchKbSync = useCallback(async () => {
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
  }, [selectedIds, exitSelection, showToast])

  /**
   * 批量导出到 LLM Wiki：先逐本预检（不写盘），提前剔除
   * 已是最新 / 无可导出章节 / 内容重复 的书，只对真正需要的书整本导出。
   */
  const handleBatchWikiExport = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const previews: WikiExportPreview[] = []
    let failed = 0
    let firstError = ''

    setWikiExportProgress({ phase: 'scan', done: 0, total: ids.length })
    for (let i = 0; i < ids.length; i++) {
      try {
        const res = (await window.api.wikiPreviewExport(ids[i])) as WikiExportPreview | WikiOpError
        if (res.ok === false) {
          failed++
          if (!firstError) firstError = res.error
        } else {
          previews.push(res)
        }
      } catch (err) {
        failed++
        if (!firstError) firstError = String(err)
      }
      setWikiExportProgress({ phase: 'scan', done: i + 1, total: ids.length })
      await new Promise((r) => setTimeout(r, 0))
    }
    const { exportIds: candidates, unchanged, duplicates, empty } = classifyWikiBatch(previews)

    let exported = 0
    let exportFailed = 0
    for (let i = 0; i < candidates.length; i++) {
      setWikiExportProgress({ phase: 'export', done: i, total: candidates.length })
      try {
        const res = (await window.api.wikiExportBook({ bookId: candidates[i], force: false })) as
          | WikiExportResult
          | WikiOpError
        if (res.ok === false) {
          exportFailed++
          if (!firstError) firstError = res.error
        } else if (res.status === 'cancelled') {
          exportFailed++
          if (!firstError) firstError = '导出被取消'
        } else if (res.exported > 0) {
          exported++
          if (res.failed > 0) {
            exportFailed++
            if (!firstError) firstError = `${res.failed} 章导出失败`
          }
        }
      } catch (err) {
        exportFailed++
        if (!firstError) firstError = String(err)
      }
      setWikiExportProgress({ phase: 'export', done: i + 1, total: candidates.length })
      await new Promise((r) => setTimeout(r, 0))
    }
    setWikiExportProgress(null)
    exitSelection()

    const totalFailed = failed + exportFailed
    const parts = [`已导出 ${exported} 本`]
    if (unchanged.length > 0) parts.push(`${unchanged.length} 本已是最新`)
    if (duplicates.length > 0) {
      const names = duplicates.slice(0, 3).join('、') + (duplicates.length > 3 ? ' 等' : '')
      parts.push(`${duplicates.length} 本内容重复（跳过：${names}）`)
    }
    if (empty.length > 0) parts.push(`${empty.length} 本无可导出章节`)
    if (totalFailed > 0) parts.push(`${totalFailed} 本失败`)
    const message = parts.join('，') + (totalFailed > 0 && firstError ? `（${firstError}）` : '')
    if (totalFailed > 0) showToast('warning', message)
    else if (exported > 0) showToast('success', message)
    else showToast('info', message)
  }, [selectedIds, exitSelection, showToast])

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

  const handleBatchExportAudio = useCallback(async () => {    const ids = [...selectedIds]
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
    /** 有句子合成失败的书数（导出成功但不完整） */
    let partial = 0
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
      if (result?.success) {
        done++
        if (result.failed) partial += 1
      }
    }
    exitSelection()
    if (done > 0) {
      const tail = partial > 0 ? `（其中 ${partial} 本有句子合成失败）` : ''
      showToast(partial > 0 ? 'warning' : 'success', `已导出 ${done}/${candidates.length} 本书的音频${tail}`)
    } else showToast('warning', '所有导出均被取消或失败')
  }, [selectedIds, books, showToast, exitSelection])

  /** 批量导出整本正文：主进程只选一次目录，逐本写文件 */
  const handleBatchExportBooks = useCallback(
    async (format: BookExportFormatChoice = 'auto') => {
      const ids = [...selectedIds]
      if (ids.length === 0) return
      const candidates = books.filter(
        (b) => ids.includes(b.id) && (b.sentenceCount || b.sentences.length) > 0
      )
      if (candidates.length === 0) {
        showToast('warning', '所选书籍无正文内容')
        return
      }
      showToast('info', `正在导出 ${candidates.length} 本书的正文...`)
      try {
        const result = await window.api?.exportBooks(
          candidates.map((book) => book.id),
          format
        )
        if (!result) {
          showToast('error', '导出失败')
          return
        }
        if (result.canceled) return
        if (result.exported > 0) {
          const tail = result.failed > 0 ? `，${result.failed} 本失败` : ''
          const dir = result.dir ? `：${result.dir}` : ''
          showToast(
            result.failed > 0 ? 'warning' : 'success',
            `已导出 ${result.exported}/${candidates.length} 本书${tail}${dir}`
          )
        } else {
          showToast('error', result.error || '导出失败')
        }
        exitSelection()
      } catch (error) {
        showToast('error', `导出失败: ${String(error)}`)
      }
    },
    [selectedIds, books, exitSelection, showToast]
  )

  return {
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
  }
}
