import type { BookData, BookPatch } from '../global'
import { normalizeBookTitle } from './bookData'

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

