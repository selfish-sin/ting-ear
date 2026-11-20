import { ipcMain } from 'electron'
import type { LogService } from '../services/log-service'
import type { Bookmark } from '../../src/global'
import { getDataDir } from './fileHandlers'
import { loadBookmarksFrom, persistBookmarksTo } from '../services/bookmark-file'

export function registerBookmarkHandlers(logService: LogService): void {
  // Save all bookmarks (replace)：失败必须返回可检查结果，否则渲染层会把没落盘的笔记当成已保存
  ipcMain.handle('bookmark:save', async (_event, bookmarks: Bookmark[]) => {
    const result = persistBookmarksTo(getDataDir(), bookmarks)
    if (!result.success) {
      logService.error('Bookmark', `保存书签失败: ${result.error}`)
    }
    return result
  })

  // Load all bookmarks
  ipcMain.handle('bookmark:load', async () => {
    return loadBookmarksFrom(getDataDir())
  })
}
