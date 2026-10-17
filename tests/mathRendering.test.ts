import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { hasMathMarkup, looksLikeInlineMath, splitMathSegments } from '../src/utils/mathSegments'
import { normalizeMathDelimiters } from '../src/utils/mathDelimiters'
import type { AiChatMessage, Block } from '../src/global'

console.log('\nmath rendering')

// —— 识别守卫：价格不是公式 ——
{
  assert.equal(looksLikeInlineMath('E=mc^2'), true)
  assert.equal(looksLikeInlineMath('\\alpha + \\beta'), true)
  assert.equal(looksLikeInlineMath('x'), true, 'single variable is math')
  assert.equal(looksLikeInlineMath('5'), false, '$5 is a price')
  assert.equal(looksLikeInlineMath('5.00'), false)
  assert.equal(looksLikeInlineMath('US'), false, '$US is a currency')
  assert.equal(looksLikeInlineMath('a b'), false, 'spaces without math hints are prose')
  console.log('  ok price/currency are not mistaken for formulas')
}

// —— 切分 ——
{
  const segments = splitMathSegments('质能方程 $E=mc^2$ 很重要')
  assert.deepEqual(segments, [
    { type: 'text', value: '质能方程 ', display: false },
    { type: 'math', value: 'E=mc^2', display: false },
    { type: 'text', value: ' 很重要', display: false }
  ])

  const display = splitMathSegments('$$\\int_0^1 x\\,dx$$')
  assert.equal(display.length, 1)
  assert.equal(display[0].display, true)
  assert.equal(display[0].value, '\\int_0^1 x\\,dx')

  const paren = splitMathSegments('见 \\(a+b\\) 式')
  assert.equal(paren[1].type, 'math')
  assert.equal(paren[1].value, 'a+b')

  const bracket = splitMathSegments('\\[E=mc^2\\]')
  assert.equal(bracket[0].display, true)

  const priceText = '单价 $5 与 $10 两种'
  assert.ok(
    splitMathSegments(priceText).every((segment) => segment.type === 'text'),
    'prices stay plain text'
  )

  const escaped = splitMathSegments('花 \\$5 买')
  assert.ok(escaped.every((segment) => segment.type === 'text'))
  assert.equal(
    escaped.map((segment) => segment.value).join(''),
    '花 $5 买',
    'escaped dollar renders as a literal dollar sign'
  )

  assert.equal(hasMathMarkup('普通段落'), false)
  assert.equal(hasMathMarkup('有 $x$'), true)
  console.log('  ok inline/display/code delimiters split without losing text')
}

// —— Markdown 定界符归一化（\(...\) \[...\] 单行 $$...$$）——
{
  assert.equal(normalizeMathDelimiters('见 \\(a+b\\) 式'), '见 $a+b$ 式')
  assert.equal(normalizeMathDelimiters('\\[x^2\\]'), '\n$$\nx^2\n$$\n')
  assert.equal(normalizeMathDelimiters('$$x^2$$'), '$$\nx^2\n$$')

  const fenced = '```\n\\(a+b\\)\n```'
  assert.equal(normalizeMathDelimiters(fenced), fenced, 'fenced code is left untouched')

  const untouched = '普通文本 $E=mc^2$ 不动'
  assert.equal(normalizeMathDelimiters(untouched), untouched)

  // 价格转义成字面量，remark-math 就不会吞
  assert.equal(normalizeMathDelimiters('订阅价 $5，年付 $50。'), '订阅价 \\$5，年付 \\$50。')
  assert.equal(normalizeMathDelimiters('`$5` 代码'), '`$5` 代码', 'inline code is untouched')
  console.log('  ok markdown delimiters normalized, code fences preserved')
}

// —— 正文渲染：句子索引不变，公式渲染成 KaTeX ——
async function verifyReader(): Promise<void> {
  const { default: ContentCard } = await import('../src/components/reader/ContentCard')

  const sentences = ['设 $E=mc^2$ 为该式。', '价格为 $5 的版本。']
  const block: Block = {
    blockId: 'math',
    type: 'paragraph',
    text: sentences.join(''),
    ttsSkip: false,
    sentenceRange: [0, 2]
  }
  const html = renderToStaticMarkup(
    createElement(ContentCard, { block, sentences, currentSentenceIndex: -1 })
  )
  assert.match(html, /class="katex"/, 'inline formula renders through KaTeX')
  assert.ok(!html.includes('$E=mc^2$'), 'raw LaTeX is not left in the output')
  assert.match(html, /\$5 的版本/, 'prices stay as plain text')
  assert.equal(sentences.length, 2, 'sentence array is untouched (indices stay stable)')

  const displayBlock: Block = {
    blockId: 'display',
    type: 'paragraph',
    text: '$$\\int_0^1 x\\,dx$$',
    ttsSkip: false,
    sentenceRange: [0, 1]
  }
  const displayHtml = renderToStaticMarkup(
    createElement(ContentCard, {
      block: displayBlock,
      sentences: ['$$\\int_0^1 x\\,dx$$'],
      currentSentenceIndex: -1
    })
  )
  assert.match(displayHtml, /katex-display/, 'display math renders as a block formula')
  assert.match(displayHtml, /reader-math-display/)

  // 坏公式不炸渲染（throwOnError:false），也不吞掉上下文
  const brokenBlock: Block = {
    blockId: 'broken',
    type: 'paragraph',
    text: '前文 $\\frac{1}{$ 后文',
    ttsSkip: false,
    sentenceRange: [0, 1]
  }
  const brokenHtml = renderToStaticMarkup(
    createElement(ContentCard, {
      block: brokenBlock,
      sentences: ['前文 $\\frac{1}{$ 后文'],
      currentSentenceIndex: -1
    })
  )
  assert.match(brokenHtml, /前文/)
  assert.match(brokenHtml, /后文/)
  console.log('  ok reader renders formulas inline without touching sentence indices')
}

// —— AI 对话 / 大纲：remark-math + rehype-katex ——
async function verifyChat(): Promise<void> {
  const { default: ChatMessages } = await import('../src/components/ai/ChatMessages')
  const messages: AiChatMessage[] = [
    {
      id: 'm-math',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: '行内 \\(E=mc^2\\) 和 $\\alpha$，独立公式：\\[\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\\]'
        }
      ],
      createdAt: '2026-10-17T00:00:00.000Z',
      status: 'complete'
    }
  ]
  const html = renderToStaticMarkup(createElement(ChatMessages, { messages }))
  assert.match(html, /class="katex"/)
  assert.match(html, /katex-display/, '\\[...\\] renders as display formula')

  const sameLine: AiChatMessage[] = [
    {
      id: 'm-samline',
      role: 'assistant',
      parts: [{ type: 'text', text: '$$x^2 + y^2$$' }],
      createdAt: '2026-10-17T00:00:00.000Z',
      status: 'complete'
    }
  ]
  const sameLineHtml = renderToStaticMarkup(createElement(ChatMessages, { messages: sameLine }))
  assert.match(sameLineHtml, /katex-display/, 'single-line $$...$$ becomes display math')

  const priceMessages: AiChatMessage[] = [
    {
      id: 'm-price',
      role: 'assistant',
      parts: [{ type: 'text', text: '订阅价 $5，年付 $50。' }],
      createdAt: '2026-10-17T00:00:00.000Z',
      status: 'complete'
    }
  ]
  const priceHtml = renderToStaticMarkup(createElement(ChatMessages, { messages: priceMessages }))
  assert.ok(!priceHtml.includes('class="katex"'), 'prices in chat are not treated as math')
  assert.match(priceHtml, /\$5/)
  console.log('  ok chat renders LaTeX and leaves prices alone')
}

async function run(): Promise<void> {
  await verifyReader()
  await verifyChat()
  console.log('\nmath rendering tests passed')
}

void run()
