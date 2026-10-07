import type { BookData } from '../../src/global'
import { generatePseudoStructure, normalizeBookData } from '../../src/utils/bookData'

export function testBook(id = 'book-a'): BookData {
  const sentences = Array.from({ length: 4 }, (_, i) => `第${i + 1}句含有足够的测试内容，用于验证持久化与全局句索引保持不变。`)
  const chapters = [{ title: '第一章', startIndex: 0, sentenceCount: 2 }, { title: '第二章', startIndex: 2, sentenceCount: 2 }]
  return normalizeBookData({
    id, title: id, author: '作者', filePath: `${id}.txt`, format: 'txt',
    sentences, chapters, ...generatePseudoStructure(sentences, chapters),
    currentSentenceIndex: 1, currentChapterIndex: 0, progressPercent: 25,
    isCompleted: false, addedAt: '2026-01-01T00:00:00Z', lastReadAt: '2026-01-02T00:00:00Z',
    editHistory: [{ id: 'record-a', type: 'manual', label: '修改', timestamp: '2026-01-03T00:00:00Z', sentences, sentenceCount: 4 }]
  })!
}
