import { ipcMain } from 'electron'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import { getDataDir, getIngestScheduler, getBookTaskService } from './fileHandlers'
import { mergeAiSettings } from '../services/ai/ai-config'
import { describeEmbeddingReadiness } from '../../src/aiSettings'
import { localIngestRunning } from './aiHandlers'
import { ingestBookLocal } from '../services/ai/local-ingest'
import type { BookData } from '../../src/global'

/** bookId 校验：非空且不含路径分隔符 */
function isBookId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && !/[\\/]/.test(id)
}

export function registerKbHandlers(settingsService: SettingsService, logService: LogService): void {
  const scheduler = getIngestScheduler

  // 本地即时总览：书架全部书 + 本地账本 + 向量元信息（不打网络，打开 tab 即渲染）
  ipcMain.handle('kb:overview', async () => {
    const sched = scheduler()
    if (!sched) {
      return { online: false, checkedAt: new Date().toISOString(), rows: [] }
    }
    try {
      return await sched.overview()
    } catch (e) {
      logService.error('KB', `本地总览失败: ${e instanceof Error ? e.message : String(e)}`)
      return { online: false, checkedAt: new Date().toISOString(), rows: [] }
    }
  })

  // 对账：查询 nmem 远程 + 本地账本 + 向量库 → 每书真实状态
  ipcMain.handle('kb:reconcile', async () => {
    const sched = scheduler()
    if (!sched) {
      return { online: false, checkedAt: new Date().toISOString(), error: '调度器未初始化', rows: [], orphans: [], unrecognized: [] }
    }
    try {
      return await sched.reconcile()
    } catch (e) {
      logService.error('KB', `对账失败: ${e instanceof Error ? e.message : String(e)}`)
      return {
        online: false,
        checkedAt: new Date().toISOString(),
        error: e instanceof Error ? e.message : String(e),
        rows: [],
        orphans: [],
        unrecognized: []
      }
    }
  })

  // 对账缓存：打开 tab 时先读盘秒现（零网络），再后台调 reconcile 刷新
  ipcMain.handle('kb:reconcile-cached', async () => {
    const sched = scheduler()
    if (!sched) return null
    try {
      return await sched.loadReconcileCache()
    } catch (e) {
      logService.error('KB', `读取看板缓存失败: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  })

  // 批量同步：书架右键/批量栏入口
  ipcMain.handle('kb:sync-books', async (event, payload: { bookIds: string[]; force?: boolean }) => {
    const sched = scheduler()
    if (!sched) return { synced: 0, failed: 0, skipped: 0, results: [], error: '调度器未初始化' }

    const bookIds = Array.isArray(payload?.bookIds) ? payload.bookIds.filter(isBookId) : []
    if (bookIds.length === 0) return { synced: 0, failed: 0, skipped: 0, results: [], error: '无有效 bookId' }

    try {
      const result = await sched.syncBooksById(
        bookIds,
        { force: Boolean(payload.force) },
        (done, total, bookId, title, ok) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('kb:sync-progress', { done, total, bookId, title, ok })
          }
        }
      )
      return result
    } catch (e) {
      logService.error('KB', `批量同步失败: ${e instanceof Error ? e.message : String(e)}`)
      return { synced: 0, failed: bookIds.length, skipped: 0, results: [], error: e instanceof Error ? e.message : String(e) }
    }
  })

  // 移除某书全部远程源 + 清本地账本
  ipcMain.handle('kb:remove-book', async (_event, bookId: string) => {
    if (!isBookId(bookId)) return { success: false, removed: 0, error: '无效 bookId' }
    const sched = scheduler()
    if (!sched) return { success: false, removed: 0, error: '调度器未初始化' }
    try {
      const result = await sched.removeFromRemote(bookId)
      return { success: !result.error, ...result }
    } catch (e) {
      return { success: false, removed: 0, error: e instanceof Error ? e.message : String(e) }
    }
  })

  // 按 sourceId 批量删除远程源（孤儿清理）
  ipcMain.handle('kb:delete-sources', async (_event, sourceIds: string[]) => {
    const ids = Array.isArray(sourceIds) ? sourceIds.filter((id) => typeof id === 'string' && id.length > 0) : []
    if (ids.length === 0) return { removed: 0, failed: 0 }
    const sched = scheduler()
    if (!sched) return { removed: 0, failed: ids.length, error: '调度器未初始化' }
    try {
      return await sched.deleteSourcesById(ids)
    } catch (e) {
      return { removed: 0, failed: ids.length, error: e instanceof Error ? e.message : String(e) }
    }
  })

  // 向量库建立/重建（主进程加载全文，渲染层不传整书）
  ipcMain.handle('kb:vec-ingest', async (event, payload: { bookIds: string[] }) => {
    const sched = scheduler()
    const tasks = getBookTaskService()
    if (!sched || !tasks) return { success: false, error: '调度器或书架未初始化' }

    const bookIds = Array.isArray(payload?.bookIds) ? [...new Set(payload.bookIds.filter(isBookId))] : []
    if (bookIds.length === 0) return { success: false, error: '无有效 bookId' }

    const aiSettings = mergeAiSettings(settingsService.get().ai)
    const embedding = aiSettings.embedding
    // 就绪判定与 AI 助手按钮、ai:vec:ingest 共用一份（本地 GGUF 只要模型文件路径）
    const readiness = describeEmbeddingReadiness(embedding)
    if (!readiness.ready) {
      return { success: false, error: readiness.reason }
    }

    const results: Array<{ bookId: string; title: string; ok: boolean; error?: string }> = []
    let okCount = 0

    for (const bookId of bookIds) {
      // 复用 localIngestRunning 锁（与 AI 面板共享，避免并发建索引）
      if (localIngestRunning.has(bookId)) {
        results.push({ bookId, title: '(建立中)', ok: false, error: '该书正在建立知识库' })
        continue
      }

      let book: BookData | null
      try {
        book = await tasks.load(bookId)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logService.error('AI', `向量同步读取失败 ${bookId}：${message}`)
        results.push({ bookId, title: '(读取失败)', ok: false, error: message })
        continue
      }
      if (!book) {
        results.push({ bookId, title: '(未找到)', ok: false, error: '书籍不存在' })
        continue
      }

      const ac = new AbortController()
      localIngestRunning.set(bookId, ac)
      try {
        await ingestBookLocal(book as BookData, embedding, getDataDir, (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:vec:progress', { ...progress, bookId })
          }
        }, ac.signal)
        results.push({ bookId, title: (book as BookData).title || bookId, ok: true })
        okCount++
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        results.push({ bookId, title: (book as BookData).title || bookId, ok: false, error: msg })
      } finally {
        localIngestRunning.delete(bookId)
      }
    }

    return { success: okCount > 0, results }
  })
}
