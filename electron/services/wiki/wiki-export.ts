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

export function safeBookDirName(bookId: string): string {
  return /^[A-Za-z0-9._-]+$/.test(bookId) ? bookId : `b-${hashSentences([bookId])}`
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

/** 按句边界拆包；单句超限时整句保留，不截断 */
export function splitSentencesByChars(sentences: string[], maxChars: number): string[][] {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return [sentences]
  const groups: string[][] = []
  let current: string[] = []
  let length = 0
  for (const sentence of sentences) {
    const extra = sentence.length + (current.length > 0 ? 1 : 0)
    if (current.length > 0 && length + extra > maxChars) {
      groups.push(current)
      current = []
      length = 0
    }
    current.push(sentence)
    length += current.length === 1 ? sentence.length : extra
  }
  if (current.length > 0) groups.push(current)
  return groups.length > 0 ? groups : [[]]
}

/** 导出文件的相对路径（posix，相对 projectRoot） */
export function exportRelPath(
  bookId: string,
  chapter: Chapter,
  index: number,
  part: number,
  partCount: number
): string {
  const base = `ch-${index}-${chapter.startIndex}-${chapter.sentenceCount}`
  const suffix = partCount > 1 ? `-p${part}` : ''
  return `raw/sources/ting-ear/books/${safeBookDirName(bookId)}/${base}${suffix}.md`
}

export function yamlString(value: string): string {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export interface BuildChapterMarkdownParams {
  book: BookData
  chapter: Chapter
  chapterIndex: number
  sentences: string[]
  part: number
  partCount: number
  exportedAt: string
  appVersion: string
  /** 整章 hash（各分包共用，便于按章判 stale） */
  contentHash: string
}

export function buildChapterMarkdown(params: BuildChapterMarkdownParams): string {
  const { book, chapter, chapterIndex, sentences, part, partCount, exportedAt, appVersion, contentHash } = params
  const title = displayChapterTitle(chapter, chapterIndex)
  const frontmatter = [
    '---',
    'schemaVersion: 1',
    'generatedBy: ting-ear',
    'tingEar: true',
    `bookId: ${yamlString(book.id)}`,
    `bookTitle: ${yamlString(book.title)}`,
    `bookAuthor: ${yamlString(book.author || '')}`,
    `chapterKey: ${yamlString(chapterKey(chapter, chapterIndex))}`,
    `chapterIndex: ${chapterIndex}`,
    `chapterTitle: ${yamlString(title)}`,
    `sentenceStart: ${chapter.startIndex}`,
    `sentenceCount: ${chapter.sentenceCount}`,
    `contentHash: ${yamlString(contentHash)}`,
    `part: ${part}`,
    `partCount: ${partCount}`,
    `exportedAt: ${yamlString(exportedAt)}`,
    `appVersion: ${yamlString(appVersion)}`,
    '---',
    ''
  ].join('\n')
  const body = sentences.join('\n')
  return `${frontmatter}# ${title}\n\n${body}\n`
}

export function isReferenceChapter(title: string): boolean {
  return REFERENCE_TITLE_RE.test((title || '').trim())
}

function resolveStatus(
  contentHash: string,
  record: WikiSyncBookRecord | undefined,
  key: string
): WikiChapterSyncStatus {
  const saved = record?.chapters?.[key]
  if (!saved) return 'notExported'
  if (saved.status === 'error') return 'error'
  return saved.contentHash === contentHash ? 'exported' : 'stale'
}

/** 导出预览：章状态、字符量、默认勾选 */
export function buildWikiExportPreview(
  book: BookData,
  syncBook: WikiSyncBookRecord | undefined,
  chunkChars: number
): WikiExportPreview {
  const chapters: WikiExportChapterPreview[] = []
  let totalChars = 0
  let alreadyExported = 0
  let stale = 0
  const limit = Number.isFinite(chunkChars) && chunkChars > 0 ? chunkChars : 0

  book.chapters.forEach((chapter, index) => {
    const sentences = getChapterSentences(book, chapter)
    const chars = chapterChars(sentences)
    const key = chapterKey(chapter, index)
    const contentHash = hashSentences(sentences)
    const status = resolveStatus(contentHash, syncBook, key)
    const title = displayChapterTitle(chapter, index)
    const parts = limit > 0 ? splitSentencesByChars(sentences, limit).length : 1
    let excludeReason: 'reference' | 'empty' | undefined
    if (sentences.length === 0) excludeReason = 'empty'
    else if (isReferenceChapter(title)) excludeReason = 'reference'
    if (status === 'exported') alreadyExported += 1
    if (status === 'stale') stale += 1
    totalChars += chars
    chapters.push({
      chapterKey: key,
      chapterIndex: index,
      chapterTitle: title,
      sentenceCount: sentences.length,
      chars,
      parts,
      status,
      contentHash,
      defaultSelected: status !== 'exported' && !excludeReason,
      excludeReason
    })
  })

  return {
    ok: true,
    bookId: book.id,
    bookTitle: book.title,
    totalChars,
    estimatedTokens: Math.ceil(totalChars / 1.5),
    chapters,
    alreadyExported,
    stale
  }
}
