import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { BookData, Chapter, WikiSyncBookRecord } from '../src/global'
import {
  bookFolderName,
  buildBookMarkdown,
  buildWikiExportPreview,
  exportRelPath,
  packChapters,
  sanitizeSegment,
  yamlString,
  type WikiBookChapterEntry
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

/** 真实项目目录：exported 判定现在要核对文件是否真的存在 */
const ROOT = mkdtempSync(join(tmpdir(), 'tingear-wiki-export-'))
process.on('exit', () => {
  rmSync(ROOT, { recursive: true, force: true })
})

function touch(relPath: string): void {
  const abs = resolve(ROOT, relPath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, 'x', 'utf-8')
}

function entry(book: BookData, index: number): WikiBookChapterEntry {
  const ch = book.chapters[index]
  const sentences = book.sentences.slice(ch.startIndex, ch.startIndex + ch.sentenceCount)
  return {
    chapter: ch,
    index,
    key: `${index}:${ch.startIndex}:${ch.sentenceCount}`,
    title: ch.title,
    sentences,
    chars: sentences.reduce((sum, s) => sum + s.length, 0),
    contentHash: `hash-${index}`
  }
}

test('书源路径使用可读书名，保留书 ID 前八位防同名覆盖', () => {
  const book = makeBook([chapter('第一章', 10, 5)], [])
  assert.equal(bookFolderName(book), '测试书-book-1')
  assert.equal(
    exportRelPath(book, 2, 2),
    'raw/sources/ting-ear/books/测试书-book-1/测试书-p2.md'
  )
  assert.equal(exportRelPath(book, 1, 1), 'raw/sources/ting-ear/books/测试书-book-1/测试书.md')
})

test('文件名净化 Windows 非法字符并保留可读性', () => {
  assert.equal(sanitizeSegment('a/b:c"d', 'book'), 'a-b-c-d')
  assert.equal(sanitizeSegment('   ', 'book'), 'book')
  assert.equal(sanitizeSegment('CON', 'book'), 'book')
  const book = { ...makeBook([], []), title: 'a/b:c"d' }
  assert.equal(bookFolderName(book), 'a-b-c-d-book-1')
})

test('整本书源 Markdown 含全书标题、章小节与章清单', () => {
  const sentences = ['甲', '乙', '丙', '丁']
  const book = makeBook([chapter('第一章', 0, 2), chapter('第二章', 2, 2)], sentences)
  const markdown = buildBookMarkdown({
    book,
    entries: [entry(book, 0), entry(book, 1)],
    part: 1,
    partCount: 2,
    exportedAt: '2026-11-20T00:00:00.000Z',
    appVersion: '1.0.0'
  })
  assert.match(markdown, /^---\n/)
  assert.match(markdown, /bookTitle: "测试书"/)
  assert.match(markdown, /chapterCount: 2/)
  assert.match(markdown, /partCount: 2/)
  assert.match(markdown, /# 测试书/)
  assert.match(markdown, /## 第一章\n\n甲\n乙/)
  assert.match(markdown, /## 第二章\n\n丙\n丁/)
  assert.match(markdown, /- "0:0:2 \| 第一章"/)
})

test('YAML 字符串转义反斜杠与双引号', () => {
  assert.equal(yamlString('a"b\\c'), '"a\\"b\\\\c"')
  const book = makeBook([chapter('标题"含引号"', 0, 1)], ['正文'])
  const markdown = buildBookMarkdown({
    book,
    entries: [entry(book, 0)],
    part: 1,
    partCount: 1,
    exportedAt: '2026-11-20T00:00:00.000Z',
    appVersion: '1.0.0'
  })
  assert.match(markdown, /## 标题"含引号"/)
  assert.match(markdown, /"0:0:1 \| 标题\\"含引号\\""/)
})

test('按章边界打包：不超上限时不拆，超上限时平均分且不拆章', () => {
  const book = makeBook(
    [chapter('一', 0, 1), chapter('二', 1, 1), chapter('三', 2, 1)],
    ['甲甲甲甲', '乙乙乙乙', '丙丙丙丙']
  )
  const entries = [entry(book, 0), entry(book, 1), entry(book, 2)]
  assert.equal(packChapters(entries, 0).length, 1)
  assert.equal(packChapters(entries, 100).length, 1)
  const packs = packChapters(entries, 9)
  assert.equal(packs.length, 2)
  assert.equal(packs[0].entries.length, 2)
  assert.equal(packs[1].entries.length, 1)
  // 单章超过上限也不拆开
  assert.equal(packChapters([entries[0]], 2).length, 1)
})

test('预览按整本计算文件数、路径与章状态', () => {
  const book = makeBook([chapter('第一章', 0, 2), chapter('空章', 2, 0), chapter('**参考文献', 2, 0)], ['甲', '乙'])
  const empty = buildWikiExportPreview(book, undefined, 0, 'D:/wiki')
  assert.equal(empty.ok, true)
  assert.equal(empty.fileParts, 1)
  assert.deepEqual(empty.filePaths, ['raw/sources/ting-ear/books/测试书-book-1/测试书.md'])
  assert.equal(empty.destDir, 'raw/sources/ting-ear/books/测试书-book-1')
  assert.equal(empty.chapters[0].status, 'notExported')
  assert.equal(empty.chapters[1].excludeReason, 'empty')
  assert.equal(empty.alreadyExported, 0)
})

test('账本 hash 相同时标记已导出，不同时标记内容已变', () => {
  const sentences = ['甲', '乙']
  const chapters = [chapter('第一章', 0, 2)]
  const book = makeBook(chapters, sentences)
  const initial = buildWikiExportPreview(book, undefined, 0, ROOT)
  // 真导出过的文件必须在盘上，才配叫「已导出」
  initial.filePaths.forEach(touch)
  const record: WikiSyncBookRecord = {
    bookId: book.id,
    bookTitle: book.title,
    projectRoot: ROOT,
    exportedAt: '2026-11-20T00:00:00.000Z',
    chapters: {
      '0:0:2': {
        chapterKey: '0:0:2',
        chapterIndex: 0,
        chapterTitle: '第一章',
        contentHash: initial.chapters[0].contentHash,
        paths: initial.filePaths.slice(),
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  const synced = buildWikiExportPreview(book, record, 0, ROOT)
  assert.equal(synced.chapters[0].status, 'exported')
  assert.equal(synced.alreadyExported, 1)

  const changed = makeBook(chapters, ['甲', '乙丙'])
  const stale = buildWikiExportPreview(changed, record, 0, ROOT)
  assert.equal(stale.chapters[0].status, 'stale')
  assert.equal(stale.stale, 1)
})

test('源文件在 Wiki 侧被删后不再算已导出', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲', '乙'])
  const initial = buildWikiExportPreview(book, undefined, 0, ROOT)
  initial.filePaths.forEach(touch)
  const record: WikiSyncBookRecord = {
    bookId: book.id,
    bookTitle: book.title,
    projectRoot: ROOT,
    exportedAt: '2026-11-20T00:00:00.000Z',
    chapters: {
      '0:0:2': {
        chapterKey: '0:0:2',
        chapterIndex: 0,
        chapterTitle: '第一章',
        contentHash: initial.chapters[0].contentHash,
        paths: initial.filePaths.slice(),
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  assert.equal(buildWikiExportPreview(book, record, 0, ROOT).chapters[0].status, 'exported')
  for (const path of initial.filePaths) rmSync(resolve(ROOT, path), { force: true })
  const afterDelete = buildWikiExportPreview(book, record, 0, ROOT)
  assert.equal(afterDelete.chapters[0].status, 'notExported')
  assert.equal(afterDelete.alreadyExported, 0)
})

test('改书名或作者也会触发 stale', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲', '乙'])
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
        contentHash: buildWikiExportPreview(book, undefined, 0, 'D:/wiki').chapters[0].contentHash,
        paths: ['raw/sources/ting-ear/books/测试书-book-1/测试书.md'],
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  const authorChanged = { ...book, author: '新作者' } as BookData
  assert.equal(buildWikiExportPreview(authorChanged, record, 0, 'D:/wiki').chapters[0].status, 'stale')
  const titleChanged = { ...book, title: '新书名' } as BookData
  assert.equal(buildWikiExportPreview(titleChanged, record, 0, 'D:/wiki').chapters[0].status, 'stale')
})

test('换 Wiki 项目后旧账本不再算已导出', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲', '乙'])
  const sourcePreview = buildWikiExportPreview(book, undefined, 0, ROOT)
  sourcePreview.filePaths.forEach(touch)
  const record: WikiSyncBookRecord = {
    bookId: book.id,
    bookTitle: book.title,
    projectRoot: ROOT,
    exportedAt: '2026-11-20T00:00:00.000Z',
    chapters: {
      '0:0:2': {
        chapterKey: '0:0:2',
        chapterIndex: 0,
        chapterTitle: '第一章',
        contentHash: sourcePreview.chapters[0].contentHash,
        paths: sourcePreview.filePaths.slice(),
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  assert.equal(buildWikiExportPreview(book, record, 0, 'D:/wiki-b').chapters[0].status, 'notExported')
  assert.equal(buildWikiExportPreview(book, record, 0, ROOT).chapters[0].status, 'exported')
})

test('旧版按章文件与新整本路径不一致时标 stale 并保留残留提醒', () => {
  const book = makeBook([chapter('第一章', 0, 2)], ['甲', '乙'])
  const oldPath = 'raw/sources/ting-ear/books/book-1/ch-0-0-2.md'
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
        contentHash: buildWikiExportPreview(book, undefined, 0, 'D:/wiki').chapters[0].contentHash,
        paths: [oldPath],
        status: 'exported',
        exportedAt: '2026-11-20T00:00:00.000Z'
      }
    }
  }
  const preview = buildWikiExportPreview(book, record, 0, 'D:/wiki')
  assert.equal(preview.chapters[0].status, 'stale')
  assert.deepEqual(preview.leftoverPaths, [oldPath])
})
