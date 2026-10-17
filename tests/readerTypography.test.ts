import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '../src/global'

console.log('\nreader typography')

async function run(): Promise<void> {
  const { default: ContentCard } = await import('../src/components/reader/ContentCard')
  const render = (block: Block, sentences: string[], currentSentenceIndex = -1): string =>
    renderToStaticMarkup(createElement(ContentCard, { block, sentences, currentSentenceIndex }))

  // 标题：语义标签随 level 变化，不再一律 h2 + 左侧色条
  const heading = (level: number): string =>
    render(
      {
        blockId: `h${level}`,
        type: 'heading',
        level,
        text: '小节标题',
        ttsSkip: false,
        sentenceRange: [0, 1]
      },
      ['小节标题']
    )
  assert.match(heading(1), /<h1[^>]*reader-heading/)
  assert.match(heading(3), /<h3[^>]*reader-heading/)
  assert.match(heading(3), /border-l-4/, 'heading keeps the original left marker bar')

  // 段落：书页式排版，没有卡片边框；首行缩进由 reader-paragraph 负责
  const paragraph = render(
    {
      blockId: 'p',
      type: 'paragraph',
      text: '这是正文段落。',
      ttsSkip: false,
      sentenceRange: [0, 1]
    },
    ['这是正文段落。']
  )
  assert.match(paragraph, /reader-paragraph/)
  assert.match(paragraph, /border-l-2/, 'paragraph keeps the original active marker bar')
  assert.ok(!paragraph.includes('panel-surface'), 'paragraph is text, not a card')

  // 当前句：淡色高亮，不加粗（避免重排）
  const active = render(
    {
      blockId: 'p2',
      type: 'paragraph',
      text: '第一句。第二句。',
      ttsSkip: false,
      sentenceRange: [0, 2]
    },
    ['第一句。', '第二句。'],
    1
  )
  // 被读句保留原来的「选中框」：圆角底块 + 加粗
  assert.match(active, /bg-black\/\[0\.07\]/)
  assert.match(active, /font-semibold/)

  // 列表：符号来自 meta，正文带悬挂缩进
  const list = render(
    {
      blockId: 'li',
      type: 'list',
      text: '第一条内容',
      meta: { marker: '•' },
      ttsSkip: false,
      sentenceRange: [0, 1]
    },
    ['第一条内容']
  )
  assert.match(list, /reader-list/)
  assert.match(list, /reader-list-marker[^>]*>•</)
  assert.match(list, /第一条内容/)

  // 表格与公式仍按各自格式渲
  const table = render(
    {
      blockId: 't',
      type: 'table',
      text: 'a | b',
      meta: { table: JSON.stringify({ rows: [['a', 'b']], header: false }) },
      ttsSkip: true,
      sentenceRange: [0, 1]
    },
    ['a | b']
  )
  assert.match(table, /<table/)

  const math = render(
    {
      blockId: 'm',
      type: 'paragraph',
      text: '设 $E=mc^2$ 为该式。',
      ttsSkip: false,
      sentenceRange: [0, 1]
    },
    ['设 $E=mc^2$ 为该式。']
  )
  assert.match(math, /class="katex"/)

  console.log('  ok headings/paragraphs/lists/tables/math all render with reader formatting')
  console.log('\nreader typography tests passed')
}

void run()
