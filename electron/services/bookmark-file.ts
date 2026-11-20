import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Bookmark } from '../../src/global'

/**
 * bookmarks.json 读写（不依赖 electron，便于用真实文件系统注入写盘失败做回归）。
 * 成功/失败必须由返回值表达：渲染层靠它决定是否提示「已保存」。
 */
export function getBookmarksFilePath(dataDir: string): string {
  return join(dataDir, 'bookmarks.json')
}

export function loadBookmarksFrom(dataDir: string): Bookmark[] {
  try {
    const filePath = getBookmarksFilePath(dataDir)
    if (existsSync(filePath)) {
      return JSON.parse(readFileSync(filePath, 'utf-8')) as Bookmark[]
    }
  } catch {
    // 损坏文件按空列表处理，不阻塞界面
  }
  return []
}

/** 原子写；失败抛出，由调用方转成可检查结果。 */
export function saveBookmarksTo(dataDir: string, bookmarks: Bookmark[]): void {
  const filePath = getBookmarksFilePath(dataDir)
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(bookmarks, null, 2), 'utf-8')
  renameSync(tmpPath, filePath)
}

export interface SaveBookmarksResult {
  success: boolean
  error?: string
}

/** IPC handler 的落盘出口：把异常转成 {success:false}，绝不静默吞掉。 */
export function persistBookmarksTo(
  dataDir: string,
  bookmarks: Bookmark[]
): SaveBookmarksResult {
  try {
    saveBookmarksTo(dataDir, bookmarks)
    return { success: true }
  } catch (error) {
    return { success: false, error: String(error) }
  }
}
