import type { BookData } from '../global'
import { chapterDisplayTitle, chapterKey } from './bookData'

/** 记忆的 quote 是口述证据，只用可核实的来源章定位正文。 */
export function resolveTranscriptChapter(
  book: Pick<BookData, 'id' | 'chapters'>,
  evidence: { bookId: string; chapterKey?: string; chapterTitle?: string }
): number {
  if (book.id !== evidence.bookId) return -1
  const keyed = evidence.chapterKey
    ? book.chapters.findIndex((chapter, index) => chapterKey(chapter, index) === evidence.chapterKey)
    : -1
  if (keyed >= 0) return keyed
  if (!evidence.chapterTitle) return -1
  const matched = book.chapters
    .map((chapter, index) => ({ chapter, index }))
    .filter(({ chapter }) => chapterDisplayTitle(chapter) === evidence.chapterTitle)
  return matched.length === 1 ? matched[0].index : -1
}
