import { useCallback, useRef, useState } from 'react'
import { useBookStore } from '../../stores/bookStore'
import { resetBatchCancel, isBatchCancelled } from '../../utils/importCancel'
import type { BookData } from '../../global'

// 与 electron/ipc/fileHandlers.ts 中的 SUPPORTED_EXTENSIONS 保持一致
const SUPPORTED_EXTENSIONS = new Set(['epub', 'txt', 'pdf', 'docx', 'md', 'html', 'htm', 'mobi', 'azw', 'azw3', 'prc'])

interface UseShelfImportParams {
  /** 导入单文件；成功返回书籍，失败返回 null */
  onImportFile: (
    filePath: string,
    options?: { quiet?: boolean; holdLoading?: boolean }
  ) => Promise<BookData | null>
  activeAlbumId: string | null
  addItem: (albumId: string, item: { resourceType: 'book'; resourceId: string }) => Promise<boolean>
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 书架导入：选文件 / 拖拽（计数器防子元素 enter/leave 抖动）+ 串行批量导入 */
export function useShelfImport({ onImportFile, activeAlbumId, addItem, showToast }: UseShelfImportParams) {
  const [isDragOver, setIsDragOver] = useState(false)
  const [isFileDrag, setIsFileDrag] = useState(false)
  const dragCounter = useRef(0)

  /** 串行导入一组文件；在专辑内则自动加入当前专辑 */
  const importPaths = useCallback(
    async (filePaths: string[]) => {
      if (filePaths.length === 0) return
      const batch = filePaths.length > 1
      if (batch) showToast('info', `正在导入 ${filePaths.length} 个文件…`)

      resetBatchCancel()
      let ok = 0
      for (let i = 0; i < filePaths.length; i++) {
        if (batch) {
          useBookStore.getState().setLoading(true, `正在导入 ${i + 1}/${filePaths.length}…`)
        }
        const book = await onImportFile(filePaths[i], {
          quiet: batch,
          // 批量时中间几本保持遮罩，最后一本再由 handleImportFile 关闭
          holdLoading: batch && i < filePaths.length - 1
        })
        if (book) {
          ok++
          if (activeAlbumId) {
            await addItem(activeAlbumId, { resourceType: 'book', resourceId: book.id })
          }
        }
        // 用户点了取消：当前文件已由 handleImportFile 中断，剩余文件不再导入
        if (isBatchCancelled()) break
      }

      if (batch) {
        if (isBatchCancelled()) {
          showToast('info', `已取消：完成 ${ok}/${filePaths.length}`)
        } else {
          showToast(
            ok === filePaths.length ? 'success' : ok > 0 ? 'warning' : 'error',
            `批量导入完成：成功 ${ok}/${filePaths.length}` +
              (activeAlbumId && ok > 0 ? '（已加入当前专辑）' : '')
          )
        }
      }
    },
    [onImportFile, activeAlbumId, addItem, showToast]
  )

  const handleSelectFile = useCallback(async () => {
    const filePaths = await window.api?.selectFile()
    if (!filePaths || filePaths.length === 0) return
    await importPaths(filePaths)
  }, [importPaths])

  const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types || []).includes('Files')

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!hasFiles(e.dataTransfer)) return
    dragCounter.current += 1
    setIsFileDrag(true)
    setIsDragOver(true)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (hasFiles(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy'
    }
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current = Math.max(0, dragCounter.current - 1)
    if (dragCounter.current === 0) {
      setIsDragOver(false)
      setIsFileDrag(false)
    }
  }, [])

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current = 0
      setIsDragOver(false)
      setIsFileDrag(false)

      const dt = e.dataTransfer
      if (!dt) return
      const items = Array.from(dt.files)
      if (items.length === 0) return

      const supported: string[] = []
      const unsupported: string[] = []
      for (const f of items) {
        const path = (f as unknown as { path?: string }).path
        if (!path) continue
        const ext = path.split('.').pop()?.toLowerCase()
        if (ext && SUPPORTED_EXTENSIONS.has(ext)) supported.push(path)
        else unsupported.push(path.split(/[\\/]/).pop() || path)
      }

      if (unsupported.length > 0) {
        showToast(
          'warning',
          `已跳过 ${unsupported.length} 个不支持的文件（仅支持 EPUB / TXT / PDF / DOCX / MD / HTML / MOBI）`
        )
      }
      await importPaths(supported)
    },
    [importPaths, showToast]
  )

  return {
    isDragOver,
    isFileDrag,
    importPaths,
    handleSelectFile,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop
  }
}
