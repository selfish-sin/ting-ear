import { ipcMain, dialog, BrowserWindow, app } from 'electron'
import { join } from 'path'
import type { LogService } from '../services/log-service'
import type { LibraryStorage } from '../services/library-storage'
import type { BookTaskService } from '../services/book-task-service'
import { formatFullTime } from '../../src/utils/timeFormat'

interface ProofreadHandlersDeps {
  libraryStorage: LibraryStorage
  bookTasks: BookTaskService
  logService: LogService
}

/** 文件对话框留在主进程；全文处理由后台同书队列消费最新版本。 */
export function registerProofreadHandlers({ libraryStorage, bookTasks, logService }: ProofreadHandlersDeps): void {
  const failure = (operation: string, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error)
    logService.error('Parser', `${operation}失败：${reason}`)
    return { success: false, error: reason }
  }

  ipcMain.handle('file:exportProofread', async (_event, bookId: string) => {
    try {
      const entry = libraryStorage.getBookContext(bookId).entry
      if (!entry) return { success: false, error: '书籍不存在' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const safeTitle = entry.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
      const result = await dialog.showSaveDialog(win, {
        title: '导出校对稿',
        defaultPath: join(app.getPath('downloads') || app.getPath('home'), `${safeTitle}_校对稿_${formatFullTime(new Date()).replace(/[: ]/g, '-')}.txt`),
        filters: [{ name: '文本文件', extensions: ['txt'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, error: '已取消' }
      const exported = await bookTasks.exportProofread(bookId, result.filePath)
      logService.info('Parser', `导出校对稿：《${exported.title}》 → ${result.filePath}（${exported.sentenceCount} 句）`)
      return { success: true, filePath: result.filePath }
    } catch (error) { return failure('导出校对稿', error) }
  })

  ipcMain.handle('file:exportProofreadPreview', async (_event, bookId: string) => {
    try { return { success: true, ...await bookTasks.previewProofreadExport(bookId) } }
    catch (error) { return failure('预览导出校对稿', error) }
  })

  const pickProofreadFile = async (win: BrowserWindow): Promise<string | null> => {
    const open = await dialog.showOpenDialog(win, {
      title: '导入校对稿', properties: ['openFile'],
      filters: [{ name: '文本文件', extensions: ['txt', 'md'] }]
    })
    return open.canceled ? null : open.filePaths[0] || null
  }

  ipcMain.handle('file:proofreadPreview', async (_event, bookId: string) => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const filePath = await pickProofreadFile(win)
      if (!filePath) return { success: false, canceled: true }
      return { success: true, canceled: false, filePath, ...await bookTasks.previewProofread(bookId, filePath) }
    } catch (error) { return failure('预览校对稿', error) }
  })

  ipcMain.handle('file:importProofread', async (_event, bookId: string, filePath?: string) => {
    try {
      let path = filePath
      if (!path) {
        const win = BrowserWindow.getFocusedWindow()
        if (!win) return { success: false, error: '无活动窗口' }
        path = await pickProofreadFile(win) || undefined
      }
      if (!path) return { success: false, error: '已取消' }
      const { book, stats } = await bookTasks.importProofread(bookId, path)
      logService.info('Parser', `导入校对稿：《${book.title}》(${stats.oldCount}句 → ${stats.newCount}句)`)
      return { success: true, book, stats }
    } catch (error) { return failure('导入校对稿', error) }
  })
}
