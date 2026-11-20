import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type {
  BookData,
  Chapter,
  WikiChapterSyncStatus,
  WikiExportChapterPreview,
  WikiExportPreview,
  WikiSyncBookRecord
} from '../../../src/global'
import { chapterKey } from '../../../src/utils/bookData'
import { hashSentences } from '../../../src/utils/contentHash'

/** 参考文献/索引/附录等默认不导出，用户仍可手动勾选 */
const REFERENCE_TITLE_RE = /^(参考文献|引用文献|索引|附录|后记|致谢|跋|注释|译名对照)/

/** Windows 文件名单段上限；过长会让 Wiki 侧 slug 难以阅读 */
const MAX_SEGMENT_CHARS = 60
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 项目路径归一口径：绝对路径、统一斜杠、Windows 大小写不敏感 */
export function normalizeProjectRoot(value: string): string {
  const trimmed = String(value || '').trim()
  if (!trimmed) return ''
  return resolve(trimmed).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 把书名等转成可读、跨平台安全的单段文件名 */
export function sanitizeSegment(value: string, fallback: string): string {
  let text = String(value ?? '')
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .trim()
  text = text.replace(/^[.\s]+|[.\s]+$/g, '')
  if (text.length > MAX_SEGMENT_CHARS) {
    text = text.slice(0, MAX_SEGMENT_CHARS).replace(/[.\s]+$/g, '')
  }
  return text && !WINDOWS_RESERVED.test(text) ? text : fallback
}

function shortBookId(bookId: string): string {
  return sanitizeSegment(bookId, 'book').slice(0, 8).replace(/[.\s]+$/g, '') || 'book'
}

/** 可读的书目录名：书名 + 书 ID 前 8 位，避免同名书互覆盖 */
export function bookFolderName(book: Pick<BookData, 'id' | 'title'>): string {
  return `${sanitizeSegment(book.title, 'book')}-${shortBookId(book.id)}`
}

export function bookFileBase(book: Pick<BookData, 'id' | 'title'>): string {
  return sanitizeSegment(book.title, `book-${shortBookId(book.id)}`)
}

/** 书源目录（posix，相对 projectRoot） */
export function bookDestDir(book: Pick<BookData, 'id' | 'title'>): string {
  return `raw/sources/ting-ear/books/${bookFolderName(book)}`
}

/** 整本书源文件的相对路径（posix，相对 projectRoot） */
export function exportRelPath(
  book: Pick<BookData, 'id' | 'title'>,
  part: number,
  partCount: number
): string {
  const suffix = partCount > 1 ? `-p${part}` : ''
  return `${bookDestDir(book)}/${bookFileBase(book)}${suffix}.md`
}

export function displayChapterTitle(chapter: Chapter, index: number): string {
  return (chapter.customTitle || chapter.title || '').trim() || `第 ${index + 1} 章`
}

export function getChapterSentences(book: BookData, chapter: Chapter): string[] {
  const all = book.sentences || []
  const start = Math.max(0, Math.min(all.length, chapter.startIndex || 0))
  const count = Math.max(0, chapter.sentenceCount || 0)
  return all.slice(start, start + count).map((sentence) => sentence ?? '')
}

export function chapterChars(sentences: string[]): number {
  return sentences.reduce((sum, sentence) => sum + sentence.length, 0)
}

export function yamlString(value: string): string {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** 章 hash 必须覆盖书名/作者/章标题，否则改元信息不会触发 stale，导出文件里仍是旧信息 */
export function chapterContentHash(
  book: Pick<BookData, 'title' | 'author'>,
  title: string,
  sentences: string[]
): string {
  return hashSentences([book.title, book.author || '', title, ...sentences])
}

export function isReferenceChapter(title: string): boolean {
  return REFERENCE_TITLE_RE.test((title || '').trim())
}

export interface WikiBookChapterEntry {
  chapter: Chapter
  index: number
  key: string
  title: string
  sentences: string[]
  chars: number
  contentHash: string
}

/** 由书与章构造导出条目（预览与导出共用同一套标题/hash 口径） */
export function buildChapterEntry(book: BookData, chapter: Chapter, index: number): WikiBookChapterEntry {
  const sentences = getChapterSentences(book, chapter)
  const title = displayChapterTitle(chapter, index)
  return {
    chapter,
    index,
    key: chapterKey(chapter, index),
    title,
    sentences,
    chars: chapterChars(sentences),
    contentHash: chapterContentHash(book, title, sentences)
  }
}

export interface WikiBookPack {
  entries: WikiBookChapterEntry[]
  chars: number
}

/**
 * 按章边界把整本书打包成尽量少的文件。
 * maxChars <= 0 时整本一个文件；单个超长章不拆开，允许独占一个文件。
 */
export function packChapters(entries: WikiBookChapterEntry[], maxChars: number): WikiBookPack[] {
  if (entries.length === 0) return []
  const total = entries.reduce((sum, entry) => sum + entry.chars, 0)
  if (!Number.isFinite(maxChars) || maxChars <= 0 || total <= maxChars) {
    return [{ entries, chars: total }]
  }
  const partCount = Math.max(1, Math.ceil(total / maxChars))
  const target = total / partCount
  const packs: WikiBookPack[] = []
  let current: WikiBookChapterEntry[] = []
  let chars = 0
  for (const entry of entries) {
    if (
      current.length > 0 &&
      (chars + entry.chars > maxChars || (chars >= target && chars + entry.chars > target))
    ) {
      packs.push({ entries: current, chars })
      current = []
      chars = 0
    }
    current.push(entry)
    chars += entry.chars
  }
  if (current.length > 0) packs.push({ entries: current, chars })
  return packs
}

export interface BuildBookMarkdownParams {
  book: BookData
  entries: WikiBookChapterEntry[]
  part: number
  partCount: number
  exportedAt: string
  appVersion: string
}

/** 整本书源 Markdown：一本书一个文件，章标题作为二级小节 */
export function buildBookMarkdown(params: BuildBookMarkdownParams): string {
  const { book, entries, part, partCount, exportedAt, appVersion } = params
  const title = (book.title || '').trim() || book.id
  const contentHash = hashSentences(entries.flatMap((entry) => [entry.key, entry.title, ...entry.sentences]))
  const frontmatter = [
    '---',
    'schemaVersion: 1',
    'generatedBy: ting-ear',
    'tingEar: true',
    `bookId: ${yamlString(book.id)}`,
    `bookTitle: ${yamlString(book.title)}`,
    `bookAuthor: ${yamlString(book.author || '')}`,
    `chapterCount: ${entries.length}`,
    `part: ${part}`,
    `partCount: ${partCount}`,
    `contentHash: ${yamlString(contentHash)}`,
    `exportedAt: ${yamlString(exportedAt)}`,
    `appVersion: ${yamlString(appVersion)}`,
    'chapters:',
    ...entries.map((entry) => `  - ${yamlString(`${entry.key} | ${entry.title}`)}`),
    '---',
    ''
  ].join('\n')
  const body = entries.map((entry) => `## ${entry.title}\n\n${entry.sentences.join('\n')}`).join('\n\n')
  return `${frontmatter}# ${title}\n\n${body}\n`
}

function sameProject(record: WikiSyncBookRecord | undefined, projectRoot: string): boolean {
  const saved = normalizeProjectRoot(record?.projectRoot || '')
  const current = normalizeProjectRoot(projectRoot)
  return Boolean(saved && current && saved === current)
}

/** 账本记的导出文件是否仍真实存在于项目目录（防止用户在 Wiki 侧删掉后仍显示已导出） */
function exportedPathsExist(projectRoot: string, paths: string[]): boolean {
  const root = resolve(projectRoot)
  return paths.every((path) => {
    const abs = resolve(root, path)
    if (abs !== root && !abs.startsWith(`${root}${sep}`)) return false
    return existsSync(abs)
  })
}

function resolveStatus(
  contentHash: string,
  record: WikiSyncBookRecord | undefined,
  key: string,
  projectRoot: string,
  expectedPaths: string[]
): WikiChapterSyncStatus {
  const saved = record?.chapters?.[key]
  if (!saved) return 'notExported'
  // 账本记的是别的项目：旧文件不在当前项目里，视为未导出（重新导出即可，不必 force）
  if (!sameProject(record, projectRoot)) return 'notExported'
  if (saved.status === 'error') return 'error'
  if (saved.contentHash !== contentHash) return 'stale'
  const savedPaths = saved.paths || []
  if (expectedPaths.length === 0) {
    if (savedPaths.length === 0) return 'exported'
    return exportedPathsExist(projectRoot, savedPaths) ? 'exported' : 'notExported'
  }
  const pathsMatch =
    savedPaths.length === expectedPaths.length && expectedPaths.every((path) => savedPaths.includes(path))
  // hash 相同但文件集合变了（改上限/勾选/旧版按章文件）：需要重导并提示残留
  if (!pathsMatch) return 'stale'
  // 文件集合一致，但源文件可能已被删除：不能继续宣称「已导出」
  return exportedPathsExist(projectRoot, expectedPaths) ? 'exported' : 'notExported'
}

/** 导出预览：章状态、字符量、默认勾选与整本书源文件路径 */
export function buildWikiExportPreview(
  book: BookData,
  syncBook: WikiSyncBookRecord | undefined,
  maxChars: number,
  projectRoot: string
): WikiExportPreview {
  const chapters: WikiExportChapterPreview[] = []
  const entries: WikiBookChapterEntry[] = []
  let totalChars = 0
  let alreadyExported = 0
  let stale = 0
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 0

  book.chapters.forEach((chapter, index) => {
    const sentences = getChapterSentences(book, chapter)
    const chars = chapterChars(sentences)
    const key = chapterKey(chapter, index)
    const title = displayChapterTitle(chapter, index)
    const contentHash = chapterContentHash(book, title, sentences)
    let excludeReason: 'reference' | 'empty' | undefined
    if (sentences.length === 0) excludeReason = 'empty'
    else if (isReferenceChapter(title)) excludeReason = 'reference'
    if (sentences.length > 0) {
      entries.push({ chapter, index, key, title, sentences, chars, contentHash })
    }
    totalChars += chars
    chapters.push({
      chapterKey: key,
      chapterIndex: index,
      chapterTitle: title,
      sentenceCount: sentences.length,
      chars,
      status: 'notExported',
      contentHash,
      excludeReason
    })
  })

  const packs = packChapters(entries, limit)
  const filePaths = packs.map((_, index) => exportRelPath(book, index + 1, packs.length))
  chapters.forEach((item) => {
    item.status = resolveStatus(item.contentHash, syncBook, item.chapterKey, projectRoot, filePaths)
    if (item.status === 'exported') alreadyExported += 1
    if (item.status === 'stale') stale += 1
  })

  const leftover = new Set<string>()
  if (sameProject(syncBook, projectRoot)) {
    for (const path of syncBook?.leftoverPaths || []) leftover.add(path)
    for (const record of Object.values(syncBook?.chapters || {})) {
      for (const path of record.paths || []) {
        if (!filePaths.includes(path)) leftover.add(path)
      }
    }
  }

  return {
    ok: true,
    bookId: book.id,
    bookTitle: book.title,
    totalChars,
    estimatedTokens: Math.ceil(totalChars / 1.5),
    chapters,
    alreadyExported,
    stale,
    fileParts: packs.length,
    filePaths,
    projectRoot,
    destDir: bookDestDir(book),
    leftoverPaths: leftover.size > 0 ? Array.from(leftover).sort() : undefined
  }
}
