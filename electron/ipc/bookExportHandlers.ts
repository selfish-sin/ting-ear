import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { BookTaskService } from '../services/book-task-service'
import type { LogService } from '../services/log-service'
import {
  buildBookExport,
  isBookExportFormatChoice,
  sanitizeExportFileName,
  type BookExportFormat,
  type BookExportFormatChoice
} from '../services/book-export'

interface BookExportHandlerDeps {
  bookTasks: BookTaskService
  logService: LogService
}

const FORMAT_FILTERS: Record<BookExportFormat, Electron.FileFilter> = {
  markdown: { name: 'Markdown', extensions: ['md'] },
  txt: { name: '文本文件', extensions: ['txt'] },
  html: { name: 'HTML', extensions: ['html'] },
  epub: { name: 'EPUB', extensions: ['epub'] }
}

function normalizeChoice(value: unknown): BookExportFormatChoice {
  return isBookExportFormatChoice(value) ? value : 'auto'
}

/** 批量导出时同名文件追加序号，绝不覆盖已有文件 */
function uniqueFilePath(dir: string, base: string, extension: string): string {
  let candidate = join(dir, `${base}.${extension}`)
  let suffix = 2
  while (existsSync(candidate)) {
    candidate = join(dir, `${base} (${suffix}).${extension}`)
    suffix += 1
  }
  return candidate
}

export function registerBookExportHandlers({ bookTasks, logService }: BookExportHandlerDeps): void {
  ipcMain.handle('file:exportBook', async (_event, bookId: string, format?: unknown) => {
    try {
      const choice = normalizeChoice(format)
      const book = await bookTasks.load(String(bookId || ''))
      if (!book) return { success: false, error: '书籍不存在' }
      if (!book.sentences?.length) return { success: false, error: '该书无正文内容' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }

      const payload = buildBookExport(book, choice)
      const safeTitle = sanitizeExportFileName(book.title, '未命名')
      const result = await dialog.showSaveDialog(win, {
        title: '导出书籍',
        defaultPath: join(app.getPath('downloads') || app.getPath('home'), `${safeTitle}.${payload.extension}`),
        filters: [FORMAT_FILTERS[payload.format], { name: '所有文件', extensions: ['*'] }]
      })
      if (result.canceled || !result.filePath) {
        return { success: false, canceled: true, error: '已取消' }
      }

      writeFileSync(result.filePath, payload.buffer)
      logService.info(
        'Export',
        `导出书籍：《${book.title}》(${payload.format}) → ${result.filePath}（${payload.buffer.length} 字节）`
      )
      return { success: true, filePath: result.filePath, format: payload.format }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('Export', `导出书籍失败：${message}`)
      return { success: false, error: message }
    }
  })

  ipcMain.handle('file:exportBooks', async (_event, bookIds: unknown, format?: unknown) => {
    const empty = { exported: 0, failed: 0, results: [] as unknown[] }
    try {
      const ids = Array.isArray(bookIds) ? bookIds.map((id) => String(id)).filter(Boolean) : []
      if (ids.length === 0) return { success: false, ...empty, error: '未选择书籍' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, ...empty, error: '无活动窗口' }
      const picked = await dialog.showOpenDialog(win, {
        title: '选择导出目录',
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) {
        return { success: false, canceled: true, ...empty, error: '已取消' }
      }
      const dir = picked.filePaths[0]
      const choice = normalizeChoice(format)
      const results: Array<{ bookId: string; title: string; ok: boolean; filePath?: string; error?: string }> = []

      for (const id of ids) {
        try {
          const book = await bookTasks.load(id)
          if (!book) throw new Error('书籍不存在')
          if (!book.sentences?.length) throw new Error('该书无正文内容')
          const payload = buildBookExport(book, choice)
          const base = sanitizeExportFileName(book.title, '未命名')
          const filePath = uniqueFilePath(dir, base, payload.extension)
          writeFileSync(filePath, payload.buffer)
          results.push({ bookId: id, title: book.title, ok: true, filePath })
          logService.info('Export', `批量导出书籍：《${book.title}》(${payload.format}) → ${filePath}`)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          results.push({ bookId: id, title: '', ok: false, error: message })
          logService.error('Export', `批量导出书籍失败：${id} ${message}`)
        }
      }

      const exported = results.filter((item) => item.ok).length
      const failed = results.length - exported
      return { success: failed === 0, exported, failed, dir, results }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('Export', `批量导出书籍失败：${message}`)
      return { success: false, ...empty, error: message }
    }
  })
}
