import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTextLayout } from '../src/utils/textLayout'
import { generatePseudoStructure } from '../src/utils/bookData'
import { parseTxt } from '../electron/services/parsers/txtParser'

console.log('\ntext layout')

// —— 剪贴板文本：标题层级 + 段落 + 原始换行 ——
{
  const text = [
    '# 第一章 [00:00-06:09] 欲望的阶次论基础',
    '',
    '整体综述本视频围绕爱与欲望的阶次结构展开，提出了一个核心主张。',
    '而在经验现实中，由于主体防御机制介入，纯粹的二阶之爱必然面临降阶。',
    '',
    '## 小节标题',
    '',
    '这一段的换行来自原文，必须保留成独立的一行才不会糊在一起。',
    '这一行同样是原文里的独立行，长度也超过合并阈值。'
  ].join('\n')

  const layout = buildTextLayout(text)
  // 两个标题各 1 句 + 两个段落各 2 句
  assert.equal(layout.sentences.length, 6)
  const blocks = layout.structure.flatMap((chapter) => chapter.blocks)
  assert.deepEqual(
    blocks.map((block) => [block.type, block.level || 0]),
    [
      ['heading', 1],
      ['paragraph', 0],
      ['heading', 2],
      ['paragraph', 0]
    ]
  )
  const firstParagraph = blocks[1]
  assert.match(firstParagraph.text, /\n/, 'paragraph keeps source newlines')
  assert.equal(firstParagraph.meta?.lineBreaks, '0', 'line break recorded between the two lines')
  assert.equal(blocks[3].meta?.lineBreaks, '0')

  // 章节按一级标题切：章首是标题本身 + 正文
  assert.equal(layout.chapters.length, 1)
  assert.equal(layout.chapters[0].startIndex, 0)
  assert.equal(layout.chapters[0].sentenceCount, layout.sentences.length)
  assert.match(layout.chapters[0].title, /第一章/)

  // 句子 / 块 / 章范围连续
  let cursor = 0
  for (const chapter of layout.structure) {
    assert.equal(chapter.sentenceRange[0], cursor)
    for (const block of chapter.blocks) {
      assert.equal(block.sentenceRange[0], cursor)
      cursor = block.sentenceRange[1]
    }
    assert.equal(chapter.sentenceRange[1], cursor)
  }
  assert.equal(cursor, layout.sentences.length)
  console.log('  ok clipboard text keeps heading levels, paragraphs and line breaks')
}

// —— 空文本 ——
{
  const empty = buildTextLayout('   \n\n ')
  assert.deepEqual(empty.sentences, [])
  assert.deepEqual(empty.chapters, [])
  console.log('  ok blank text yields an empty layout')
}

// —— TXT 伪结构：原始换行进入块 meta ——
{
  const root = mkdtempSync(join(tmpdir(), 'ting-ear-txt-lines-'))
  try {
    const file = join(root, 'transcript.txt')
    writeFileSync(
      file,
      [
        '第一章 开场',
        '',
        '整体综述本视频围绕爱与欲望的阶次结构展开，提出了一个核心主张。',
        '而在经验现实中，由于主体防御机制介入，纯粹的二阶之爱必然面临降阶。',
        '这一段是被硬断行拆开的句子，',
        '后半句应当合并回同一行里。'
      ].join('\n'),
      'utf-8'
    )

    const parsed = parseTxt(file)
    assert.ok(parsed.lineBreaks && parsed.lineBreaks.length >= 2, 'txt parser reports line breaks')
    assert.ok(
      parsed.sentences.some((sentence) =>
        sentence.includes('这一段是被硬断行拆开的句子，后半句应当合并回同一行里')
      ),
      'hard-wrapped lines are still merged (no artificial break)'
    )

    const pseudo = generatePseudoStructure(parsed.sentences, parsed.chapters, parsed.lineBreaks)
    const blocks = pseudo.structure.flatMap((chapter) => chapter.blocks)
    const withBreaks = blocks.filter((block) => block.meta?.lineBreaks)
    assert.ok(withBreaks.length > 0, 'pseudo paragraphs carry line-break meta')
    for (const block of withBreaks) {
      for (const local of (block.meta?.lineBreaks || '').split(',').map(Number)) {
        assert.ok(local >= 0 && local < block.sentenceRange[1] - block.sentenceRange[0] - 1 + 1)
      }
    }
    console.log('  ok txt pseudo blocks keep meaningful line breaks and still merge hard wraps')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log('\ntext layout tests passed')
