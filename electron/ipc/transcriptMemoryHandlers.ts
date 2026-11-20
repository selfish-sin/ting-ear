import { ipcMain } from 'electron'
import type { MemoryGetResult } from '../../src/global'
import type { MemoryStore } from '../services/ai/memory-store'
import { createMemoryGetHandler } from '../services/ai/memory-ipc'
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
  ipcMain.handle(
    'transcript:memory:get',
    async (_event, bookId: string | null): Promise<MemoryGetResult> => get(bookId)
  )
}
