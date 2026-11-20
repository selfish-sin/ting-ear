import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  AUDIO_CACHE_DIRS,
  AUDIO_CACHE_PREFIX,
  DATA_DIR_CLEAR_DIRS,
  DATA_DIR_JSON_FILES,
  type ClearDataResult,
  type DataDirJsonFile
} from '../../src/dataScope'

/**
 * 数据目录维护（不依赖 electron，便于用真实临时目录做删除范围回归）。
 * 每项独立 try/catch：单项失败要能被界面看见，而不是整体静默成功。
 */

function emptyJsonFile(dataDir: string, entry: DataDirJsonFile, result: ClearDataResult): void {
  const filePath = join(dataDir, entry.name)
  if (!existsSync(filePath)) return
  if (entry.empty === 'delete') {
    try {
      rmSync(filePath, { force: true })
      result.removed.push(entry.name)
    } catch (error) {
      result.failed.push({ path: entry.name, error: String(error) })
    }
    return
  }
  try {
    // 先写空内容：Windows 下文件被占用时删不掉，但通常还能截断
    writeFileSync(filePath, entry.empty, 'utf-8')
    result.removed.push(entry.name)
  } catch {
    try {
      rmSync(filePath, { force: true })
      result.removed.push(entry.name)
    } catch (error) {
      result.failed.push({ path: entry.name, error: String(error) })
    }
  }
}

function removeDir(dataDir: string, name: string, result: ClearDataResult): void {
  const dirPath = join(dataDir, name)
  if (!existsSync(dirPath)) return
  try {
    rmSync(dirPath, { recursive: true, force: true })
    result.removed.push(`${name}/`)
  } catch (error) {
    result.failed.push({ path: `${name}/`, error: String(error) })
  }
}

/** 引擎合成缓存（edge_cache 与 cache_<engineId>） */
export function clearAudioCaches(dataDir: string): ClearDataResult {
  const result: ClearDataResult = { success: true, removed: [], failed: [] }
  for (const name of AUDIO_CACHE_DIRS) removeDir(dataDir, name, result)
  try {
    for (const name of readdirSync(dataDir)) {
      if (!name.startsWith(AUDIO_CACHE_PREFIX)) continue
      const dirPath = join(dataDir, name)
      if (!statSync(dirPath).isDirectory()) continue
      removeDir(dataDir, name, result)
    }
  } catch (error) {
    result.failed.push({ path: AUDIO_CACHE_PREFIX + '*', error: String(error) })
  }
  result.success = result.failed.length === 0
  if (!result.success) result.error = result.failed.map((f) => f.path).join('、')
  return result
}

/**
 * 删除全部：书库、历史、笔记、AI 对话、大纲、向量库、图索引、转写、记忆、音频缓存。
 * 不使用旧版「只清一部分」的清单——新增数据类别请加到 src/dataScope.ts。
 */
export function clearAllData(dataDir: string): ClearDataResult {
  const result: ClearDataResult = { success: true, removed: [], failed: [] }
  if (!existsSync(dataDir)) return result
  for (const entry of DATA_DIR_JSON_FILES) emptyJsonFile(dataDir, entry, result)
  for (const name of DATA_DIR_CLEAR_DIRS) removeDir(dataDir, name, result)
  const audio = clearAudioCaches(dataDir)
  result.removed.push(...audio.removed)
  result.failed.push(...audio.failed)
  result.success = result.failed.length === 0
  if (!result.success) {
    result.error = `以下内容未能删除：${result.failed.map((f) => f.path).join('、')}`
  }
  return result
}

/** 清空指定的顶层 JSON 文件（history/logs/bookmarks 等） */
export function clearJsonFiles(dataDir: string, names: readonly string[]): ClearDataResult {
  const result: ClearDataResult = { success: true, removed: [], failed: [] }
  for (const name of names) {
    const entry = DATA_DIR_JSON_FILES.find((f) => f.name === name)
    if (entry) emptyJsonFile(dataDir, entry, result)
  }
  result.success = result.failed.length === 0
  if (!result.success) result.error = `以下内容未能删除：${result.failed.map((f) => f.path).join('、')}`
  return result
}

/** 只清书架（书、封面、阅读进度、书籍文件） */
export function clearLibraryData(dataDir: string): ClearDataResult {
  const result: ClearDataResult = { success: true, removed: [], failed: [] }
  for (const name of ['books.json', 'progress.json']) {
    const entry = DATA_DIR_JSON_FILES.find((f) => f.name === name)
    if (entry) emptyJsonFile(dataDir, entry, result)
  }
  removeDir(dataDir, 'library', result)
  removeDir(dataDir, 'covers', result)
  result.success = result.failed.length === 0
  if (!result.success) result.error = `以下内容未能删除：${result.failed.map((f) => f.path).join('、')}`
  return result
}
