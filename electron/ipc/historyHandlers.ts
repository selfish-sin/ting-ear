import { ipcMain } from 'electron'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'fs'
import { join } from 'path'
import { v4 as uuidv4 } from 'uuid'
import type { LogService } from '../services/log-service'
import type { HistoryEntry } from '../../src/global'
import { getDataDir } from './fileHandlers'

const MAX_HISTORY_ENTRIES = 2000

/** 内存缓存：避免每次 IPC 调用都读盘 */
let historyCache: HistoryEntry[] | null = null

function getHistoryFile(): string {
  return join(getDataDir(), 'history.json')
}

function loadHistory(): HistoryEntry[] {
  if (historyCache !== null) return historyCache
  try {
    if (existsSync(getHistoryFile())) {
      historyCache = JSON.parse(readFileSync(getHistoryFile(), 'utf-8'))
      return historyCache!
    }
  } catch {
    // corrupted
  }
  historyCache = []
  return historyCache
}

function saveHistory(history: HistoryEntry[]): void {
  // Trim to max entries
  if (history.length > MAX_HISTORY_ENTRIES) {
    history = history.slice(history.length - MAX_HISTORY_ENTRIES)
  }
  historyCache = history
  const filePath = getHistoryFile()
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(history, null, 2), 'utf-8')
  renameSync(tmpPath, filePath)
}

export function registerHistoryHandlers(logService: LogService): void {
  // Save a single history entry
  ipcMain.handle('history:save', async (_event, entry: Omit<HistoryEntry, 'id'>) => {
    try {
      const history = loadHistory()
      const newEntry: HistoryEntry = { ...entry, id: uuidv4() }
      history.push(newEntry)
      saveHistory(history)
      logService.debug('History', `保存历史: ${entry.bookTitle} 第${entry.startSentenceIndex}句`)
      return { success: true, entry: newEntry }
    } catch (error) {
      logService.error('History', `保存历史失败: ${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // Load all history
  ipcMain.handle('history:load', async () => {
    return loadHistory()
  })

  // Delete a single history entry
  ipcMain.handle('history:delete', async (_event, id: string) => {
    try {
      const history = loadHistory()
      const next = history.filter((h) => h.id !== id)
      if (next.length !== history.length) {
        saveHistory(next)
        logService.debug('History', `删除历史条目: ${id}`)
      }
      return { success: true }
    } catch (error) {
      logService.error('History', `删除历史条目失败: ${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // Clear all history
  ipcMain.handle('history:clear', async () => {
    try {
      saveHistory([])
      logService.info('History', '用户清空了历史记录')
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })
}
