import { useCallback, useState } from 'react'
import { isFavoritesAlbum } from '../../utils/albumUtils'
import type { AlbumItem, BookData, CustomAlbum } from '../../global'
import type { AlbumEditor } from './BookShelfDialogs'

interface UseShelfAlbumOpsParams {
  activeAlbum: CustomAlbum | null
  createAlbum: (title: string, parentId: string | null) => Promise<CustomAlbum | null>
  renameAlbum: (albumId: string, title: string) => Promise<boolean>
  deleteAlbum: (albumId: string) => Promise<boolean>
  addItem: (albumId: string, item: AlbumItem) => Promise<boolean>
  removeItem: (albumId: string, item: AlbumItem) => Promise<boolean>
  setActiveAlbumId: (id: string | null) => void
  exitSelection: () => void
  /** 切专辑时复位排序（进专辑=专辑顺序，回全部=最近阅读） */
  setSortBy: (sortBy: 'recent' | 'custom') => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 专辑操作：新建/改名/删除/添加移出书 + 专辑切换；含专辑编辑弹窗与删除确认的状态 */
export function useShelfAlbumOps({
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
}: UseShelfAlbumOpsParams) {
  const [albumEditor, setAlbumEditor] = useState<AlbumEditor | null>(null)
  const [albumTitleDraft, setAlbumTitleDraft] = useState('')
  /** 删除专辑确认目标；null 表示未打开 */
  const [albumDeleteTarget, setAlbumDeleteTarget] = useState<CustomAlbum | null>(null)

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
    [setActiveAlbumId, exitSelection, setSortBy]
  )

  return {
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
  }
}
