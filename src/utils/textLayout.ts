import type { Block, Chapter, StructuredChapter } from '../global'
import { splitReadableSentences } from './bookData'
import { computeLineBreaks } from './lineBreaks'

/**
 * 纯文本（剪贴板 / 粘贴朗读）→ 块结构。
 *
 * 目的：别再把整段文本按「每 5 句一段」拍平。
 * - Markdown 标题 `## xxx` 识别成 heading 块（层级保留）
 * - 空行切段，段内的原始换行记进 `meta.lineBreaks`（渲染成 <br/>）
 * - 一级标题处切章
 *
 * 句子索引仍是全书连续自增，与 parseMarkdown / deriveSentences 的约定一致。
 */

const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
/** `- 项` / `* 项` / `1. 项` / `1) 项` */
const LIST_LINE = /^([-*+]|\d+[.)])\s+(.+)$/
/** 独占一行的「第X章 / 第X节」短行也视为标题 */
const CHAPTER_LINE =
  /^(第[零〇一二三四五六七八九十百千两\d]+[章回节卷篇集部][^\n]{0,50})$|^(序[言章]?|前言|引[子言]|楔子|后记|尾声|附录|番外)$/

export interface TextLayout {
  sentences: string[]
  chapters: Chapter[]
  structure: StructuredChapter[]
}

export function buildTextLayout(raw: string): TextLayout {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const sentences: string[] = []
  const blocks: Block[] = []
  let paragraph: string[] = []

  const pushBlock = (
    type: Block['type'],
    rawText: string,
    level?: number,
    meta?: Record<string, string>
  ): void => {
    const text = rawText.trim()
    if (!text) return
    const blockSentences = splitReadableSentences(text)
    const start = sentences.length
    sentences.push(...blockSentences)

    const block: Block = {
      blockId: `text-${blocks.length}`,
      type,
      ...(level ? { level } : {}),
      text,
      ttsSkip: false,
      sentenceRange: [start, sentences.length]
    }
    const breaks = computeLineBreaks(text, blockSentences)
    const blockMeta: Record<string, string> = { ...(meta || {}) }
    if (breaks.length > 0) blockMeta.lineBreaks = breaks.join(',')
    if (Object.keys(blockMeta).length > 0) block.meta = blockMeta
    blocks.push(block)
  }

  const flushParagraph = (): void => {
    const text = paragraph.join('\n')
    paragraph = []
    pushBlock('paragraph', text)
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      flushParagraph()
      continue
    }

    const heading = HEADING_LINE.exec(trimmed)
    if (heading) {
      flushParagraph()
      pushBlock('heading', heading[2], heading[1].length)
      continue
    }

    if (trimmed.length <= 51 && CHAPTER_LINE.test(trimmed)) {
      flushParagraph()
      pushBlock('heading', trimmed, 1)
      continue
    }

    const listItem = LIST_LINE.exec(trimmed)
    if (listItem) {
      flushParagraph()
      const markerToken = listItem[1]
      const marker = /^[-*+]$/.test(markerToken)
        ? '•'
        : `${markerToken.replace(/[.)]$/, '')}.`
      pushBlock('list', listItem[2], undefined, { marker })
      continue
    }

    paragraph.push(trimmed)
  }
  flushParagraph()

  if (sentences.length === 0) {
    return { sentences, chapters: [], structure: [] }
  }

  // 一级标题切章（章首标题即章名）
  const chapters: Chapter[] = []
  let chapterStart = 0
  let chapterTitle = '临时文本'
  for (const block of blocks) {
    if (block.type !== 'heading' || (block.level ?? 1) !== 1) continue
    const at = block.sentenceRange[0]
    if (at > chapterStart) {
      chapters.push({
        title: chapterTitle,
        startIndex: chapterStart,
        sentenceCount: at - chapterStart
      })
      chapterStart = at
    }
    chapterTitle = block.text.slice(0, 60)
  }
  chapters.push({
    title: chapterTitle,
    startIndex: chapterStart,
    sentenceCount: sentences.length - chapterStart
  })

  // 块按句范围落章（保持连续分区）
  let blockCursor = 0
  const structure: StructuredChapter[] = chapters.map((chapter) => {
    const end = chapter.startIndex + chapter.sentenceCount
    const chapterBlocks: Block[] = []
    while (blockCursor < blocks.length && blocks[blockCursor].sentenceRange[0] < end) {
      chapterBlocks.push(blocks[blockCursor])
      blockCursor += 1
    }
    return {
      title: chapter.title,
      level: 1,
      blocks: chapterBlocks,
      sentenceRange: [chapter.startIndex, end] as [number, number]
    }
  })

  return { sentences, chapters, structure }
}
