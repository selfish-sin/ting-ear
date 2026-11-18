import assert from 'node:assert/strict'
import { buildNotesMarkdown } from '../electron/utils/notesMarkdown'
import type { Bookmark } from '../src/global'

console.log('\nNotes markdown')

function entry(overrides: Partial<Bookmark>): Bookmark {
  return {
    id: 'id',
    bookId: 'book-a',
    bookTitle: '书甲',
    sentenceIndex: 0,
    chapterIndex: 0,
    content: '整句正文',
    note: '',
    createdAt: '2026-11-01T10:00:00.000Z',
    ...overrides
  }
}

const markdown = buildNotesMarkdown(
  [
    entry({ id: '1', sentenceIndex: 20, chapterIndex: 2, content: '第二十句正文', note: '这里要记住' }),
    entry({
      id: '2',
      sentenceIndex: 5,
      chapterIndex: 0,
      kind: 'note',
      quote: '选中的那段话',
      content: '第五句所在的整句正文'
    }),
    entry({ id: '3', bookId: 'book-b', bookTitle: '书乙', sentenceIndex: 1, chapterIndex: -1, content: '另一本的句子' })
  ],
  new Date('2026-11-18T21:04:00')
)

assert.ok(markdown.startsWith('# 听伴读书笔记\n'), 'exports a level-1 title first')
assert.ok(
  markdown.includes('共 3 条（笔记 1 / 书签 2）｜涉及 2 本书'),
  'header counts notes, bookmarks and books'
)
assert.ok(markdown.includes('导出时间：2026-11-18 21:04'), 'header keeps export time')
assert.ok(markdown.includes('## 《书甲》') && markdown.includes('## 《书乙》'), 'groups by book')

const bookAStart = markdown.indexOf('## 《书甲》')
const bookBStart = markdown.indexOf('## 《书乙》')
const fifth = markdown.indexOf('第 6 句 · 笔记')
const twentyFirst = markdown.indexOf('第 21 句 · 书签')
assert.ok(fifth > bookAStart && twentyFirst > fifth && bookBStart > twentyFirst, 'sorts by sentence inside a book')

assert.ok(markdown.includes('> 选中的那段话'), 'note uses the selected quote')
assert.ok(!markdown.includes('> 第五句所在的整句正文'), 'note does not fall back to the whole sentence when quote exists')
assert.ok(markdown.includes('> 整句正文') || markdown.includes('> 第二十句正文'), 'bookmark falls back to the sentence')
assert.ok(markdown.includes('**我的批注**：这里要记住'), 'renders the user annotation')
assert.ok(markdown.includes('章未定'), 'handles unknown chapter index')
console.log('  ok groups, sorts and renders notes in markdown')

const empty = buildNotesMarkdown([], new Date('2026-11-18T00:00:00'))
assert.ok(empty.includes('共 0 条') && empty.includes('（没有可导出的记录）'), 'handles an empty library')
console.log('  ok handles an empty library')
