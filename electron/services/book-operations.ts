import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BookData, BookPatch } from '../../src/global'
import type { CleanRule } from '../../src/cleanRules'
import { enhancedClean, setActiveCleanRules } from './parsers/textPreprocessor'
import { parseBookFile, prepareImportedBook, reprocessBookDocument } from './book-import'
import { normalizeAndHealBook, normalizeBookTitle } from '../../src/utils/bookData'
import {
  applyProgress, assertSafeBookId, atomicWrite, extractProgress, stripProgress,
  toIndexEntry, validateBooksForSave
} from './library-storage'
import type { BookProgressRecord, LibraryIndexEntry } from './library-storage'

export type BookFileContext = { entry?: LibraryIndexEntry; progress?: BookProgressRecord }
export type BookWriteReceipt = { entry: LibraryIndexEntry; progress?: BookProgressRecord }
export type BookReadReceipt = { book: BookData | null; healedEntry?: LibraryIndexEntry }
export type BookImportReceipt = BookWriteReceipt & { book: BookData }
export type BookReprocessReceipt = BookWriteReceipt & ReturnType<typeof reprocessBookDocument>
export type BookCleanReceipt = { text: string; originalLength: number; cleanedLength: number }
export type BookWorkerJob =
  | { kind: 'load'; dataDir: string; bookId: string; context: BookFileContext }
  | { kind: 'save'; dataDir: string; book: BookData }
  | { kind: 'patch'; dataDir: string; bookId: string; patch: BookPatch; context: BookFileContext }
  | { kind: 'import'; dataDir: string; filePath: string; ext: string; newId: string; rules: CleanRule[]; parsePath?: string; existingId?: string; context: BookFileContext }
  | { kind: 'reprocess'; dataDir: string; bookId: string; rules: CleanRule[]; context: BookFileContext }
  | { kind: 'clean'; dataDir: string; text: string; rules: CleanRule[] }

function pathForBook(dataDir: string, bookId: string): string {
  assertSafeBookId(bookId)
  return join(dataDir, 'library', 'books', bookId + '.json')
}

export function readBookDocument(dataDir: string, bookId: string, context: BookFileContext, onHeal?: (receipt: BookWriteReceipt) => void): BookData | null {
  const path = pathForBook(dataDir, bookId)
  if (!existsSync(path)) return null
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  if (raw?.id !== bookId) throw new Error('书籍文件 id 与请求不一致')
  const merged = { ...raw, ...(context.entry ? {
    title: context.entry.title, author: context.entry.author, coverPath: context.entry.coverPath,
    coverSource: context.entry.coverSource, filePath: context.entry.filePath,
    format: context.entry.format, addedAt: context.entry.addedAt
  } : {}) }
  const { book, changed } = normalizeAndHealBook(applyProgress(merged, context.progress), {
    trusted: true, contentHash: raw.structureMeta?.contentHash
  })
  if (!book) throw new Error('书籍文件不含有效数据')
  if (changed) onHeal?.(writeBookDocument(dataDir, book))
  return book
}

export function writeBookDocument(dataDir: string, book: BookData): BookWriteReceipt {
  validateBooksForSave([book])
  atomicWrite(pathForBook(dataDir, book.id), JSON.stringify(stripProgress(book)))
  return { entry: toIndexEntry(book), progress: extractProgress(book) }
}

export function applyBookPatch(book: BookData, patch: BookPatch): BookData {
  if (!patch || typeof patch !== 'object') throw new Error('书籍修改数据无效')
  if (patch.kind === 'rename-book') {
    const title = normalizeBookTitle(patch.title)
    if (!title) throw new Error('书名无效')
    return { ...book, title }
  }
  if (patch.kind === 'delete-edit-record') {
    if (typeof patch.recordId !== 'string' || !book.editHistory?.some(r => r.id === patch.recordId)) throw new Error('版本记录不存在')
    return { ...book, editHistory: book.editHistory.filter(r => r.id !== patch.recordId) }
  }
  if (patch.kind !== 'chapter-titles' || !Array.isArray(patch.titles) || !patch.titles.length) throw new Error('章节修改数据无效')
  const titles = new Map<number, string>()
  for (const item of patch.titles) {
    const title = item && normalizeBookTitle(item.title)
    if (!item || !Number.isInteger(item.index) || item.index < 0 || !book.chapters[item.index] || !title || titles.has(item.index)) throw new Error('章节索引越界、重复或标题无效')
    titles.set(item.index, title)
  }
  return {
    ...book,
    chapters: book.chapters.map((chapter, index) => {
      const title = titles.get(index)
      if (!title) return chapter
      const originalTitle = chapter.originalTitle || chapter.title
      return { ...chapter, title, originalTitle, customTitle: title === originalTitle ? undefined : title }
    }),
    structure: book.structure?.map((chapter, index) => {
      const title = titles.get(index)
      return title ? { ...chapter, title } : chapter
    })
  }
}

export async function executeBookJob(job: BookWorkerJob, progress: (phase: string, detail?: string) => void = () => {}): Promise<BookReadReceipt | BookWriteReceipt | BookImportReceipt | BookReprocessReceipt | BookCleanReceipt> {
  if (job.kind === 'clean' || job.kind === 'import' || job.kind === 'reprocess') {
    if (!Array.isArray(job.rules) || job.rules.some(r => !r || typeof r.pattern !== 'string' || typeof r.replacement !== 'string')) throw new Error('清洗规则无效')
    setActiveCleanRules(job.rules)
    try {
      if (job.kind === 'clean') {
        if (typeof job.text !== 'string') throw new Error('清洗文本无效')
        const text = enhancedClean(job.text, job.rules)
        return { text, originalLength: job.text.length, cleanedLength: text.length }
      }
      if (job.kind === 'import') {
        progress('parsing', `正在解析 ${job.ext.toUpperCase()}…`)
        const parsed = await parseBookFile(job.parsePath || job.filePath, job.parsePath ? 'epub' : job.ext, join(job.dataDir, 'cache'))
        const existing = job.existingId ? readBookDocument(job.dataDir, job.existingId, job.context) : null
        const book = prepareImportedBook(parsed, existing, job.filePath, job.ext, job.newId, job.dataDir, progress)
        return { book, ...writeBookDocument(job.dataDir, book) }
      }
      const existing = readBookDocument(job.dataDir, job.bookId, job.context)
      if (!existing) throw new Error('书籍不存在')
      const result = reprocessBookDocument(existing, job.rules)
      return { ...result, ...writeBookDocument(job.dataDir, result.book) }
    } finally {
      setActiveCleanRules(null)
    }
  }
  if (job.kind === 'load') {
    let healedEntry: LibraryIndexEntry | undefined
    const book = readBookDocument(job.dataDir, job.bookId, job.context, receipt => { healedEntry = receipt.entry })
    return { book, healedEntry }
  }
  if (job.kind === 'save') {
    validateBooksForSave([job.book])
    const { book } = normalizeAndHealBook(job.book)
    if (!book || !book.sentences.length) throw new Error('书籍不包含有效正文')
    return writeBookDocument(job.dataDir, book)
  }
  if (job.kind === 'patch') {
    const book = readBookDocument(job.dataDir, job.bookId, job.context)
    if (!book) throw new Error('书籍不存在')
    return writeBookDocument(job.dataDir, applyBookPatch(book, job.patch))
  }
  throw new Error('未知书籍任务')
}
