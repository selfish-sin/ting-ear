import type { BookData } from '../global'

export const FULL_BOOK_CACHE_LIMIT = 3

/** Keep shelf metadata without retaining any full-text/version arrays. */
export function bookStub(book: BookData): BookData {
  return {
    id: book.id, title: book.title, author: book.author, originalTitle: book.originalTitle,
    coverPath: book.coverPath, coverSource: book.coverSource,
    filePath: book.filePath, format: book.format, addedAt: book.addedAt,
    lastReadAt: book.lastReadAt, isCompleted: book.isCompleted,
    currentSentenceIndex: book.currentSentenceIndex, currentChapterIndex: book.currentChapterIndex,
    progressPercent: book.progressPercent,
    sentenceCount: book.sentences.length || book.sentenceCount,
    chapterCount: book.chapters.length || book.chapterCount,
    sentences: [], chapters: []
  }
}
