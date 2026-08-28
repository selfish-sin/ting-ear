import { ipcMain } from 'electron'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs'
import { join } from 'path'
import type { LogService } from '../services/log-service'
import type { Bookmark } from '../../src/global'
import { getDataDir } from './fileHandlers'

function getBookmarksFile(): string {
  return join(getDataDir(), 'bookmarks.json')
}

function loadBookmarks(): Bookmark[] {
  try {
    if (existsSync(getBookmarksFile())) {
      return JSON.parse(readFileSync(getBookmarksFile(), 'utf-8'))
    }
  } catch {
    // corrupted
  }
  return []
}

function saveBookmarks(bookmarks: Bookmark[]): void {
  const filePath = getBookmarksFile()
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(bookmarks, null, 2), 'utf-8')
  renameSync(tmpPath, filePath)
}

export function registerBookmarkHandlers(logService: LogService): void {
  // Save all bookmarks (replace)
  ipcMain.handle('bookmark:save', async (_event, bookmarks: Bookmark[]) => {
    try {
      saveBookmarks(bookmarks)
    } catch (error) {
      logService.error('Bookmark', `保存书签失败: ${String(error)}`)
    }
  })

  // Load all bookmarks
  ipcMain.handle('bookmark:load', async () => {
    return loadBookmarks()
  })
}
