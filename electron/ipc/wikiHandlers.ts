import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type {
  WikiExportResult,
  WikiOpError,
  WikiSyncSnapshot,
  WikiTestResult
} from '../../src/global'
import { DEFAULT_WIKI_SETTINGS } from '../../src/wikiSettings'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import { testWikiConnection } from '../services/wiki/wiki-bridge'
import { WikiExportService } from '../services/wiki/wiki-export-service'
import { WikiSyncStore } from '../services/wiki/wiki-sync-store'
import { getBookTaskService, getDataDir } from './fileHandlers'

function logWiki(logService: LogService, level: 'info' | 'warn' | 'error', message: string, detail?: string) {
  if (level === 'info') logService.info('Wiki', message)
  else logService[level]('Wiki', message, detail)
}

export function registerWikiHandlers(settingsService: SettingsService, logService: LogService): void {
  const getWikiSettings = () => settingsService.get().wiki ?? DEFAULT_WIKI_SETTINGS
  const syncStore = new WikiSyncStore(getDataDir, (level, message, detail) => logWiki(logService, level, message, detail))
  const exporter = new WikiExportService({
    getSettings: getWikiSettings,
    loadBook: async (bookId) => {
      const tasks = getBookTaskService()
      if (!tasks) return null
      return tasks.load(bookId)
    },
    syncStore,
    emit: (progress) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('wiki:export-progress', progress)
      }
    },
    log: (level, message, detail) => logWiki(logService, level, message, detail),
    appVersion: app.getVersion()
  })

  ipcMain.handle('wiki:test', async (_event, override): Promise<WikiTestResult> => {
    const result = await testWikiConnection(getWikiSettings(), override || undefined)
    if (result.ok) logService.info('Wiki', '连接测试通过')
    else logWiki(logService, 'warn', `连接测试失败：${result.code}`, result.error)
    return result
  })

  ipcMain.handle('wiki:selectProjectRoot', async () => {
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return { success: false, error: '无活动窗口' }
    const result = await dialog.showOpenDialog(win, {
      title: '选择 LLM Wiki 项目根目录',
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '取消选择' }
    }
    return { success: true, path: result.filePaths[0] }
  })

  ipcMain.handle('wiki:previewExport', async (_event, bookId: string) => {
    return exporter.preview(bookId)
  })

  ipcMain.handle('wiki:exportBook', async (_event, request): Promise<WikiExportResult | WikiOpError> => {
    const result = await exporter.exportBook({
      bookId: String(request?.bookId || ''),
      chapterKeys: Array.isArray(request?.chapterKeys) ? request.chapterKeys.map(String) : undefined,
      force: Boolean(request?.force)
    })
    if (result.ok) {
      logService.info(
        'Wiki',
        `导出完成：${result.exported} 成功 / ${result.skipped} 跳过 / ${result.failed} 失败（${result.status}）`
      )
    } else {
      logWiki(logService, 'warn', `导出未开始：${result.code}`, result.error)
    }
    return result
  })

  ipcMain.handle('wiki:cancelExport', async (_event, bookId: string) => {
    exporter.cancel(String(bookId || ''))
    return { ok: true }
  })

  ipcMain.handle('wiki:getSync', async (_event, bookId?: string): Promise<WikiSyncSnapshot | WikiOpError> => {
    const settings = getWikiSettings()
    if (!settings.projectRoot) {
      return { ok: true, projectRoot: '', books: [], warning: '尚未配置 Wiki 项目目录' }
    }
    const loaded = syncStore.load(settings.projectRoot)
    const books = Object.values(loaded.file.books)
      .filter((record) => (bookId ? record.bookId === bookId : true))
      .sort((a, b) => (a.exportedAt < b.exportedAt ? 1 : -1))
    return {
      ok: true,
      projectRoot: settings.projectRoot,
      books,
      warning: loaded.warning
    }
  })
}
