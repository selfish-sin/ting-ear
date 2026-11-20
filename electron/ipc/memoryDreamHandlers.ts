import { ipcMain } from 'electron'
import type { DreamStatus } from '../../src/global'
import {
  createEmptyDreamStatus,
  MEMORY_DREAM_CHANNELS
} from '../services/ai/memory-dream-contract'
import type { LogService } from '../services/log-service'

/**
 * 后台记忆整合 IPC：
 * - status 只读；run/cancel 由控制器决定是否允许；
 * - 可预期失败返回 { ok:false, error }，不抛裸异常；
 * - 每次手动操作写日志，便于排查。
 */
export interface MemoryDreamController {
  getStatus: () => DreamStatus | Promise<DreamStatus>
  runNow: () => Promise<{ ok: boolean; error?: string }>
  cancel: () => Promise<{ ok: boolean }>
  removeQueueItem: (
    bookId: string,
    sessionId: string,
    inputFingerprint: string
  ) => Promise<{ ok: boolean; error?: string }>
  clearQueue: () => Promise<{ ok: boolean; removed: number; error?: string }>
  retryFailed: () => Promise<{ ok: boolean; reset: number; error?: string }>
  setBusy: (busy: boolean) => void
}

export function registerMemoryDreamHandlers(
  logService: LogService,
  controller: MemoryDreamController
): void {
  ipcMain.handle(MEMORY_DREAM_CHANNELS.status, async () => {
    try {
      return await controller.getStatus()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.warn('MemoryDream', '读取状态失败', message)
      return createEmptyDreamStatus(false, message)
    }
  })

  ipcMain.handle(MEMORY_DREAM_CHANNELS.run, async () => {
    try {
      const result = await controller.runNow()
      logService.info('MemoryDream', result.ok ? '手动触发整理' : `手动触发被拒绝: ${result.error}`)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('MemoryDream', '手动触发失败', message)
      return { ok: false, error: message }
    }
  })

  ipcMain.on(MEMORY_DREAM_CHANNELS.activity, (_event, busy) => {
    controller.setBusy(busy === true)
  })

  ipcMain.handle(MEMORY_DREAM_CHANNELS.cancel, async () => {
    try {
      const result = await controller.cancel()
      logService.info('MemoryDream', result.ok ? '已请求取消整理' : '取消请求未生效')
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('MemoryDream', '取消整理失败', message)
      return { ok: false }
    }
  })

  ipcMain.handle(
    MEMORY_DREAM_CHANNELS.queueRemove,
    async (_event, bookId: string, sessionId: string, inputFingerprint: string) => {
      try {
        const result = await controller.removeQueueItem(bookId, sessionId, inputFingerprint)
        logService.info('MemoryDream', result.ok ? '移除待整理项' : `移除待整理项失败: ${result.error}`)
        return result
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logService.error('MemoryDream', '移除待整理项异常', message)
        return { ok: false, error: message }
      }
    }
  )

  ipcMain.handle(MEMORY_DREAM_CHANNELS.queueClear, async () => {
    try {
      const result = await controller.clearQueue()
      logService.info('MemoryDream', `清空待整理队列: ${result.removed} 条`)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('MemoryDream', '清空待整理队列异常', message)
      return { ok: false, removed: 0, error: message }
    }
  })

  ipcMain.handle(MEMORY_DREAM_CHANNELS.retryFailed, async () => {
    try {
      const result = await controller.retryFailed()
      logService.info('MemoryDream', `重试失败项: ${result.reset} 条`)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logService.error('MemoryDream', '重试失败项异常', message)
      return { ok: false, reset: 0, error: message }
    }
  })
}
