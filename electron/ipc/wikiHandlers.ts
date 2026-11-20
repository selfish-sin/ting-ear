import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type {
  WikiExportResult,
  WikiOpError,
  WikiProjectOption,
  WikiSyncSnapshot,
  WikiTestResult
} from '../../src/global'
import { DEFAULT_WIKI_SETTINGS } from '../../src/wikiSettings'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import { listWikiProjects, testWikiConnection } from '../services/wiki/wiki-bridge'
import { WikiExportService } from '../services/wiki/wiki-export-service'
import { WikiSyncStore } from '../services/wiki/wiki-sync-store'
import { getBookTaskService, getDataDir } from './fileHandlers'

function logWiki(logService: LogService, level: 'info' | 'warn' | 'error', message: string, detail?: string) {
  if (level === 'info') logService.info('Wiki', message)
  else logService[level]('Wiki', message, detail)
}

/** API 不可用时（如未配 token），直接读本机 LLM Wiki 配置里的项目列表 */
function readLocalWikiProjects(): WikiProjectOption[] {
  const stateFile = join(app.getPath('appData'), 'com.llmwiki.app', 'app-state.json')
  if (!existsSync(stateFile)) return []
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf-8')) as {
      projectRegistry?: Record<string, { id?: string; name?: string; path?: string }>
      recentProjects?: Array<{ id?: string; name?: string; path?: string }>
    }
    const merged = new Map<string, WikiProjectOption>()
    for (const item of Object.values(parsed.projectRegistry || {})) {
      if (!item?.path) continue
      if (!item.id) continue
      merged.set(item.path, { id: item.id, name: item.name || item.path, path: item.path })
    }
    for (const item of parsed.recentProjects || []) {
      if (!item?.path || !item.id) continue
      if (!merged.has(item.path)) {
        merged.set(item.path, { id: item.id, name: item.name || item.path, path: item.path })
      }
    }
    return Array.from(merged.values())
  } catch {
    return []
  }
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

  ipcMain.handle('wiki:listProjects', async (_event, override) => {
    const remote = await listWikiProjects(getWikiSettings(), override || undefined)
    if (remote.ok && remote.projects.length > 0) {
      return { ok: true as const, projects: remote.projects, source: 'api' as const }
    }
    const local = readLocalWikiProjects()
    if (local.length > 0) {
      return {
        ok: true as const,
        projects: local,
        source: 'local' as const,
        warning: remote.ok ? undefined : remote.error
      }
    }
    return remote
  })

  ipcMain.handle('wiki:selectProjectRoot', async (_event, defaultPath?: string) => {
    try {
      const win =
        BrowserWindow.getFocusedWindow() ||
        BrowserWindow.getAllWindows().find((item) => !item.isDestroyed() && item.isVisible()) ||
        BrowserWindow.getAllWindows()[0]
      if (win && !win.isDestroyed()) win.focus()
      const options: Electron.OpenDialogOptions = {
        title: '选择 LLM Wiki 项目根目录',
        buttonLabel: '使用此文件夹',
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : undefined
      }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: '取消选择' }
      }
      logService.info('Wiki', `已选择项目目录：${result.filePaths[0]}`)
      return { success: true, path: result.filePaths[0] }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logWiki(logService, 'error', '打开目录选择器失败', message)
      return { success: false, error: `无法打开目录选择器：${message}` }
    }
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
