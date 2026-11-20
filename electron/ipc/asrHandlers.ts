import { ipcMain } from 'electron'
import type { LogService } from '../services/log-service'
import type { AsrEngineManager } from '../services/asr-engines/asr-engine-manager'
import type { AsrAudioFormat, AsrEngineConfig } from '../services/asr-engines/adapter'

function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) return Buffer.from(value)
  return Buffer.alloc(0)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerAsrHandlers(logService: LogService, manager: AsrEngineManager): void {
  ipcMain.handle('asr:getEngines', async () => manager.getEngineConfigs())

  ipcMain.handle('asr:getActiveEngine', async () => manager.getActiveEngineId())

  ipcMain.handle('asr:setActiveEngine', async (_event, engineId: string) => {
    const result = manager.setActiveEngine(engineId)
    if (result.success) logService.info('ASR', `切换转写引擎: ${engineId}`)
    else logService.warn('ASR', `切换转写引擎失败: ${result.error || engineId}`)
    return result
  })

  ipcMain.handle(
    'asr:transcribe',
    async (
      _event,
      audio: unknown,
      format: string,
      engineId?: string,
      meta?: { bookId?: string; sessionId?: string; segmentId?: string; attempt?: number }
    ) => {
      const buffer = toBuffer(audio)
      const startedAt = Date.now()
      const result = await manager.transcribe(
        buffer,
        { format: (format as AsrAudioFormat) || 'webm' },
        engineId
      )
      // 段级日志：只记 id/字节/耗时/结果，不记正文（转写正文属敏感内容）
      const detail = {
        engineId: engineId || manager.getActiveEngineId(),
        bytes: buffer.byteLength,
        format,
        ...(meta?.bookId ? { bookId: meta.bookId } : {}),
        ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
        ...(meta?.segmentId ? { segmentId: meta.segmentId } : {}),
        ...(meta?.attempt ? { attempt: meta.attempt } : {}),
        durationMs: Date.now() - startedAt,
        result: result.success
          ? (result.text || '').trim()
            ? 'ok'
            : 'empty_text'
          : 'failed',
        chars: result.success ? (result.text || '').length : 0,
        ...(result.traceId ? { traceId: result.traceId } : {})
      }
      if (result.success) {
        logService.info('ASR', `转写段完成（${detail.result}）`, detail)
      } else {
        logService.warn('ASR', `转写失败: ${result.error || '未知错误'}`, undefined, detail)
      }
      return result
    }
  )

  ipcMain.handle('asr:testEngine', async (_event, engineId?: string) => {
    const result = await manager.testConnection(engineId)
    if (!result.success) {
      logService.warn('ASR', `连接测试失败: ${result.error || '未知错误'}`, undefined, { engineId })
    }
    return result
  })

  ipcMain.handle('asr:addEngine', async (_event, config: AsrEngineConfig) => {
    try {
      manager.addCustomEngine(config)
      return { success: true }
    } catch (error) {
      logService.error('ASR', '添加转写引擎失败', errorText(error))
      return { success: false, error: errorText(error) }
    }
  })

  ipcMain.handle('asr:updateEngine', async (_event, config: AsrEngineConfig) => {
    try {
      manager.updateCustomEngine(config)
      return { success: true }
    } catch (error) {
      logService.error('ASR', '更新转写引擎失败', errorText(error))
      return { success: false, error: errorText(error) }
    }
  })

  ipcMain.handle('asr:deleteEngine', async (_event, engineId: string) => {
    try {
      manager.deleteCustomEngine(engineId)
      return { success: true }
    } catch (error) {
      logService.error('ASR', '删除转写引擎失败', errorText(error))
      return { success: false, error: errorText(error) }
    }
  })

  ipcMain.handle('asr:updateSortOrder', async (_event, orderedIds: string[]) => {
    try {
      manager.updateSortOrder(orderedIds)
      return { success: true }
    } catch (error) {
      return { success: false, error: errorText(error) }
    }
  })

  ipcMain.handle('asr:probeEngineUrl', async (_event, apiUrl: string) => {
    return manager.probeEngineUrl(apiUrl)
  })

  ipcMain.handle('asr:importEngine', async (_event, jsonStr: string) => {
    try {
      return manager.importEngine(jsonStr)
    } catch (error) {
      logService.error('ASR', '一键部署导入失败', errorText(error))
      return { success: false, error: `部署解析失败：${errorText(error)}` }
    }
  })

  ipcMain.handle('asr:exportEngine', async (_event, engineId: string) => {
    return manager.exportEngine(engineId)
  })
}
