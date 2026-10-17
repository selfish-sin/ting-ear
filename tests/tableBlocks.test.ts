import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseMarkdown } from '../electron/services/parsers/mdParser'
import { parseXhtmlToBlocks } from '../electron/services/parsers/epubParser'
import { regroupStructuredChapters } from '../electron/services/parsers/structureBuilder'
import { CHAPTER_MAX_SENTENCES } from '../src/utils/chapterBuilder'
import { normalizeBookData } from '../src/utils/bookData'
import {
  TABLE_MAX_COLS,
  TABLE_MAX_ROWS,
  normalizeTableRows,
  readTableBlock,
  toTableBlockFields
} from '../src/utils/tableBlock'
import type { Block, StructuredChapter } from '../src/global'

console.log('\ntable blocks')

function assertContiguous(structure: StructuredChapter[], sentences: string[]): void {
  let cursor = 0
  for (const chapter of structure) {
    assert.equal(chapter.sentenceRange[0], cursor)
    for (const block of chapter.blocks) {
      assert.equal(block.sentenceRange[0], cursor)
      cursor = block.sentenceRange[1]
    }
    assert.equal(chapter.sentenceRange[1], cursor)
  }
  assert.equal(cursor, sentences.length)
}

// —— 共享工具 ——
{
  const table = normalizeTableRows(
    [
      ['名称', '数值'],
      ['甲', '1'],
      ['', '']
    ],
    true
  )
  assert.ok(table)
  assert.equal(table.rows.length, 2, 'all-empty rows dropped')
  assert.equal(table.header, true)
  const fields = toTableBlockFields(table)
  assert.equal(fields.text, '名称 | 数值\n甲 | 1')
  assert.deepEqual(readTableBlock({ meta: fields.meta }), table)
  assert.equal(readTableBlock({ meta: { table: '{broken' } }), null)
  assert.equal(normalizeTableRows([]), null)
  assert.equal(normalizeTableRows([['', '']]), null)
  console.log('  ok normalize/serialize/read round-trip with safe fallbacks')
}

// —— 合并单元格 / 表格说明 / 超限截断 ——
{
  const spanned = normalizeTableRows(
    [
      [{ text: '合并表头', colSpan: 2 }],
      ['a', 'b'],
      [{ text: '跨两行', rowSpan: 2 }, 'c1'],
      ['c2']
    ],
    true
  )
  assert.ok(spanned)
  assert.deepEqual(
    spanned.rows,
    [
      ['合并表头', ''],
      ['a', 'b'],
      ['跨两行', 'c1'],
      ['', 'c2']
    ],
    'colspan/rowspan expand into a rectangular grid'
  )
  assert.deepEqual(spanned.merges, [
    { row: 0, col: 0, rowSpan: 1, colSpan: 2 },
    { row: 2, col: 0, rowSpan: 2, colSpan: 1 }
  ])

  const fields = toTableBlockFields({ ...spanned, caption: '表1 示例' })
  assert.equal(fields.text.split('\n')[0], '表1 示例', 'caption goes to the first text line')
  const read = readTableBlock({ meta: fields.meta })
  assert.ok(read)
  assert.deepEqual(read!.rows, spanned.rows, 'placeholder cells keep their position on read')
  assert.deepEqual(read!.merges, spanned.merges, 'merges survive the JSON round-trip')
  assert.equal(read!.caption, '表1 示例')

  // 中间空列必须保住列位（`| a |  | c |` 不是两列）
  const withEmptyCell = normalizeTableRows(
    [
      ['a', '', 'c'],
      ['1', '2', '3']
    ],
    false
  )
  assert.deepEqual(withEmptyCell!.rows, [
    ['a', '', 'c'],
    ['1', '2', '3']
  ])

  const wide = normalizeTableRows(
    [Array.from({ length: TABLE_MAX_COLS + 2 }, (_, index) => `c${index}`), ['x']],
    false
  )
  assert.ok(wide?.truncated, 'too many columns set the truncated flag')
  assert.equal(wide!.rows[0].length, TABLE_MAX_COLS)

  const tooManyRows = normalizeTableRows(
    Array.from({ length: TABLE_MAX_ROWS + 5 }, (_, index) => [`r${index}`])
  )
  assert.ok(tooManyRows?.truncated, 'too many rows set the truncated flag')
  assert.equal(tooManyRows!.rows.length, TABLE_MAX_ROWS)
  const readBack = readTableBlock({ meta: toTableBlockFields(tooManyRows!).meta })
  assert.equal(readBack?.truncated, true, 'truncated flag survives read-back')
  console.log('  ok spans expand into a grid, caption + truncation survive round-trip')
}

// —— Markdown ——
{
  const root = mkdtempSync(join(tmpdir(), 'ting-ear-md-table-'))
  try {
    const file = join(root, 'table-book.md')
    writeFileSync(
      file,
      [
        '# 第一章 数据',
        '',
        '| 名称 | 数值 | 备注 |',
        '| --- | :---: | --- |',
        '| 甲 | 1 | 普通 |',
        '| 乙 \\| 丙 | 2 | 转义管道 |',
        '',
        '表格之后的正文段落。',
        ''
      ].join('\n'),
      'utf-8'
    )

    const book = parseMarkdown(file)
    const structure = book.structure || []
    const blocks = structure.flatMap((chapter) => chapter.blocks)
    const tableBlock = blocks.find((block) => block.type === 'table')

    assert.ok(tableBlock, 'markdown table becomes a table block')
    assert.equal(tableBlock!.ttsSkip, true, 'table is not read aloud')
    assert.match(tableBlock!.text, /名称 \| 数值 \| 备注/)
    const data = readTableBlock(tableBlock)
    assert.ok(data)
    assert.equal(data!.rows.length, 3, 'header + 2 body rows')
    assert.equal(data!.rows[0].length, 3)
    assert.equal(data!.rows[2][0], '乙 | 丙', 'escaped pipe stays inside the cell')
    assert.ok(
      !blocks.some((block) => block.type === 'paragraph' && block.text.includes('| 甲 |')),
      'table rows must not leak into paragraphs'
    )

    // 句子 / 块 / 章范围仍连续，表格没有制造空洞
    assertContiguous(structure, book.sentences)
    assert.ok(
      book.sentences.some((sentence) => sentence.includes('甲 | 1')),
      'table text stays searchable through sentences'
    )
    assert.equal(
      book.chapters.reduce((sum, chapter) => sum + chapter.sentenceCount, 0),
      book.sentences.length,
      'chapters still partition the whole sentence array'
    )

    // 结构白名单：table 块不会被判废
    const normalized = normalizeBookData({ ...book, id: 'table-book' })
    assert.ok(normalized)
    assert.ok(normalized!.structure)
    assert.ok(
      normalized!.structure!.some((chapter) => chapter.blocks.some((block) => block.type === 'table')),
      'normalizeBookData keeps table blocks instead of rebuilding a pseudo structure'
    )
    console.log('  ok markdown table parses into a contiguous, normalize-safe block')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// —— 表格独占一章也不影响章节切分 ——
{
  const root = mkdtempSync(join(tmpdir(), 'ting-ear-md-table-only-'))
  try {
    const file = join(root, 'table-only.md')
    writeFileSync(
      file,
      ['# 数据表', '', '| 键 | 值 |', '| --- | --- |', '| a | 1 |', '| b | 2 |', ''].join('\n'),
      'utf-8'
    )
    const book = parseMarkdown(file)
    assert.ok(book.sentences.length > 0, 'table-only chapter still yields sentences')
    assert.ok(book.chapters.length >= 1)
    assert.equal(
      book.chapters.reduce((sum, chapter) => sum + chapter.sentenceCount, 0),
      book.sentences.length
    )
    console.log('  ok table-only content still produces sentences and chapters')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// —— 超长章切分时表格块不被丢 ——
{
  const total = CHAPTER_MAX_SENTENCES + 12
  const blocks: Block[] = []
  for (let i = 0; i < total - 2; i += 1) {
    blocks.push({
      blockId: `p${i}`,
      type: 'paragraph',
      text: `第${i}句。`,
      ttsSkip: false,
      sentenceRange: [i, i + 1]
    })
  }
  blocks.push({
    blockId: 'table-tail',
    type: 'table',
    text: '键 | 值\na | 1',
    meta: { table: JSON.stringify({ rows: [['键', '值'], ['a', '1']], header: true }) },
    ttsSkip: true,
    sentenceRange: [total - 2, total]
  })
  const structure: StructuredChapter[] = [
    { title: '正文', level: 1, blocks, sentenceRange: [0, total] }
  ]
  const { structure: out, chapters } = regroupStructuredChapters(structure, { mode: 'original' })
  assert.ok(chapters.length > 1)
  assert.equal(
    out.reduce((sum, chapter) => sum + chapter.blocks.length, 0),
    blocks.length,
    'no block is dropped when the oversized chapter is split'
  )
  const tableOccurrences = out
    .flatMap((chapter) => chapter.blocks)
    .filter((block) => block.blockId === 'table-tail').length
  assert.equal(tableOccurrences, 1, 'table block belongs to exactly one chapter')
  assert.equal(
    chapters.reduce((sum, chapter) => sum + chapter.sentenceCount, 0),
    total
  )
  console.log('  ok oversized chapter split keeps the table block once and ranges intact')
}

// —— EPUB / XHTML ——
{
  const blocks = parseXhtmlToBlocks(`
    <html><body>
      <p>表格之前的段落。</p>
      <table>
        <thead><tr><th>名称</th><th>数值</th></tr></thead>
        <tbody><tr><td>甲</td><td>1</td></tr><tr><td>乙</td><td>2</td></tr></tbody>
      </table>
      <p>表格之后的段落。</p>
    </body></html>
  `)
  assert.ok(blocks)
  assert.deepEqual(blocks!.map((block) => block.type), ['paragraph', 'table', 'paragraph'])
  const table = blocks![1]
  assert.equal(table.ttsSkip, true)
  const data = readTableBlock(table)
  assert.ok(data)
  assert.equal(data!.header, true)
  assert.deepEqual(data!.rows, [
    ['名称', '数值'],
    ['甲', '1'],
    ['乙', '2']
  ])

  const headerless = parseXhtmlToBlocks(`
    <html><body><table><tr><td>a</td><td>b</td></tr></table></body></html>
  `)
  assert.ok(headerless)
  assert.equal(headerless![0].type, 'table')
  assert.equal(readTableBlock(headerless![0])?.header, false, 'plain td rows are not a header')

  const rowless = parseXhtmlToBlocks(`
    <html><body><table><caption>只有标题</caption></table></body></html>
  `)
  assert.ok(rowless)
  assert.ok(
    rowless!.every((block) => block.type !== 'table') &&
      rowless!.some((block) => block.text.includes('只有标题')),
    'table without rows falls back to normal blocks instead of dropping text'
  )

  // colspan / rowspan + caption：不能错位，也不能把说明丢掉
  const spanned = parseXhtmlToBlocks(`
    <html><body><table>
      <caption>表 2-1 参数</caption>
      <thead><tr><th colspan="2">参数</th></tr></thead>
      <tbody>
        <tr><td rowspan="2">A</td><td>1</td></tr>
        <tr><td>2</td></tr>
      </tbody>
    </table></body></html>
  `)
  assert.ok(spanned)
  assert.equal(spanned!.length, 1)
  assert.equal(spanned![0].type, 'table')
  assert.match(spanned![0].text, /^表 2-1 参数/, 'caption stays searchable in block text')
  const spannedData = readTableBlock(spanned![0])
  assert.ok(spannedData)
  assert.equal(spannedData!.caption, '表 2-1 参数')
  assert.deepEqual(spannedData!.rows, [
    ['参数', ''],
    ['A', '1'],
    ['', '2']
  ])
  assert.deepEqual(spannedData!.merges, [
    { row: 0, col: 0, rowSpan: 1, colSpan: 2 },
    { row: 1, col: 0, rowSpan: 2, colSpan: 1 }
  ])
  console.log('  ok xhtml tables extract rows/header and fall back safely')
}

// —— 正文渲染 ——
async function verifyReaderRendering(): Promise<void> {
  const table = normalizeTableRows(
    [
      ['名称', '数值'],
      ['甲', '1']
    ],
    true
  )!
  const fields = toTableBlockFields(table)
  const block: Block = {
    blockId: 'tbl',
    type: 'table',
    text: fields.text,
    meta: fields.meta,
    ttsSkip: true,
    sentenceRange: [0, 2]
  }
  const sentences = ['名称 | 数值', '甲 | 1']
  const { default: ContentCard } = await import('../src/components/reader/ContentCard')
  const html = renderToStaticMarkup(
    createElement(ContentCard, { block, sentences, currentSentenceIndex: -1 })
  )
  assert.match(html, /<table/)
  assert.match(html, /<th[^>]*>名称<\/th>/)
  assert.match(html, /<td[^>]*>甲<\/td>/)
  assert.match(html, /overflow-x-auto/)

  // 合并单元格 + 说明 + 截断提示：渲染层要还原跨格、显示说明与截断提示
  const mergedData = normalizeTableRows(
    [
      [{ text: '参数', colSpan: 2 }],
      [{ text: 'A', rowSpan: 2 }, '1'],
      ['2']
    ],
    true
  )!
  const mergedFields = toTableBlockFields({ ...mergedData, caption: '表 2-1 参数', truncated: true })
  const mergedHtml = renderToStaticMarkup(
    createElement(ContentCard, {
      block: {
        blockId: 'tbl-merged',
        type: 'table',
        text: mergedFields.text,
        meta: mergedFields.meta,
        ttsSkip: true,
        sentenceRange: [0, 1]
      } satisfies Block,
      sentences,
      currentSentenceIndex: -1
    })
  )
  assert.match(mergedHtml, /<th[^>]*colspan="2"[^>]*>参数<\/th>/i)
  assert.match(mergedHtml, /<td[^>]*rowspan="2"[^>]*>A<\/td>/i)
  assert.match(mergedHtml, /表 2-1 参数/)
  assert.match(mergedHtml, /已截断显示/)
  assert.equal(
    (mergedHtml.match(/<td/g) || []).length,
    3,
    'covered cells are not rendered twice'
  )

  const broken: Block = { ...block, meta: { table: 'not-json' } }
  const fallbackHtml = renderToStaticMarkup(
    createElement(ContentCard, { block: broken, sentences, currentSentenceIndex: -1 })
  )
  assert.ok(!fallbackHtml.includes('<table'), 'corrupt meta degrades to plain text')
  assert.ok(fallbackHtml.includes('甲 | 1'), 'plain text keeps the flattened content')
  console.log('  ok reader renders a real table and degrades to text safely')
}

async function run(): Promise<void> {
  await verifyReaderRendering()
  console.log('\ntable block tests passed')
}

void run()
