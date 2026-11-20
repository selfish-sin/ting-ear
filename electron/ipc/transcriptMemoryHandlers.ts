import { ipcMain } from 'electron'
import type { MemoryClaimStatus, MemoryGetResult, MemoryMutationResult } from '../../src/global'
import type { MemoryStore } from '../services/ai/memory-store'
import {
  createMemoryChangeStatusHandler,
  createMemoryDeleteHandler,
  createMemoryGetHandler,
  createMemoryMergeHandler,
  createMemoryUpdateHandler
} from '../services/ai/memory-ipc'
import type { LogService } from '../services/log-service'

/**
 * 伴读记忆 IPC（设计 §2.2.3）：
 * - 全局文件只能通过 bookId=null 访问；
 * - 可预期失败走判别联合，不抛裸异常；
 * - 每次调用写 TranscriptMemory 日志。
 */
export function registerTranscriptMemoryHandlers(
  logService: LogService,
  memoryStore: MemoryStore
): void {
  const get = createMemoryGetHandler(logService, memoryStore)
  const update = createMemoryUpdateHandler(logService, memoryStore)
  const remove = createMemoryDeleteHandler(logService, memoryStore)
  const changeStatus = createMemoryChangeStatusHandler(logService, memoryStore)
  const merge = createMemoryMergeHandler(logService, memoryStore)

  ipcMain.handle(
    'transcript:memory:get',
    async (_event, bookId: string | null): Promise<MemoryGetResult> => get(bookId)
  )
  ipcMain.handle(
    'transcript:memory:update',
    async (
      _event,
      bookId: string | null,
      claimId: string,
      text: string
    ): Promise<MemoryMutationResult> => update(bookId, claimId, text)
  )
  ipcMain.handle(
    'transcript:memory:delete',
    async (_event, bookId: string | null, claimId: string): Promise<MemoryMutationResult> =>
      remove(bookId, claimId)
  )
  ipcMain.handle(
    'transcript:memory:changeStatus',
    async (
      _event,
      bookId: string | null,
      claimId: string,
      status: MemoryClaimStatus
    ): Promise<MemoryMutationResult> => changeStatus(bookId, claimId, status)
  )
  ipcMain.handle(
    'transcript:memory:merge',
    async (
      _event,
      bookId: string | null,
      keepId: string,
      removeId: string
    ): Promise<MemoryMutationResult> => merge(bookId, keepId, removeId)
  )
  ipcMain.handle(
    'transcript:memory:clearBook',
    async (_event, bookId: string, keepUserEdited: boolean) => {
      const result = await memoryStore.clearBookClaims(bookId, keepUserEdited !== false)
      if (result.ok) {
        logService.info('TranscriptMemory', `清空本书记忆: ${bookId}`, {
          removed: result.removed,
          keepUserEdited: keepUserEdited !== false
        })
        return { success: true, removed: result.removed }
      }
      logService.warn('TranscriptMemory', `清空本书记忆失败: ${bookId}`, result.error)
      return { success: false, error: result.error || '清空本书记忆失败', code: 'storage_error' }
    }
  )
  ipcMain.handle(
    'transcript:memory:clearGlobal',
    async (_event, keepUserEdited: boolean) => {
      const result = await memoryStore.clearGlobalModelClaims(keepUserEdited !== false)
      if (result.ok) {
        logService.info('TranscriptMemory', `清空跨书记忆: ${result.removed} 条`, {
          keepUserEdited: keepUserEdited !== false
        })
        return { success: true, removed: result.removed }
      }
      logService.warn('TranscriptMemory', '清空跨书记忆失败', result.error)
      return { success: false, error: result.error || '清空跨书记忆失败', code: 'storage_error' }
    }
  )
}
