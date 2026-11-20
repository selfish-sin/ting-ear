import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BookData, Chapter, WikiSyncBookRecord } from '../src/global'
import {
  buildChapterMarkdown,
  buildWikiExportPreview,
  exportRelPath,
  splitSentencesByChars,
  yamlString
} from '../electron/services/wiki/wiki-export'

function chapter(title: string, startIndex: number, sentenceCount: number): Chapter {
  return { title, startIndex, sentenceCount }
}

function makeBook(chapters: Chapter[], sentences: string[]): BookData {
  return {
    id: 'book-1',
    title: '测试书',
    author: '作者',
    sentences,
    chapters
  } as unknown as BookData
}

test('导出文件名只含 ASCII 安全 id，chapterKey 保留在 frontmatter', () => {
  const ch = chapter('第一章', 10, 5)
  const path = exportRelPath('book-1', ch, 2, 1, 2)
  assert.equal(path, 'raw/sources/ting-ear/books/book-1/ch-2-10-5-p1.md')
  const markdown = buildChapterMarkdown({
    book: makeBook([ch], Array.from({ length: 20 }, (_, i) => `句子${i}`)),
    chapter: ch,
    chapterIndex: 2,
    sentences: ['一', '二'],
    part: 1,
    partCount: 2,
    exportedAt: '2026-11-20T00:00:00.000Z',
    appVersion: '1.0.0',
    contentHash: 'abc123'
  })
  assert.match(markdown, /chapterKey: "2:10:5"/)
  assert.match(markdown, /part: 1/)
  assert.match(markdown, /partCount: 2/)
  assert.match(markdown, /contentHash: "abc123"/)
  assert.match(markdown, /# 第一章/)
})

test('YAML 字符串转义反斜杠与双引号', () => {
  assert.equal(yamlString('a"b\\c'), '"a\\"b\\\\c"')
  const ch = chapter('标题"含引号"', 0, 1)
  const markdown = buildChapterMarkdown({
    book: makeBook([ch], ['正文']),
    chapter: ch,
    chapterIndex: 0,
    sentences: ['正文'],
    part: 1,
    partCount: 1,
    exportedAt: '2026-11-20T00:00:00.000Z',
    appVersion: '1.0.0',
    contentHash: 'h'
  })
  assert.match(markdown, /chapterTitle: "标题\\"含引号\\""/)
})

test('按句边界拆包，不拆开单句；超长单句整句保留', () => {
  assert.deepEqual(splitSentencesByChars(['aaaa', 'bbbb', 'cc'], 5), [['aaaa'], ['bbbb'], ['cc']])
  assert.deepEqual(splitSentencesByChars(['aa', 'bb'], 100), [['aa', 'bb']])
  assert.deepEqual(splitSentencesByChars(['这是一个很长很长的句子'], 5), [['这是一个很长很长的句子']])
  assert.deepEqual(splitSentencesByChars([], 10), [[]])
})

test('预览计算字符、拆分数与默认勾选，参考文献与空章默认不选', () => {
  const sentences = ['第一句', '第二句', '第三句', '第四句']
  const chapters = [chapter('第一章', 0, 3), chapter('参考文献', 3, 1)]
  const book = makeBook(chapters, sentences)
  const preview = buildWikiExportPreview(book, undefined, 5, 'D:/wiki')
  assert.equal(preview.ok, true)
  assert.equal(preview.chapters.length, 2)
  assert.equal(preview.chapters[0].chars, 9)
  assert.equal(preview.chapters[0].parts, 3)
  assert.equal(preview.chapters[0].defaultSelected, true)
  assert.equal(preview.chapters[1].excludeReason, 'reference')
  assert.equal(preview.chapters[1].defaultSelected, false)
})

test('账本 hash 相同时标记已导出，不同时标记内容已变', () => {
  const sentences = ['甲', '乙']
  const chapters = [chapter('第一章', 0, 2)]
  const book = makeBook(chapters, sentences)
  const initial = buildWikiExportPreview(book, undefined, 0, 'D:/wiki')
  const record: WikiSyncBookRecord = {
    bookId: book.id,
    bookTitle: book.title,
    projectRoot: 'D:/wiki',
    exportedAt: '2026-11-20T00:00:00.000Z',
    chapters: {
      '0:0:2': {
        chapterKey: '0:0:2',
        chapterIndex: 0,
        chapterTitle: '第一章',
        contentHash: initial.chapters[0].contentHash,
        paths: ['raw/sources/ting-ear/books/book-1/ch-0-0-2.md'],
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  const synced = buildWikiExportPreview(book, record, 0, 'D:/wiki')
  assert.equal(synced.chapters[0].status, 'exported')
  assert.equal(synced.chapters[0].defaultSelected, false)
  assert.equal(synced.alreadyExported, 1)

  const changed = makeBook(chapters, ['甲', '乙丙'])
  const stale = buildWikiExportPreview(changed, record, 0, 'D:/wiki')
  assert.equal(stale.chapters[0].status, 'stale')
  assert.equal(stale.chapters[0].defaultSelected, true)
  assert.equal(stale.stale, 1)
})

function exportedRecord(book: BookData, projectRoot: string, paths: string[]): WikiSyncBookRecord {
  const chapter = book.chapters[0]
  const preview = buildWikiExportPreview(book, undefined, 0, projectRoot)
  return {
    bookId: book.id,
    bookTitle: book.title,
    projectRoot,
    exportedAt: '2026-11-20T00:00:00.000Z',
    chapters: {
      '0:0:2': {
        chapterKey: '0:0:2',
        chapterIndex: 0,
        chapterTitle: chapter.title,
        contentHash: preview.chapters[0].contentHash,
        paths,
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
}

test('换 Wiki 项目后旧账本不再算已导出（P0）', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲', '乙'])
  const record = exportedRecord(book, 'D:/wiki-a', ['raw/sources/ting-ear/books/book-1/ch-0-0-2.md'])
  const preview = buildWikiExportPreview(book, record, 0, 'D:/wiki-b')
  assert.equal(preview.chapters[0].status, 'notExported')
  assert.equal(preview.chapters[0].defaultSelected, true)
  assert.equal(preview.alreadyExported, 0)

  const sameRoot = buildWikiExportPreview(book, record, 0, 'D:/wiki-a')
  assert.equal(sameRoot.chapters[0].status, 'exported')

  const failed = {
    ...record,
    chapters: { ...record.chapters, '0:0:2': { ...record.chapters['0:0:2'], status: 'error' as const } }
  }
  assert.equal(buildWikiExportPreview(book, failed, 0, 'D:/wiki-b').chapters[0].status, 'notExported')
  assert.equal(buildWikiExportPreview(book, failed, 0, 'D:/wiki-a').chapters[0].status, 'error')
})

test('只改章节标题也会触发 stale', () => {
  const sentences = ['甲', '乙']
  const book = makeBook([chapter('第一章', 0, 2)], sentences)
  const record = exportedRecord(book, 'D:/wiki', ['raw/sources/ting-ear/books/book-1/ch-0-0-2.md'])
  const renamed = makeBook([chapter('第一章（修订）', 0, 2)], sentences)
  const preview = buildWikiExportPreview(renamed, record, 0, 'D:/wiki')
  assert.equal(preview.chapters[0].status, 'stale')
  assert.equal(preview.chapters[0].defaultSelected, true)
})

test('分包集合变化时标记 stale 并列出残留旧分包', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲甲甲甲', '乙乙乙乙'])
  const oldPath = 'raw/sources/ting-ear/books/book-1/ch-0-0-2.md'
  const record = exportedRecord(book, 'D:/wiki', [oldPath])
  // 限制 5 字后应拆成 2 个文件，旧单文件成为残留
  const preview = buildWikiExportPreview(book, record, 5, 'D:/wiki')
  assert.equal(preview.chapters[0].status, 'stale')
  assert.equal(preview.chapters[0].parts, 2)
  assert.deepEqual(preview.chapters[0].leftoverPaths, [oldPath])
})
