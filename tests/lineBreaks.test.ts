import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { computeLineBreaks, readLineBreaks } from '../src/utils/lineBreaks'
import { splitReadableSentences } from '../src/utils/bookData'
import { deriveSentences } from '../electron/services/parsers/structureBuilder'
import { parseMarkdownToStructure } from '../electron/services/parsers/mdParser'
import { parseXhtmlToBlocks } from '../electron/services/parsers/epubParser'
import type { Block, StructuredChapter } from '../src/global'

console.log('\nline breaks')

// —— 纯函数 ——
{
  const text =
    '第一行是足够长的诗句内容，用于测试换行是否能够保留下来。\n第二行同样是足够长的句子，用来确认第二处换行也被记录。'
  const sentences = splitReadableSentences(text)
  assert.equal(sentences.length, 2)
  assert.deepEqual(computeLineBreaks(text, sentences), [0])
  console.log('  ok detects the line break after the first sentence')
}

{
  // 两行都很短 → 按 20 字阈值合并成一句，句内换行无法表达，宁可不加 <br>
  const text = '短。\n继续。'
  const sentences = splitReadableSentences(text)
  assert.equal(sentences.length, 1)
  assert.deepEqual(computeLineBreaks(text, sentences), [])
  console.log('  ok merged short fragments do not produce a bogus break')
}

{
  const text = '单行文本没有换行符也就不需要断行处理。'
  const sentences = splitReadableSentences(text)
  assert.deepEqual(computeLineBreaks(text, sentences), [])
  assert.equal(readLineBreaks({ meta: undefined }).size, 0)
  assert.deepEqual([...readLineBreaks({ meta: { lineBreaks: '1,3,oops,-1' } })], [1, 3])
  console.log('  ok skips single-line blocks and parses meta safely')
}

// —— 与句子索引/章节切分无关：只加 meta，不加句子 ——
{
  const lineA = '第一段是足够长的句子内容，用于测试换行处理是否稳定。'
  const lineB = '第二段同样是足够长的句子内容，用于对比无换行时的结果。'
  const inline = lineA + lineB
  const multiline = `${lineA}\n${lineB}`
  const inlineStructure: StructuredChapter[] = [
    {
      title: '章',
      level: 1,
      blocks: [
        { blockId: 'p', type: 'paragraph', text: inline, ttsSkip: false, sentenceRange: [0, 0] }
      ],
      sentenceRange: [0, 0]
    }
  ]
  const multilineStructure: StructuredChapter[] = [
    {
      title: '章',
      level: 1,
      blocks: [
        { blockId: 'p', type: 'paragraph', text: multiline, ttsSkip: false, sentenceRange: [0, 0] }
      ],
      sentenceRange: [0, 0]
    }
  ]
  const inlineSentences = deriveSentences(inlineStructure)
  const multilineSentences = deriveSentences(multilineStructure)
  assert.equal(multilineSentences.length, inlineSentences.length, 'sentence count is unchanged')
  assert.equal(multilineStructure[0].sentenceRange[1], inlineStructure[0].sentenceRange[1])
  assert.equal(inlineStructure[0].blocks[0].meta, undefined, 'single-line block gets no meta')
  assert.equal(multilineStructure[0].blocks[0].meta?.lineBreaks, '0')
  console.log('  ok newlines only annotate meta, never change sentence indices')
}

// —— Markdown 段落换行 ——
{
  const structure = parseMarkdownToStructure(
    [
      '# 诗',
      '',
      '第一行是足够长的诗句内容，用于测试换行是否能够保留下来。',
      '第二行同样是足够长的句子，用来确认第二处换行也被记录。',
      '',
      '普通单行段落内容足够长，不应该被标记换行。'
    ].join('\n')
  )
  const blocks = structure[0].blocks
  const poem = blocks.find((block) => block.text.includes('第一行'))
  assert.ok(poem)
  assert.match(poem!.text, /\n/, 'markdown paragraph keeps its source newline')
  const sentences = deriveSentences(structure)
  // 标题 1 + 诗句 2 + 单行段落 1：换行只加 meta，不增加句子
  assert.equal(sentences.length, 4)
  assert.equal(poem!.meta?.lineBreaks, '0', 'break recorded after the first line')
  const plain = blocks.find((block) => block.text.includes('普通单行段落'))
  assert.equal(plain!.meta, undefined, 'single-line paragraph stays untouched')
  console.log('  ok markdown paragraphs keep source line breaks via meta')
}

// —— EPUB <br/> 换行 ——
{
  const blocks = parseXhtmlToBlocks(
    '<html><body><p>第一行是足够长的诗句内容，用于测试换行是否能够保留下来。<br/>第二行同样是足够长的句子，用来确认第二处换行也被记录。</p></body></html>'
  )
  assert.ok(blocks)
  assert.equal(blocks!.length, 1)
  assert.match(blocks![0].text, /\n/, '<br/> survives whitespace collapsing')
  const structure: StructuredChapter[] = [
    { title: '章', level: 1, blocks: blocks as Block[], sentenceRange: [0, 0] }
  ]
  const sentences = deriveSentences(structure)
  assert.equal(sentences.length, 2)
  assert.equal(blocks![0].meta?.lineBreaks, '0')
  console.log('  ok xhtml <br/> becomes a rendered line break')
}

// —— 表格块不写换行 meta（按行列渲染） ——
{
  const structure = parseMarkdownToStructure(
    ['# 表', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '| 3 | 4 |', ''].join('\n')
  )
  deriveSentences(structure)
  const table = structure[0].blocks.find((block) => block.type === 'table')
  assert.ok(table)
  assert.equal(table!.meta?.lineBreaks, undefined, 'table rows are not line-break annotated')
  console.log('  ok table blocks skip line-break meta')
}

// —— 渲染 ——
async function verifyRendering(): Promise<void> {
  const { default: ContentCard } = await import('../src/components/reader/ContentCard')
  const sentences = ['第一行足够长的诗句内容用于测试。', '第二行同样足够长的诗句内容。']
  const block: Block = {
    blockId: 'poem',
    type: 'paragraph',
    text: sentences.join('\n'),
    ttsSkip: false,
    sentenceRange: [0, 2],
    meta: { lineBreaks: '0' }
  }
  const html = renderToStaticMarkup(
    createElement(ContentCard, { block, sentences, currentSentenceIndex: -1 })
  )
  assert.match(html, /data-line-breaks="true"/)
  assert.match(html, /<br\/>/)

  const plainBlock: Block = { ...block, blockId: 'plain', text: sentences.join(''), meta: undefined }
  const plainHtml = renderToStaticMarkup(
    createElement(ContentCard, { block: plainBlock, sentences, currentSentenceIndex: -1 })
  )
  assert.ok(!plainHtml.includes('<br/>'), 'plain paragraph renders no forced break')
  console.log('  ok reader renders <br/> only for annotated paragraphs')
}

async function run(): Promise<void> {
  await verifyRendering()
  console.log('\nline break tests passed')
}

void run()
