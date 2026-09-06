import { ipcMain, dialog, BrowserWindow, app } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { stripProofreadMarkup, diffSentenceStats } from '../utils/proofreadText'
import { splitSentences } from '../services/parsers/textPreprocessor'
import { decodeBufferSafe } from '../services/parsers/txtParser'
import type { LogService } from '../services/log-service'
import type { LibraryStorage } from '../services/library-storage'
import type { EditRecord } from '../../src/global'
import { formatFullTime } from '../../src/utils/timeFormat'
import {
  healBookLayoutForReading,
  mapChaptersToNewSentences,
  normalizeBookData,
  normalizeChapters
} from '../../src/utils/bookData'
import { generatePseudoStructure } from '../services/parsers/structureBuilder'
import { chaptersToBoundaries } from '../services/parsers/chapterBuilder'
import { hashSentences } from '../../src/utils/contentHash'

interface ProofreadHandlersDeps {
  libraryStorage: LibraryStorage
  logService: LogService
}

/**
 * 外部 Agent 校对通道：导出前确认（不落盘预览）→ 导出每句一行 TXT；
 * 导入前预览（剥标记+分句+统计抽样）→ 导入（备份 external 版本 + 重建章节/伪 structure）。
 */
export function registerProofreadHandlers({ libraryStorage, logService }: ProofreadHandlersDeps): void {
  /** 把当前文本导出为 TXT 校对稿：每句一行，供外部 Agent 整本校对/重构 */
  ipcMain.handle('file:exportProofread', async (event, bookId: string) => {
    try {
      const book = libraryStorage.loadSingleBook(bookId)
      if (!book) return { success: false, error: '书籍不存在' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const safeTitle = book.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
      const result = await dialog.showSaveDialog(win, {
        title: '导出校对稿',
        defaultPath: join(
          app.getPath('downloads') || app.getPath('home'),
          `${safeTitle}_校对稿_${formatFullTime(new Date()).replace(/[: ]/g, '-')}.txt`
        ),
        filters: [{ name: '文本文件', extensions: ['txt'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, error: '已取消' }
      writeFileSync(result.filePath, book.sentences.join('\n'), 'utf-8')
      logService.info('Parser', `导出校对稿：《${book.title}》 → ${result.filePath}（${book.sentences.length} 句）`)
      return { success: true, filePath: result.filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /** 预览导出校对稿：返回当前正文的句数/字符数/抽样（不落盘），供导出前确认页展示 */
  ipcMain.handle('file:exportProofreadPreview', async (event, bookId: string) => {
    try {
      const book = libraryStorage.loadSingleBook(bookId)
      if (!book) return { success: false, error: '书籍不存在' }
      const sentences = book.sentences || []
      return {
        success: true,
        sentenceCount: sentences.length,
        charCount: sentences.reduce((sum, s) => sum + s.length, 0),
        preview: sentences.slice(0, 30)
      }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /** 选校对稿文件（TXT/MD）；取消返回 null */
  const pickProofreadFile = async (win: BrowserWindow): Promise<string | null> => {
    const open = await dialog.showOpenDialog(win, {
      title: '导入校对稿',
      properties: ['openFile'],
      filters: [{ name: '文本文件', extensions: ['txt', 'md'] }]
    })
    if (open.canceled || !open.filePaths[0]) return null
    return open.filePaths[0]
  }

  /** 读校对稿：先剥格式标记（外部 Agent 的 .md 常带 <a id="…"> 锚点等），再用同一套分句切成句子 */
  const readProofreadSentences = (filePath: string): string[] =>
    splitSentences(stripProofreadMarkup(decodeBufferSafe(readFileSync(filePath))))

  /**
   * 预览校对稿：选文件 → 剥标记+分句 → 返回统计与抽样（不落盘），
   * 供导入前确认「是否真的是校对版」。
   */
  ipcMain.handle('file:proofreadPreview', async (event, bookId: string) => {
    try {
      const book = libraryStorage.loadSingleBook(bookId)
      if (!book) return { success: false, error: '书籍不存在' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const filePath = await pickProofreadFile(win)
      if (!filePath) return { success: false, canceled: true }
      const newSentences = readProofreadSentences(filePath)
      if (newSentences.length === 0) {
        return { success: false, error: '导入文件没有可朗读文本，已保留原书内容' }
      }
      return {
        success: true,
        canceled: false,
        filePath,
        stats: diffSentenceStats(book.sentences, newSentences),
        preview: newSentences.slice(0, 30)
      }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * 导入校对稿：剥标记 → 同一套分句切成句子 → 重建章节（首句匹配/比例兜底）
   * → 备份导入前文本为 external 版本记录 → 替换正文并落盘（进度按 clamp 保留）。
   * filePath 由预览确认后传入（旧单参调用仍弹文件选择框，兼容）。
   */
  ipcMain.handle('file:importProofread', async (event, bookId: string, filePath?: string) => {
    try {
      const book = libraryStorage.loadSingleBook(bookId)
      if (!book) return { success: false, error: '书籍不存在' }
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return { success: false, error: '无活动窗口' }
      const path = filePath || (await pickProofreadFile(win))
      if (!path) return { success: false, error: '已取消' }
      const newSentences = readProofreadSentences(path)
      if (newSentences.length === 0) {
        return { success: false, error: '导入文件没有可朗读文本，已保留原书内容' }
      }
      const oldCount = book.sentences.length
      // 备份当前文本为可回退版本（external 类型，不被清洗/手动版本覆盖）
      const backupRecord: EditRecord = {
        id: `edit_${Date.now()}`,
        type: 'external',
        label: `导入校对稿前 · ${formatFullTime(new Date())}`,
        timestamp: new Date().toISOString(),
        sentenceCount: oldCount,
        sentences: book.sentences
      }
      const chapters = normalizeChapters(
        mapChaptersToNewSentences(book.chapters, book.sentences, newSentences),
        newSentences.length
      )
      const updatedBook = normalizeBookData({
        ...book,
        sentences: newSentences,
        chapters,
        sourceBoundaries: chaptersToBoundaries(chapters),
        // external 备份同类型只留最新一条（与清洗/手动记录一致），避免重复导入堆出多条「导入校对稿前」
        editHistory: [
          ...(book.editHistory || []).filter((r) => r.type !== 'external'),
          backupRecord
        ].slice(-20),
        // 正文已变，structure 的 block.text 会过期（渲染端读 block.text），必须重建伪结构
        structure: generatePseudoStructure(newSentences, chapters).structure,
        structureMeta: {
          schemaVersion: 1 as const,
          contentHash: hashSentences(newSentences),
          sourceFormat: 'proofread'
        }
      })
      if (!updatedBook) {
        return { success: false, error: '导入结果无效，已保留原书内容' }
      }
      const bookToSave = healBookLayoutForReading(updatedBook).book
      libraryStorage.saveSingleBook(bookToSave)
      logService.info(
        'Parser',
        `导入校对稿：《${book.title}》(${oldCount}句 → ${newSentences.length}句)`
      )
      return { success: true, book: bookToSave, stats: { oldCount, newCount: newSentences.length } }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })
}
