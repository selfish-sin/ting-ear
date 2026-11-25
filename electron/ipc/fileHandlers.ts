import { ipcMain, dialog, BrowserWindow, shell } from 'electron'
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, statSync, copyFileSync } from 'fs'
import { writeFile, rename, copyFile, stat as fsStat } from 'fs/promises'
import { join, resolve, isAbsolute, dirname } from 'path'
import { app } from 'electron'
import { prepareMobi } from '../services/parsers/mobiParser'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import type { EngineManager } from '../services/tts-engines/engine-manager'
import type { MemoryStore } from '../services/ai/memory-store'
import type { MemoryDreamQueue } from '../services/ai/memory-dream-queue'
import { migrateDataDir } from '../services/data-migration'
import {
  clearAllData,
  clearAudioCaches,
  clearJsonFiles,
  clearLibraryData
} from '../services/data-maintenance'
import type { ClearDataResult } from '../../src/dataScope'
import type { BookData, BookDeleteResult, Bookmark, CustomAlbum } from '../../src/global'
import type { BookPatch } from '../../src/global'
import { BookTaskService } from '../services/book-task-service'
import { validateAlbums } from '../../src/utils/albumUtils'
import { PRESET_BACKGROUNDS } from '../../src/backgroundPresets'
import { mergeAiSettings } from '../services/ai/ai-config'
import { NmemBridge } from '../services/ai/nmem-bridge'
import { IngestService } from '../services/ai/ingest-service'
import { IngestScheduler } from '../services/ai/ingest-scheduler'
import { LibraryStorage } from '../services/library-storage'
import { deleteVectors, invalidateVectorCache } from '../services/ai/vector-store'
import { invalidateAllAiHistoryCaches } from '../services/ai/ai-history'
import { atomicWriteFile } from '../utils/atomicWrite'
import { audioResultToBuffer } from '../utils/tts-audio-buffer'
import { buildNotesMarkdown } from '../utils/notesMarkdown'
import { isBookId, isSettingsPartial } from '../utils/ipcValidate'
import { registerProofreadHandlers } from './proofreadHandlers'
import { registerBookExportHandlers } from './bookExportHandlers'
import { buildWebSearchChannelBundle, parseWebSearchChannels } from '../../src/searchChannelBundle'
import { getCacheDir, getDataDir, getDefaultDataDir, setCustomDataDir } from '../utils/dataDir'

export { getCacheDir, getDataDir, getDefaultDataDir, setCustomDataDir }

/** 共享的知识库导入调度器实例（registerFileHandlers 时创建，供其它 handler 复用，统一去重入口） */
let ingestSchedulerInstance: IngestScheduler | null = null

/** 共享的书架存储实例（退出前 flush 进度用） */
let libraryStorageInstance: LibraryStorage | null = null
let bookTaskServiceInstance: BookTaskService | null = null

/** 导入取消标志（按 filePath）：file:import-cancel 写入，file:import 检查/finally 清理 */
const importCancelled = new Set<string>()
/** MOBI/AZW Calibre 转换的 AbortController（按 filePath）：取消时 abort 即 kill 子进程 */
const mobiAbortControllers = new Map<string, AbortController>()

export function getBookTaskService(): BookTaskService | null {
  return bookTaskServiceInstance
}

export async function drainBookTasksOnQuit(): Promise<void> {
  await bookTaskServiceInstance?.close()
}

/** 获取共享的 IngestScheduler（aiHandlers 等模块复用，避免再开一条无去重的裸上传线） */
export function getIngestScheduler(): IngestScheduler | null {
  return ingestSchedulerInstance
}

/** 获取共享的 LibraryStorage（kbHandlers 等模块复用） */
export function getLibraryStorage(): LibraryStorage | null {
  return libraryStorageInstance
}

/** 进程退出前同步落盘未写回的阅读进度（防抖窗口内的最后数据） */
export function flushLibraryProgressOnQuit(): void {
  libraryStorageInstance?.flushProgressSync()
}

/** 数据目录下的 backgrounds/ 绝对路径（已确保存在）。导出供测试。 */
export function getBackgroundsDirPath(): string {
  // 测试钩子：允许临时指定数据目录（与 resolveBackgroundDataUrl 一致）
  const base = process.env.TINGEAR_BG_TEST_DATADIR || getDataDir()
  const dir = join(base, 'backgrounds')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

/** 校验自定义背景图相对路径：必须是 backgrounds/ 下的非越界路径。 */
function isSafeBackgroundRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 256) return false
  if (isAbsolute(p) || /[a-zA-Z]:/.test(p) || p.includes('..')) return false
  return p.startsWith('backgrounds/')
}

/** 把背景图源解析为 data URL；文件缺失返回 null。纯函数，供 IPC 与测试复用。 */
export async function resolveBackgroundDataUrl(
  source: 'preset' | 'custom',
  key: string | null
): Promise<string | null> {
  try {
    let absPath: string | null = null
    if (source === 'preset') {
      const preset = PRESET_BACKGROUNDS.find((p) => p.id === key)
      if (!preset) return null
      let packaged = false
      try {
        packaged = app?.isPackaged === true
      } catch {
        packaged = false
      }
      absPath = packaged
        ? join(process.resourcesPath, 'backgrounds', preset.file)
        : join(__dirname, '../../resources/backgrounds', preset.file)
    } else {
      if (!key) return null
      // 校验自定义路径必须在 backgrounds/ 子树内，防越界读取任意文件
      if (!isSafeBackgroundRelPath(key)) return null
      // 测试钩子：允许临时指定数据目录
      const base = process.env.TINGEAR_BG_TEST_DATADIR || getDataDir()
      absPath = join(base, key)
    }
    if (!existsSync(absPath)) return null
    const buf = readFileSync(absPath)
    const ext = absPath.toLowerCase().endsWith('.png')
      ? 'png'
      : absPath.toLowerCase().endsWith('.webp')
        ? 'webp'
        : 'jpeg'
    return `data:image/${ext};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

function loadJsonFile<T>(filename: string, fallback: T): T {
  const filePath = join(getDataDir(), filename)
  try {
    if (existsSync(filePath)) {
      const data = readFileSync(filePath, 'utf-8')
      return JSON.parse(data)
    }
  } catch {
    // corrupted file
  }
  return fallback
}

async function saveJsonFile(filename: string, data: unknown, pretty = true): Promise<void> {
  const filePath = join(getDataDir(), filename)
  // 原子写入：先写同目录临时文件，再 rename 覆盖目标。
  // 写一半崩溃时目标文件保持完整，避免 books.json 被截断后书架变空。
  const tmpPath = `${filePath}.tmp`
  // books.json 可达数十 MB：紧凑序列化显著降低 stringify/写盘耗时与体积
  const payload =
    filename === 'books.json' || filename.endsWith('.book.json') || filename === 'library-index.json' || filename === 'progress.json'
      ? JSON.stringify(data)
      : pretty
        ? JSON.stringify(data, null, 2)
        : JSON.stringify(data)

  // 覆盖 books.json 前保留滚动备份（最多 3 份），防止再次空写/损坏丢书
  if (filename === 'books.json' && existsSync(filePath)) {
    try {
      const fileStat = await fsStat(filePath)
      if (fileStat.size > 10) {
        const bak1 = `${filePath}.bak`
        const bak2 = `${filePath}.bak.1`
        const bak3 = `${filePath}.bak.2`
        if (existsSync(bak2)) {
          try { await copyFile(bak2, bak3) } catch { /* ignore */ }
        }
        if (existsSync(bak1)) {
          try { await copyFile(bak1, bak2) } catch { /* ignore */ }
        }
        await copyFile(filePath, bak1)
      }
    } catch {
      /* 备份失败不阻断主写入 */
    }
  }

  await writeFile(tmpPath, payload, 'utf-8')
  await rename(tmpPath, filePath)
}

const SUPPORTED_EXTENSIONS = ['epub', 'txt', 'pdf', 'docx', 'md', 'html', 'htm', 'mobi', 'azw', 'azw3', 'prc']

export function registerFileHandlers(
  logService: LogService,
  settingsService: SettingsService,
  engineManager: EngineManager,
  memoryStore?: MemoryStore,
  dreamQueue?: MemoryDreamQueue
): void {
  const libraryStorage = new LibraryStorage(getDataDir)
  libraryStorageInstance = libraryStorage
  const bookTasks = new BookTaskService(libraryStorage, getDataDir())
  bookTaskServiceInstance = bookTasks
  const nmem = new NmemBridge(() => mergeAiSettings(settingsService.get().ai).nmem)
  const ingestService = new IngestService(nmem)

  // 手动同步按目标逐本加载，禁止筛选前 loadAll。
  ingestSchedulerInstance = new IngestScheduler(
    getDataDir,
    nmem,
    ingestService,
    (bookId) => bookTasks.load(bookId),
    (level, msg) => level === 'info' ? logService.info('AI', msg) : logService.error('AI', msg),
    // 轻量索引：reconcile 对账做「内容已变更」指纹对比，避免加载全部书全文
    () => libraryStorage.loadBookIndex()
  )
  const ingestScheduler = ingestSchedulerInstance

  // 知识库为纯手动同步：导入不自动上传、无定时探针。
  // 入口：书架右键/批量栏（kb:sync-books）、AI 面板「同步本书」（ai:nmem:ingest）、设置-知识库 tab。

  // === 知识库去重：删除同一本书的多余 source，确保每本只有一份 ===
  ipcMain.handle('ai:nmem:dedupe', async () => {
    try {
      const result = await ingestScheduler.dedupeSources()
      logService.info(
        'AI',
        `知识库去重: 扫描 ${result.scanned} 个源，${result.groups} 本，删除 ${result.removed} 个重复，保留 ${result.kept} 本`
      )
      return { success: true, ...result }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('AI', `知识库去重失败: ${message}`)
      return { success: false, error: message }
    }
  })

  // === Open file dialog ===
  ipcMain.handle('file:select', async (): Promise<string[] | null> => {
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return null

    const result = await dialog.showOpenDialog(win, {
      title: '选择书籍文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '电子书', extensions: SUPPORTED_EXTENSIONS },
        { name: 'EPUB', extensions: ['epub'] },
        { name: 'TXT', extensions: ['txt'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: 'DOCX', extensions: ['docx'] },
        { name: 'Markdown', extensions: ['md'] },
        { name: 'HTML', extensions: ['html', 'htm'] },
        { name: 'MOBI/Kindle', extensions: ['mobi', 'azw', 'azw3', 'prc'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })

    if (result.canceled) return null
    return result.filePaths
  })

  // === Cancel an in-flight import ===
  ipcMain.handle('file:import-cancel', (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return { ok: false }
    importCancelled.add(filePath)
    mobiAbortControllers.get(filePath)?.abort()
    bookTasks.cancelImport(filePath)
    return { ok: true }
  })

  // === Import a book file ===
  ipcMain.handle('file:import', async (event, filePath: string) => {
    const ext = filePath.split('.').pop()?.toLowerCase()
    if (!ext || !SUPPORTED_EXTENSIONS.includes(ext)) {
      return {
        success: false,
        error: '不支持该格式，请使用 EPUB / TXT / PDF / DOCX / MD / HTML / MOBI 文件'
      }
    }

    const emitProgress = (phase: string, detail?: string) => {
      if (phase === 'warning') logService.warn('Parser', detail || '书籍导入警告')
      if (!event.sender.isDestroyed()) {
        event.sender.send('file:import-progress', { filePath, phase, detail, format: ext })
      }
    }

    let converted: Awaited<ReturnType<typeof prepareMobi>> | undefined
    try {
      if (['mobi', 'azw', 'azw3', 'prc'].includes(ext)) {
        emitProgress('parsing', '正在调用 Calibre 转换…')
        const ac = new AbortController()
        mobiAbortControllers.set(filePath, ac)
        converted = await prepareMobi(filePath, ac.signal)
      }
      // 取消可能在 Calibre 转换期间到达（abort 已 kill 子进程）；进 worker 前再挡一次
      if (importCancelled.has(filePath)) {
        return { success: false, cancelled: true, error: '导入已取消' }
      }
      const imported = await bookTasks.importFile(filePath, ext, settingsService.getCleanRules(), converted?.epubPath, emitProgress)
      const bookToSave = imported.book
      const title = bookToSave.title
      const sentences = bookToSave.sentences
      logService.info(
        'Parser',
        `成功导入书籍：《${title}》(${ext}, ${sentences.length}句, ${bookToSave.chapters.length}章)`
      )

      // 知识库纯手动同步：导入后不再自动 ingest，由用户在书架/知识库 tab 显式触发
      emitProgress('done', `导入完成：${sentences.length} 句`)
      // PDF 仅文字层：句数极少时提示可能是扫描件
      const warning =
        ext === 'pdf' && sentences.length < 20
          ? 'PDF 仅支持文字层。若内容很少或乱码，可能是扫描版，请先 OCR 或改用 EPUB/TXT'
          : ext === 'pdf'
            ? '提示：PDF 仅提取文字层，扫描版图片页不会识别'
            : undefined
      return { success: true, book: bookToSave, warning }
    } catch (error: unknown) {
      // 取消引发的错误（worker 检查点抛出 / Calibre abort）统一归一为 cancelled，不走 error 日志
      if (importCancelled.has(filePath)) {
        return { success: false, cancelled: true, error: '导入已取消' }
      }
      const errMsg = error instanceof Error ? error.message : String(error)
      logService.error('Parser', `导入失败: ${errMsg}`, errMsg)
      return { success: false, error: `解析失败：${errMsg}` }
    } finally {
      converted?.cleanup()
      mobiAbortControllers.delete(filePath)
      importCancelled.delete(filePath)
      bookTasks.clearCancelImport(filePath)
    }
  })

  // === Save all books（分片：进度小文件 + 按需写单书） ===
  ipcMain.handle('file:saveProgress', async (_event, data: unknown) => {
    try {
      if (!Array.isArray(data)) {
        return { success: false, error: '书架数据无效' }
      }
      // 致命保护：禁止用空数组覆盖已有非空书架
      if (data.length === 0 && libraryStorage.hasNonEmptyLibrary()) {
        logService.error('Storage', '拒绝用空数组覆盖非空书架（分片库保护）')
        return { success: false, error: '拒绝清空书架：空数组覆盖保护' }
      }
      // 轻量结构校验：确保每本书至少有 id 和 sentences（渲染层已规范化过）
      const validBooks = data.filter(
        (b: unknown): b is BookData =>
          typeof b === 'object' && b !== null && typeof (b as BookData).id === 'string' && Array.isArray((b as BookData).sentences)
      )
      if (validBooks.length !== data.length) throw new Error('书架包含无效书籍，整次保存已拒绝')
      // 跳过 normalizeBookCollection：渲染层 persistBooks 传入的数据已规范化
      const result = libraryStorage.saveLibrary(validBooks, true)
      logService.info(
        'Storage',
        `书架已保存：${validBooks.length} 本（重写 ${result.writtenBooks}，跳过 ${result.skippedBooks}）`
      )
      return { success: true }
    } catch (error) {
      logService.error('Storage', `保存进度失败: ${String(error)}`)
      return { success: false, error: '保存书架数据失败' }
    }
  })

  // === 仅保存进度（轻量：只收 progress 字段，合并写入 progress.json，不碰单书全文） ===
  ipcMain.handle('file:saveProgressOnly', async (_event, data: unknown) => {
    try {
      if (!Array.isArray(data)) {
        return { success: false, error: '进度数据无效' }
      }
      const records = data
        .filter(
          (item): item is {
            id: string
            currentSentenceIndex?: number
            currentChapterIndex?: number
            progressPercent?: number
            lastReadAt?: string
            isCompleted?: boolean
            timeMap?: number[]
          } =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { id?: unknown }).id === 'string' &&
            (item as { id: string }).id.trim().length > 0
        )
        .map((item) => ({
          id: item.id.trim(),
          currentSentenceIndex: item.currentSentenceIndex,
          currentChapterIndex: item.currentChapterIndex,
          progressPercent: item.progressPercent,
          lastReadAt: item.lastReadAt,
          isCompleted: item.isCompleted,
          timeMap: Array.isArray(item.timeMap) ? item.timeMap : undefined
        }))
      if (records.length === 0) {
        return { success: false, error: '进度数据无效' }
      }
      libraryStorage.mergeBooksProgress(records)
      return { success: true }
    } catch (error) {
      logService.error('Storage', `保存进度失败: ${String(error)}`)
      return { success: false, error: '保存进度失败' }
    }
  })

  // === 轻量书架：只读 index+progress，不碰单书文件（启动加速） ===
  ipcMain.handle('file:loadShelf', async () => {
    try {
      const shelf = libraryStorage.loadShelf()
      logService.info('Storage', `已加载书架元数据 ${shelf.length} 本（轻量模式）`)
      return shelf
    } catch (error) {
      logService.error('Storage', `加载书架元数据失败: ${String(error)}`)
      return []
    }
  })

  // === 按需加载单本书完整数据 ===
  ipcMain.handle('file:loadBookData', async (_event, bookId: string) => {
    if (!isBookId(bookId)) return null
    try {
      const book = await bookTasks.load(bookId)
      if (!book) {
        logService.error('Storage', `加载书籍失败: ${bookId}`)
        return null
      }
      logService.info('Storage', `已加载书籍: ${book.title}`)
      return book
    } catch (error) {
      logService.error('Storage', `加载书籍失败 ${bookId}: ${String(error)}`)
      throw error
    }
  })

  ipcMain.handle('book:save', async (_event, book: BookData) => {
    try {
      await bookTasks.save(book)
      return { success: true }
    } catch (error) {
      logService.error('Storage', `保存书籍失败：${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('book:patch', async (_event, bookId: string, patch: BookPatch) => {
    try {
      await bookTasks.patch(bookId, patch)
      return { success: true }
    } catch (error) {
      logService.error('Storage', `修改书籍失败：${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // === Save and load custom albums ===
  ipcMain.handle('album:save', async (_event, data: unknown) => {
    try {
      const albums = validateAlbums(data)
      await saveJsonFile('albums.json', albums)
      return { success: true }
    } catch (error) {
      logService.error('Storage', `保存专辑失败: ${String(error)}`)
      return { success: false, error: '专辑数据无效，保存失败' }
    }
  })

  ipcMain.handle('album:load', async (): Promise<CustomAlbum[]> => {
    try {
      return validateAlbums(loadJsonFile<unknown>('albums.json', []))
    } catch (error) {
      logService.warn('Storage', `读取专辑失败，已使用空列表: ${String(error)}`)
      return []
    }
  })

  // === Save settings ===
  ipcMain.handle('file:saveSettings', async (_event, settings: unknown) => {
    try {
      if (!isSettingsPartial(settings)) {
        return { success: false, error: '设置数据格式无效' }
      }
      const partial = settings
      await settingsService.save(partial)
      // 当前会话固定实际根，防止 progress/history 缓存与待写任务跨目录覆盖。
      // main 下次启动读取已保存的 dataDir；此处只保存配置。
      return { success: true }
    } catch (error) {
      logService.error('Storage', `保存设置失败: ${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // === Load settings ===
  ipcMain.handle('file:loadSettings', async () => {
    return settingsService.get()
  })

  // === 设置导出/导入（换机迁移；不含数据目录切换） ===
  ipcMain.handle('settings:export', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const bundle = settingsService.exportBundle()
      const result = await dialog.showSaveDialog(win, {
        title: '导出设置',
        defaultPath: `ting-ear-settings-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, error: '已取消' }
      atomicWriteFile(result.filePath, JSON.stringify(bundle, null, 2))
      logService.info('Storage', `设置已导出: ${result.filePath}`)
      return { success: true, filePath: result.filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('settings:import', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const open = await dialog.showOpenDialog(win, {
        title: '导入设置',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (open.canceled || !open.filePaths[0]) return { success: false, error: '已取消' }
      const raw = JSON.parse(readFileSync(open.filePaths[0], 'utf-8'))
      const result = await settingsService.importBundle(raw)
      if (result.success) {
        logService.info('Storage', `设置已导入: ${open.filePaths[0]}`)
      }
      return result
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === 联网搜索「渠道配置」导出 / 导入（换机备份渠道 Key 与顺序，不动其他设置） ===

  /**
   * 导出渠道配置：只搬渠道相关字段（含**明文 API Key**，UI 必须先让用户确认）。
   * 与整包 `settings:export` 分开的目的是「只想备份渠道时不必带走全部设置」。
   */
  ipcMain.handle('settings:export-web-search', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const settings = settingsService.get()
      const bundle = buildWebSearchChannelBundle(
        (settings.ai?.webSearch || {}) as Record<string, unknown>
      )
      const result = await dialog.showSaveDialog(win, {
        title: '导出联网搜索渠道配置',
        defaultPath: `ting-ear-web-search-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, error: '已取消' }
      atomicWriteFile(result.filePath, JSON.stringify(bundle, null, 2))
      logService.info('Storage', `渠道配置已导出: ${result.filePath}`)
      return { success: true, filePath: result.filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * 导入渠道配置：**只读文件 + 校验 + 回传，不落盘**。
   * 合并进当前表单由渲染层完成——沿用设置页「未点保存不写盘」的语义，
   * 避免在你还没看清楚的时候就覆盖掉正在编辑的 Key。
   */
  ipcMain.handle('settings:import-web-search', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const open = await dialog.showOpenDialog(win, {
        title: '导入联网搜索渠道配置',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (open.canceled || !open.filePaths[0]) return { success: false, error: '已取消' }
      const raw: unknown = JSON.parse(readFileSync(open.filePaths[0], 'utf-8'))
      const parsed = parseWebSearchChannels(raw)
      if (!parsed.ok || !parsed.channels) {
        return { success: false, error: parsed.error || '文件格式不正确' }
      }
      const restored = Object.keys(parsed.channels.providers).length
      logService.info('Storage', `渠道配置已读入（待确认合并）: ${restored} 个渠道`)
      return { success: true, restored, channels: parsed.channels }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === Delete a book ===
  ipcMain.handle('file:deleteBook', async (_event, bookId: string): Promise<BookDeleteResult> => {
    if (!isBookId(bookId)) {
      return { success: false, error: '书籍 ID 无效' }
    }
    try {
      libraryStorage.deleteBook(bookId)
      const cleanupWarnings: string[] = []
      // 本地向量库按书一文件，不随书库索引一起删：不清掉的话全库对话还会召回已删书的正文
      try {
        await deleteVectors(getDataDir, bookId)
        logService.info('Storage', `删除书籍后清理本地向量库: ${bookId}`)
      } catch (error) {
        cleanupWarnings.push('书已删除，本地知识库向量清理失败')
        logService.warn('Storage', '删除书籍后清理本地向量库失败', String(error), { bookId })
      }
      try {
        const albums = validateAlbums(loadJsonFile<unknown>('albums.json', []))
        const cleanedAlbums = albums.map((album) => ({
          ...album,
          items: album.items.filter(
            (item) => item.resourceType !== 'book' || item.resourceId !== bookId
          )
        }))
        if (
          cleanedAlbums.some((album, index) => album.items.length !== albums[index].items.length)
        ) {
          await saveJsonFile(
            'albums.json',
            cleanedAlbums.map((album, index) =>
              album.items.length !== albums[index].items.length
                ? { ...album, updatedAt: new Date().toISOString() }
                : album
            )
          )
        }
      } catch (error) {
        cleanupWarnings.push('书已删除，专辑引用清理失败')
        logService.warn('Storage', '删除书籍后的专辑引用清理失败', String(error), { bookId })
      }
      // Also delete bookmarks for this book
      const bookmarkFile = join(getDataDir(), 'bookmarks.json')
      try {
        if (existsSync(bookmarkFile)) {
          const bookmarks = JSON.parse(readFileSync(bookmarkFile, 'utf-8'))
          const filteredBookmarks = bookmarks.filter((b: { bookId: string }) => b.bookId !== bookId)
          await saveJsonFile('bookmarks.json', filteredBookmarks)
        }
      } catch (error) {
        cleanupWarnings.push('书已删除，书签引用清理失败')
        logService.warn('Storage', '删除书籍后的书签清理失败', String(error), { bookId })
      }
      // 书级记忆 best-effort 清理：失败只告警，不阻塞删书
      if (memoryStore) {
        try {
          const memoryResult = await memoryStore.deleteBookMemory(bookId)
          if (memoryResult.ok) {
            logService.info('TranscriptMemory', `删除书籍后清理书级记忆: ${bookId}`, {
              removed: memoryResult.removed.length
            })
          } else {
            cleanupWarnings.push(`书已删除，书级记忆清理失败：${memoryResult.warning || bookId}`)
            logService.warn(
              'TranscriptMemory',
              `删除书籍后清理书级记忆失败: ${bookId}`,
              memoryResult.warning
            )
          }
        } catch (error) {
          cleanupWarnings.push(`书已删除，书级记忆清理失败：${String(error)}`)
          logService.warn('TranscriptMemory', `删除书籍后清理书级记忆异常: ${bookId}`, String(error))
        }
        // 跨书记忆里属于该书的证据也要剪掉，否则面板会指向已不存在的来源
        try {
          const pruned = await memoryStore.pruneGlobalEvidenceForBook(bookId)
          if (pruned.ok) {
            if (pruned.changed > 0) {
              logService.info('TranscriptMemory', `删除书籍后剪枝跨书记忆证据: ${bookId}`, {
                changed: pruned.changed
              })
            }
          } else {
            cleanupWarnings.push(`书已删除，跨书记忆证据剪枝失败：${pruned.error || bookId}`)
            logService.warn('TranscriptMemory', `删除书籍后剪枝跨书记忆证据失败: ${bookId}`, pruned.error)
          }
        } catch (error) {
          cleanupWarnings.push(`书已删除，跨书记忆证据剪枝失败：${String(error)}`)
          logService.warn(
            'TranscriptMemory',
            `删除书籍后剪枝跨书记忆证据异常: ${bookId}`,
            String(error)
          )
        }
      }
      // 待整理队列 best-effort 清理：删书后不再尝试整合该书
      if (dreamQueue) {
        try {
          const removed = await dreamQueue.removeBook(bookId)
          if (removed.ok) {
            if (removed.removed > 0) {
              logService.info('MemoryDream', `删除书籍后清理待整理队列: ${bookId}`, {
                removed: removed.removed
              })
            }
          } else {
            cleanupWarnings.push(`书已删除，待整理队列清理失败：${removed.error || bookId}`)
            logService.warn('MemoryDream', `删除书籍后清理待整理队列失败: ${bookId}`, removed.error)
          }
        } catch (error) {
          cleanupWarnings.push(`书已删除，待整理队列清理失败：${String(error)}`)
          logService.warn('MemoryDream', `删除书籍后清理待整理队列异常: ${bookId}`, String(error))
        }
      }
      logService.info('Storage', `删除书籍: ${bookId}`)
      return { success: true, ...(cleanupWarnings.length ? { warning: cleanupWarnings.join('；') } : {}) }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === Export bookmarks for a book ===
  ipcMain.handle('file:exportBookmarks', async (_event, bookId: string) => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }

      const bookmarkFile = join(getDataDir(), 'bookmarks.json')
      if (!existsSync(bookmarkFile)) {
        return { success: false, error: '无书签数据' }
      }
      const allBookmarks = JSON.parse(readFileSync(bookmarkFile, 'utf-8'))
      const bookBookmarks = allBookmarks.filter((b: { bookId: string }) => b.bookId === bookId)

      const result = await dialog.showSaveDialog(win, {
        title: '导出书签',
        defaultPath: `bookmarks-${bookId}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })

      if (!result.canceled && result.filePath) {
        writeFileSync(result.filePath, JSON.stringify(bookBookmarks, null, 2), 'utf-8')
        logService.info('Bookmark', `导出书签到: ${result.filePath}`)
        return { success: true }
      }
      return { success: false, error: '取消导出' }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === Export all notes/bookmarks as one Markdown file ===
  ipcMain.handle('file:exportAllNotes', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }

      const bookmarkFile = join(getDataDir(), 'bookmarks.json')
      if (!existsSync(bookmarkFile)) return { success: false, error: '无笔记数据' }
      const parsed: unknown = JSON.parse(readFileSync(bookmarkFile, 'utf-8'))
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return { success: false, error: '无笔记数据' }
      }
      const all = parsed as Bookmark[]

      const result = await dialog.showSaveDialog(win, {
        title: '导出全部笔记',
        defaultPath: `听伴笔记-${new Date().toISOString().slice(0, 10)}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, error: '取消导出' }

      writeFileSync(result.filePath, buildNotesMarkdown(all), 'utf-8')
      logService.info('Bookmark', `导出全部笔记到: ${result.filePath}`)
      return { success: true, count: all.length, filePath: result.filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === Reprocess book text (re-run preprocessor on already-imported books) ===
  ipcMain.handle('book:reprocess', async (_event, bookId: string) => {
    try {
      const { book: updatedBook, stats, oldSentenceCount } = await bookTasks.reprocess(bookId, settingsService.getCleanRules())
      logService.info(
        'Parser',
        `重新预处理：《${updatedBook.title}》(${oldSentenceCount}句 → ${updatedBook.sentences.length}句，${stats.spacesRemoved}空格已消除)`
      )
      return { success: true, book: updatedBook, stats }
    } catch (error) {
      logService.error('Parser', `重新预处理失败：${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // === 校对稿导出/导入（外部 Agent 校对通道）→ 独立模块 proofreadHandlers.ts ===
  registerProofreadHandlers({ libraryStorage, bookTasks, logService })

  // === 书籍正文导出（Markdown / TXT / 跟随原格式）→ 独立模块 bookExportHandlers.ts ===
  registerBookExportHandlers({ bookTasks, logService })

  function getCoversDir(): string {
    const coversDir = join(getDataDir(), 'covers')
    if (!existsSync(coversDir)) {
      mkdirSync(coversDir, { recursive: true })
    }
    return coversDir
  }

  function getBackgroundsDir(): string {
    const dir = join(getDataDir(), 'backgrounds')
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  // Save a cover image (base64 data URL or file path) for a book
  ipcMain.handle('cover:save', async (_event, bookId: string, dataUrl: string, source?: string) => {
    if (!isBookId(bookId)) return { success: false, error: '无效书籍 ID' }
    // 来源决定「重新生成全部封面」会不会覆盖它：ai/custom 都不该被程序化批量重画
    const coverSource: 'auto' | 'custom' | 'ai' =
      source === 'ai' ? 'ai' : source === 'custom' ? 'custom' : 'auto'
    try {
      const base64Data = dataUrl.replace(/^data:image\/\w+;base64,/, '')
      const buf = Buffer.from(base64Data, 'base64')
      const coverPath = join(getCoversDir(), `${bookId}.png`)
      writeFileSync(coverPath, buf)
      // 书架里多数是未加载的 stub，渲染层 updateBook 不会落盘 → 必须写索引
      libraryStorage.updateBookCover(bookId, coverPath, coverSource)
      return { success: true, coverPath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // Copy an image file as book cover
  ipcMain.handle('cover:upload', async (_event, bookId: string) => {
    if (!isBookId(bookId)) return { success: false, error: '无效书籍 ID' }
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) {
        return { success: false, error: '无活动窗口' }
      }
      const result = await dialog.showOpenDialog(win, {
        title: '选择封面图片',
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        properties: ['openFile']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: '取消选择' }
      }
      const srcPath = result.filePaths[0]
      const coverPath = join(getCoversDir(), `${bookId}.png`)
      const imgBuf = readFileSync(srcPath)
      writeFileSync(coverPath, imgBuf)
      // 用户上传的封面不能被「重新生成全部封面」覆盖
      libraryStorage.updateBookCover(bookId, coverPath, 'custom')
      return { success: true, coverPath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // Get cover as data URL (for renderer display, bypasses file:// restriction)
  ipcMain.handle('cover:getDataUrl', async (_event, bookId: string) => {
    if (!isBookId(bookId)) return null
    try {
      const coverPath = join(getCoversDir(), `${bookId}.png`)
      if (!existsSync(coverPath)) return null
      const buf = readFileSync(coverPath)
      const base64 = buf.toString('base64')
      return `data:image/png;base64,${base64}`
    } catch {
      return null
    }
  })

  // === 背景图 ===
  ipcMain.handle('background:add', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const result = await dialog.showOpenDialog(win, {
        title: '选择背景图片',
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        properties: ['openFile']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: '取消选择' }
      }
      const srcPath = result.filePaths[0]
      const ext = srcPath.toLowerCase().split('.').pop() || 'jpg'
      const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
      const dest = join(getBackgroundsDir(), name)
      copyFileSync(srcPath, dest)
      return { success: true, customPath: `backgrounds/${name}` }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('background:resolve', async (_event, source: 'preset' | 'custom', key: string | null) => {
    return resolveBackgroundDataUrl(source, key)
  })

  ipcMain.handle('background:remove', async (_event, customPath: string) => {
    try {
      if (!isSafeBackgroundRelPath(customPath)) {
        return { success: false, error: 'invalid path' }
      }
      const abs = join(getDataDir(), customPath)
      if (existsSync(abs)) unlinkSync(abs)
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // === 导出音频：用当前活动引擎（或传入 engineId）逐句合成并拼接 ===
  ipcMain.handle(
    'export:audio',
    async (
      event,
      params: {
        sentences: string[]
        voiceId: string
        speed: number
        startIndex: number
        endIndex: number
        defaultName: string
        engineId?: string
      }
    ) => {
      const { sentences, voiceId, speed, startIndex, endIndex, defaultName } = params
      // 与播放一致：优先显式 engineId，否则用活动引擎
      const engineId = params.engineId || engineManager.getActiveEngineId() || 'edge'
      const total = endIndex - startIndex
      if (total <= 0) return { success: false, error: '导出范围为空' }

      // Show save dialog first
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { success: false, error: '窗口已关闭' }

      const saveResult = await dialog.showSaveDialog(win, {
        title: '导出音频',
        defaultPath: `${defaultName}.mp3`,
        filters: [{ name: 'MP3 音频', extensions: ['mp3'] }]
      })
      if (saveResult.canceled || !saveResult.filePath) {
        return { success: false, error: '取消导出' }
      }

      const outputPath = saveResult.filePath
      const chunks: Buffer[] = []
      let completed = 0
      let synthesized = 0
      let failed = 0
      let skipped = 0

      logService.info('Export', `开始导出音频: ${defaultName} (${total} 句, 引擎=${engineId})`)

      try {
        for (let i = startIndex; i < endIndex; i++) {
          const text = sentences[i]
          if (!text || !text.trim()) {
            skipped++
            completed++
            event.sender.send('export:progress', { current: completed, total })
            continue
          }

          const result = await engineManager.synthesize(text, voiceId, speed, 1.0, engineId)
          const bytes = result.success ? audioResultToBuffer(result) : null
          if (bytes) {
            chunks.push(bytes)
            synthesized++
          } else {
            failed++
            logService.warn('Export', `第 ${i} 句合成失败: ${result.error || '引擎未返回音频'}`)
          }

          completed++
          event.sender.send('export:progress', { current: completed, total })
        }

        if (chunks.length === 0) {
          return {
            success: false,
            error: `所有句子合成均失败，请检查引擎「${engineId}」是否可用`,
            synthesized,
            failed,
            skipped
          }
        }

        // Buffer.concat — 同格式音频可直接拼接（Edge/多数 HTTP 为 CBR MP3）；只拼一次
        const payload = Buffer.concat(chunks)
        writeFileSync(outputPath, payload)
        logService.info(
          'Export',
          `导出完成: ${outputPath} (${synthesized} 片段, ${(payload.length / 1024).toFixed(0)} KB, 失败 ${failed})`
        )
        event.sender.send('export:complete', {
          filePath: outputPath,
          size: payload.length
        })
        // 部分失败也要如实回传，界面不能一律提示「导出完成」
        return { success: true, filePath: outputPath, synthesized, failed, skipped }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        logService.error('Export', `导出失败: ${msg}`)
        event.sender.send('export:error', { message: msg })
        return { success: false, error: msg }
      }
    }
  )

  // === 数据目录管理 ===

  // 获取当前数据目录的真实路径
  ipcMain.handle('dataDir:get', async () => {
    return getDataDir()
  })

  // 获取默认数据目录路径
  ipcMain.handle('dataDir:getDefault', async () => {
    return getDefaultDataDir()
  })

  // 在系统文件管理器中打开文件夹
  ipcMain.handle('dataDir:open', async (_event, dirPath?: string) => {
    const target = dirPath || getDataDir()
    if (!existsSync(target)) {
      return { success: false, error: '文件夹不存在' }
    }
    try {
      await shell.openPath(target)
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  // 在系统文件管理器中定位文件（选中该项）；文件已缺失时回退打开所在文件夹
  ipcMain.handle('file:show-in-folder', async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) {
      return { success: false, error: '无效的文件路径' }
    }
    if (existsSync(filePath)) {
      shell.showItemInFolder(filePath)
      return { success: true }
    }
    const dir = dirname(filePath)
    if (existsSync(dir)) {
      try {
        await shell.openPath(dir)
        return { success: true, fallback: 'folder' }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }
    return { success: false, error: '文件不存在，且所在文件夹也不存在' }
  })

  // 选择文件夹对话框
  ipcMain.handle('dataDir:select', async () => {
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return { success: false, error: '无活动窗口' }
    const result = await dialog.showOpenDialog(win, {
      title: '选择数据存储位置',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '取消选择' }
    }
    return { success: true, path: result.filePaths[0] }
  })

  // 验证路径有效性
  ipcMain.handle('dataDir:validate', async (_event, dirPath: string) => {
    try {
      const resolved = resolve(dirPath)
      // 检查路径是否存在
      if (!existsSync(resolved)) {
        return { valid: false, error: '路径不存在', path: resolved }
      }
      const stat = statSync(resolved)
      // 检查是否是目录
      if (!stat.isDirectory()) {
        return { valid: false, error: '路径不是文件夹', path: resolved }
      }
      // 检查读写权限：尝试创建临时文件并删除
      const testFile = join(resolved, `.tingear_write_test_${Date.now()}.tmp`)
      try {
        writeFileSync(testFile, 'test', 'utf-8')
        unlinkSync(testFile)
      } catch {
        return { valid: false, error: '文件夹不可读写', path: resolved }
      }
      return { valid: true, path: resolved }
    } catch (error) {
      return { valid: false, error: String(error), path: dirPath }
    }
  })

  // 迁移数据到新目录：预检冲突 + 暂存目录校验后就位，绝不覆盖目标已有文件
  ipcMain.handle('dataDir:migrate', async (_event, newDir: string) => {
    try {
      const oldDir = getDataDir()
      // 先把防抖窗口里的阅读进度落盘，避免复制到半旧快照
      flushLibraryProgressOnQuit()
      const result = migrateDataDir(oldDir, newDir)
      if (!result.success) {
        logService.warn('Storage', '数据迁移被拒绝或中断', undefined, {
          target: resolve(newDir),
          conflicts: result.conflicts?.slice(0, 5),
          error: result.error
        })
        return result
      }
      if (!result.migrated) {
        return {
          success: true,
          migrated: false,
          message: result.error || '没有需要迁移的数据',
          moved: result.moved ?? 0
        }
      }
      logService.info('Storage', `数据迁移完成: ${oldDir} → ${resolve(newDir)}（${result.moved} 项）`)
      return {
        success: true,
        migrated: true,
        oldPath: oldDir,
        newPath: resolve(newDir),
        moved: result.moved
      }
    } catch (error) {
      logService.error('Storage', `数据迁移失败: ${String(error)}`)
      return { success: false, error: String(error) }
    }
  })

  // === 清除缓存 ===
  // 范围清单统一在 src/dataScope.ts，避免「界面说全删了但漏掉转写/记忆/向量库」
  ipcMain.handle('data:clearCache', async (_event, type: string) => {
    try {
      const dir = getDataDir()
      const done = (result: ClearDataResult) => {
        // 文件清了但内存缓存还在：下一次 flush/读盘会把旧数据写回（已删进度、日志「复活」）
        if (type === 'books' || type === 'all') libraryStorage.resetCaches()
        if (type === 'logs' || type === 'all') logService.clearLogs()
        if (type === 'all') {
          invalidateVectorCache()
          invalidateAllAiHistoryCaches()
        }
        if (result.failed.length > 0) {
          logService.warn('Storage', `清除数据部分失败（${type}）`, undefined, {
            failed: result.failed
          })
        } else {
          logService.info('Storage', `已清除数据（${type}）：${result.removed.length} 项`)
        }
        return result
      }
      switch (type) {
        case 'books':
          return done(clearLibraryData(dir))
        case 'history':
          return done(clearJsonFiles(dir, ['history.json']))
        case 'audio':
          return done(clearAudioCaches(dir))
        case 'logs':
          return done(clearJsonFiles(dir, ['logs.json']))
        case 'bookmarks':
          return done(clearJsonFiles(dir, ['bookmarks.json']))
        case 'all':
          return done(clearAllData(dir))
        default:
          return { success: false, error: `未知的清理类型：${type}` }
      }
    } catch (error) {
      logService.error('Storage', `清除数据失败: ${String(error)}`)
      return { success: false, error: String(error) }
    }
  })
}
