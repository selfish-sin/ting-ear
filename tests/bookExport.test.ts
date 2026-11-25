import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import type { BookData, Block, StructuredChapter } from '../src/global'
import {
  buildBookExport,
  buildEpubBuffer,
  collectExportChapters,
  isBookExportFormatChoice,
  renderHtml,
  renderMarkdown,
  renderTxt,
  resolveExportFormat,
  sanitizeExportFileName
} from '../electron/services/book-export'
import { testBook } from './helpers/books'

test('resolveExportFormat follows text source formats and falls back to Markdown', () => {
  assert.equal(resolveExportFormat('txt', 'auto'), 'txt')
  assert.equal(resolveExportFormat('MD', 'auto'), 'markdown')
  assert.equal(resolveExportFormat('html', 'auto'), 'html')
  assert.equal(resolveExportFormat('htm', 'auto'), 'html')
  assert.equal(resolveExportFormat('epub', 'auto'), 'epub')
  assert.equal(resolveExportFormat('docx', 'auto'), 'markdown')
  assert.equal(resolveExportFormat('pdf', 'auto'), 'markdown')
  assert.equal(resolveExportFormat('mobi', 'auto'), 'markdown')
  assert.equal(resolveExportFormat('epub', 'txt'), 'txt')
  assert.equal(isBookExportFormatChoice('auto'), true)
  assert.equal(isBookExportFormatChoice('html'), false)
  assert.equal(isBookExportFormatChoice('bogus'), false)
})

test('collectExportChapters uses structure blocks and skips the chapter title heading', () => {
  const book = testBook()
  const structure = book.structure as StructuredChapter[]
  const first = structure[0]
  const blocks: Block[] = [
    { blockId: 'h', type: 'heading', level: 1, text: '第一章', ttsSkip: false, sentenceRange: [0, 0] },
    { blockId: 'p', type: 'paragraph', text: '普通段落。', ttsSkip: false, sentenceRange: [0, 1] },
    { blockId: 'q', type: 'quote', text: '引用句。', ttsSkip: false, sentenceRange: [1, 2] },
    { blockId: 'l', type: 'list', text: '条目一\n条目二', ttsSkip: false, sentenceRange: [2, 2] },
    {
      blockId: 't',
      type: 'table',
      text: '表一',
      ttsSkip: false,
      sentenceRange: [2, 2],
      meta: { table: JSON.stringify({ rows: [['名称', '值'], ['甲', '1']], header: true, caption: '表一' }) }
    }
  ]
  const patched: BookData = {
    ...book,
    structure: [{ ...first, blocks }, structure[1]]
  }
  const chapters = collectExportChapters(patched)
  assert.equal(chapters.length, 2)
  assert.equal(chapters[0].title, '第一章')
  assert.deepEqual(
    chapters[0].blocks.map((block) => block.kind),
    ['paragraph', 'quote', 'list', 'table']
  )
  assert.equal(chapters[0].blocks[2].items?.length, 2)
})

test('renderMarkdown / renderTxt / renderHtml keep title, author and chapter headings', () => {
  const book = { ...testBook(), format: 'txt' }
  const chapters = collectExportChapters(book)

  const markdown = renderMarkdown(book, chapters)
  assert.match(markdown, /^# book-a/m)
  assert.match(markdown, /作者：作者/)
  assert.match(markdown, /## 第一章/)
  assert.match(markdown, /第1句含有足够的测试内容/)

  const txt = renderTxt(book, chapters)
  assert.match(txt, /^book-a\n\n作者：作者/m)
  assert.match(txt, /\n第一章\n/)
  assert.match(txt, /第1句含有足够的测试内容/)

  const html = renderHtml(book, chapters)
  assert.match(html, /<meta charset="UTF-8">/)
  assert.match(html, /<h1>book-a<\/h1>/)
  assert.match(html, /<h2>第一章<\/h2>/)
})

test('buildBookExport resolves auto to Markdown for non-text source', () => {
  const book = { ...testBook(), format: 'docx' }
  const payload = buildBookExport(book, 'auto')
  assert.equal(payload.format, 'markdown')
  assert.equal(payload.extension, 'md')
  assert.match(payload.buffer.toString('utf-8'), /^# book-a/m)
})

test('EPUB output contains an uncompressed mimetype first and required package files', () => {
  const book = testBook()
  const chapters = collectExportChapters(book)
  const buffer = buildEpubBuffer(book, chapters)
  const zip = new AdmZip(buffer)
  const entries = zip.getEntries()
  assert.equal(entries[0].entryName, 'mimetype')
  assert.equal(entries[0].header.method, 0)
  assert.equal(entries[0].getData().toString('utf-8'), 'application/epub+zip')

  const names = entries.map((entry) => entry.entryName)
  assert.ok(names.includes('META-INF/container.xml'))
  assert.ok(names.includes('OEBPS/content.opf'))
  assert.ok(names.includes('OEBPS/titlepage.xhtml'))
  assert.ok(names.includes('OEBPS/nav.xhtml'))
  assert.ok(names.includes('OEBPS/chapter-0.xhtml'))
  assert.ok(names.includes('OEBPS/chapter-1.xhtml'))

  const titlepage = zip.readAsText('OEBPS/titlepage.xhtml')
  assert.match(titlepage, /<h1>book-a<\/h1>/)
  assert.match(titlepage, /作者：作者/)

  const opf = zip.readAsText('OEBPS/content.opf')
  assert.match(opf, /<dc:title>book-a<\/dc:title>/)
  assert.match(opf, /<item id="titlepage" href="titlepage.xhtml"/)
  assert.match(opf, /<spine>\s*<itemref idref="titlepage"\/>\s*<itemref idref="chapter-0"\/>/)
  const xhtml = zip.readAsText('OEBPS/chapter-0.xhtml')
  assert.match(xhtml, /<h2>第一章<\/h2>/)
})

test('sanitizeExportFileName removes illegal path characters and keeps Chinese', () => {
  assert.equal(sanitizeExportFileName('书名:含/非法*字符?'), '书名-含-非法-字符-')
  assert.equal(sanitizeExportFileName('   '), 'book')
  assert.equal(sanitizeExportFileName('con'), 'book')
  assert.equal(sanitizeExportFileName('正常书名'), '正常书名')
})

test('export handlers write single files, avoid batch overwrite, and report cancellation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-book-export-'))
  const outDir = join(root, 'out')
  mkdirSync(outDir)
  const singlePath = join(root, 'single.txt')
  const books = new Map<string, ReturnType<typeof testBook>>([
    ['book-a', { ...testBook('book-a'), title: '同名书', format: 'txt' }],
    ['book-b', { ...testBook('book-b'), title: '同名书', format: 'txt' }]
  ])
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  let saveDialog: () => Promise<any> = async () => ({ canceled: false, filePath: singlePath })
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function (name: string, ...args: any[]) {
    if (name === 'electron') {
      return {
        ipcMain: { handle: (channel: string, handler: any) => handlers.set(channel, handler) },
        BrowserWindow: { getFocusedWindow: () => ({}) },
        app: { getPath: () => root },
        dialog: {
          showSaveDialog: () => saveDialog(),
          showOpenDialog: async () => ({ canceled: false, filePaths: [outDir] })
        }
      }
    }
    return originalLoad.call(this, name, ...args)
  }
  try {
    require('../electron/ipc/bookExportHandlers').registerBookExportHandlers({
      bookTasks: { load: async (id: string) => books.get(id) || null },
      logService: { info() {}, error() {} }
    })

    const single = await handlers.get('file:exportBook')!(null, 'book-a', 'auto')
    assert.equal(single.success, true)
    assert.equal(single.format, 'txt')
    assert.ok(existsSync(singlePath))
    assert.match(readFileSync(singlePath, 'utf-8'), /同名书/)

    const batch = await handlers.get('file:exportBooks')!(null, ['book-a', 'book-b'], 'auto')
    assert.equal(batch.success, true)
    assert.equal(batch.exported, 2)
    assert.equal(batch.failed, 0)
    assert.ok(existsSync(join(outDir, '同名书.txt')))
    assert.ok(existsSync(join(outDir, '同名书 (2).txt')))

    saveDialog = async () => ({ canceled: true })
    const canceled = await handlers.get('file:exportBook')!(null, 'book-a', 'markdown')
    assert.equal(canceled.success, false)
    assert.equal(canceled.canceled, true)
  } finally {
    Module._load = originalLoad
    rmSync(root, { recursive: true, force: true })
  }
})

