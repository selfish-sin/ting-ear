import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LogService } from '../services/log-service'
import type { TranscriptService } from '../services/transcript-service'
import type { TranscriptAnalysisService } from '../services/transcript-analysis'
import { resolveSegmentText } from '../../src/utils/transcriptText'
import { buildTranscriptMarkdown } from '../utils/transcriptMarkdown'
import type {
  AppSettings,
  AsrAudioFormat,
  Bookmark,
  TranscriptDiagnostics,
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
  analysis?: TranscriptAnalysisService,
  retention?: () => AppSettings['transcript']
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
      const next = await service.updateSession(bookId, sessionId, patch)
      if (patch.endTime && retention) {
        try {
          const removed = service.applyAudioRetention(retention())
          if (removed > 0) {
            logService.info('Transcript', `按保留策略清理 ${removed} 个会话音频`)
          }
        } catch (error) {
          logService.warn('Transcript', '音频保留策略执行失败', errorText(error))
        }
      }
      return next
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
    'transcript:updateSegmentText',
    async (
      _event,
      bookId: string,
      sessionId: string,
      segmentId: string,
      text: string | null
    ) => {
      if (text !== null && typeof text !== 'string') {
        throw new Error('人工稿必须是字符串或 null')
      }
      try {
        return await service.updateSegmentText(bookId, sessionId, segmentId, text)
      } catch (error) {
        logService.warn('Transcript', '保存人工稿失败', errorText(error), {
          bookId,
          sessionId,
          segmentId
        })
        throw error
      }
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

  ipcMain.handle(
    'transcript:runAnalysis',
    async (
      _event,
      bookId: string,
      sessionId: string,
      options?: {
        memoryConsolidation?: 'auto' | 'skip' | 'force' | 'retry'
        expectedMemoryInputFingerprint?: string
      }
    ) => {
      if (!analysis) return { status: 'failed', error: '分析服务未初始化' }
      try {
        const result = await analysis.run(bookId, sessionId, options)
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
    }
  )

  ipcMain.handle(
    'transcript:cancelAnalysis',
    async (_event, bookId: string, sessionId: string) => {
      analysis?.cancel(bookId, sessionId)
    }
  )

  ipcMain.handle(
    'transcript:diagnostics:update',
    async (
      _event,
      bookId: string,
      sessionId: string,
      delta: Partial<TranscriptDiagnostics>
    ) => {
      if (!delta || typeof delta !== 'object') throw new Error('诊断增量必须是对象')
      return service.updateDiagnostics(bookId, sessionId, delta)
    }
  )

  ipcMain.handle(
    'transcript:analysis:dismiss',
    async (_event, bookId: string, sessionId: string, dismissed: boolean) => {
      if (typeof dismissed !== 'boolean') throw new Error('dismissed 必须是布尔值')
      return service.setAnalysisDismissed(bookId, sessionId, dismissed)
    }
  )

  ipcMain.handle(
    'transcript:finding:delete',
    async (_event, bookId: string, sessionId: string, findingId: string) => {
      if (typeof findingId !== 'string' || !findingId.trim()) throw new Error('发现 id 非法')
      return service.deleteFinding(bookId, sessionId, findingId)
    }
  )

  ipcMain.handle(
    'transcript:finding:pushed',
    async (
      _event,
      bookId: string,
      sessionId: string,
      findingId: string,
      bookmarkId: string
    ) => {
      if (typeof findingId !== 'string' || !findingId.trim()) throw new Error('发现 id 非法')
      if (typeof bookmarkId !== 'string' || !bookmarkId.trim()) throw new Error('笔记 id 非法')
      return service.markFindingPushed(bookId, sessionId, findingId, bookmarkId)
    }
  )

  ipcMain.handle(
    'transcript:analysis:clear',
    async (_event, bookId: string, sessionId: string) => {
      return service.clearAnalysis(bookId, sessionId)
    }
  )

  ipcMain.handle(
    'transcript:analysis:restoreFindings',
    async (_event, bookId: string, sessionId: string) => {
      return service.restoreRemovedFindings(bookId, sessionId)
    }
  )

  ipcMain.handle(
    'transcript:buildFindingBookmark',
    async (
      _event,
      bookId: string,
      sessionId: string,
      findingId: string
    ): Promise<Bookmark | null> => {
      const session = service.getSession(bookId, sessionId)
      const finding = session?.analysis?.findings.find((item) => item.id === findingId)
      if (!finding) return null
      if (finding.anchor) {
        return {
          id: `finding-${findingId}`,
          bookId,
          sentenceIndex: finding.anchor.sentenceIndex,
          chapterIndex: finding.anchor.chapterIndex,
          chapterKey: finding.anchor.chapterKey,
          content: finding.anchor.content,
          quote: finding.anchor.quote,
          note: finding.text,
          kind: 'note',
          createdAt: new Date().toISOString()
        }
      }
      // 书文出处只到章：用该章内已锚定的段做笔记位置，不假装定位到原句
      const oral = finding.oralSource
      if (!oral || !session) return null
      const oralSegments = session.segments.filter((segment) =>
        oral.segmentIds.includes(segment.id)
      )
      const chapterRef = oralSegments.find((segment) => segment.chapterRef)?.chapterRef
      const fallback = session.segments.find(
        (segment) =>
          segment.anchor &&
          segment.anchor !== 'pending' &&
          (!chapterRef || segment.chapterRef === chapterRef)
      )
      if (!fallback || !fallback.anchor || fallback.anchor === 'pending') return null
      const oralText = oralSegments
        .map((segment) => resolveSegmentText(segment))
        .filter(Boolean)
        .join(' ')
        .slice(0, 200)
      return {
        id: `finding-${findingId}`,
        bookId,
        sentenceIndex: fallback.anchor.sentenceIndex,
        chapterIndex: fallback.anchor.chapterIndex,
        chapterKey: fallback.anchor.chapterKey,
        content: fallback.anchor.content,
        quote: oralText || finding.text,
        note: `${finding.text}（口述出处，未定位到原句）`,
        kind: 'note',
        createdAt: new Date().toISOString()
      }
    }
  )

  ipcMain.handle(
    'transcript:exportMarkdown',
    async (
      event,
      bookId: string,
      sessionId: string,
      bookTitle?: string
    ): Promise<boolean> => {
      const session = service.getSession(bookId, sessionId)
      if (!session) return false
      const win = BrowserWindow.fromWebContents(event.sender)
      const defaultName = `朗读伴读_${new Date(session.startTime)
        .toISOString()
        .slice(0, 10)}_${session.id.slice(-6)}.md`
      const options = {
        title: '导出朗读伴读记录',
        defaultPath: join(app.getPath('downloads') || app.getPath('home'), defaultName),
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      }
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return false
      writeFileSync(
        result.filePath,
        buildTranscriptMarkdown(session, bookTitle || bookId),
        'utf-8'
      )
      logService.info('Transcript', `导出朗读记录 → ${result.filePath}`)
      return true
    }
  )
}
