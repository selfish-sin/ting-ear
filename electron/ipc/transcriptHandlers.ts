import { ipcMain } from 'electron'
import type { LogService } from '../services/log-service'
import type { TranscriptService } from '../services/transcript-service'
import type { TranscriptAnalysisService } from '../services/transcript-analysis'
import type {
  AsrAudioFormat,
  TranscriptSegment,
  TranscriptSession
} from '../../src/global'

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

export function registerTranscriptHandlers(
  logService: LogService,
  service: TranscriptService,
  analysis?: TranscriptAnalysisService
): void {
  ipcMain.handle(
    'transcript:createSession',
    async (_event, bookId: string, startChapterKey: string, engineId: string, meta?: {
      bookContentHash?: string
      chapterIndex?: number
      chapterTitle?: string
      startIndex?: number
      startTime?: number
    }) => {
      return service.createSession(bookId, startChapterKey, engineId, meta)
    }
  )

  ipcMain.handle('transcript:getSession', async (_event, bookId: string, sessionId: string) => {
    return service.getSession(bookId, sessionId)
  })

  ipcMain.handle('transcript:listSessions', async (_event, bookId: string) => {
    return service.listSessions(bookId)
  })

  ipcMain.handle('transcript:deleteSession', async (_event, bookId: string, sessionId: string) => {
    service.deleteSession(bookId, sessionId)
  })

  ipcMain.handle(
    'transcript:updateSession',
    async (
      _event,
      bookId: string,
      sessionId: string,
      patch: Partial<Pick<TranscriptSession, 'endTime' | 'navLog' | 'engineId' | 'bookContentHash'>>
    ) => {
      return service.updateSession(bookId, sessionId, patch)
    }
  )

  ipcMain.handle(
    'transcript:appendSegment',
    async (_event, bookId: string, sessionId: string, segment: TranscriptSegment) => {
      try {
        return await service.appendSegment(bookId, sessionId, segment)
      } catch (error) {
        logService.error('Transcript', '追加转写段失败', errorText(error), { bookId, sessionId })
        throw error
      }
    }
  )

  ipcMain.handle(
    'transcript:updateSegment',
    async (
      _event,
      bookId: string,
      sessionId: string,
      segmentId: string,
      patch: Partial<TranscriptSegment>
    ) => {
      return service.updateSegment(bookId, sessionId, segmentId, patch)
    }
  )

  ipcMain.handle(
    'transcript:saveAudio',
    async (
      _event,
      bookId: string,
      sessionId: string,
      segmentId: string,
      audio: unknown,
      format: AsrAudioFormat
    ) => {
      const buffer = toBuffer(audio)
      const result = service.saveAudio(bookId, sessionId, segmentId, buffer, format)
      return result
    }
  )

  ipcMain.handle(
    'transcript:getAudio',
    async (_event, bookId: string, sessionId: string, segmentId: string) => {
      const audio = service.getAudio(bookId, sessionId, segmentId)
      return audio
    }
  )

  ipcMain.handle('transcript:runAnalysis', async (_event, bookId: string, sessionId: string) => {
    if (!analysis) return { status: 'failed', error: '分析服务未初始化' }
    try {
      const result = await analysis.run(bookId, sessionId)
      if (result.status === 'failed') {
        logService.warn('Transcript', `启动分析失败: ${result.error || '未知错误'}`, undefined, {
          bookId,
          sessionId
        })
      }
      return result
    } catch (error) {
      logService.error('Transcript', '启动分析失败', errorText(error), { bookId, sessionId })
      return { status: 'failed', error: errorText(error) }
    }
  })

  ipcMain.handle(
    'transcript:cancelAnalysis',
    async (_event, bookId: string, sessionId: string) => {
      analysis?.cancel(bookId, sessionId)
    }
  )
}
