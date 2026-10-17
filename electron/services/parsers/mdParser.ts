import { readFileSync } from 'fs'
import { v4 as uuidv4 } from 'uuid'
import { sanitizeControlChars } from './textPreprocessor'
import { deriveSentences, regroupStructuredChapters } from './structureBuilder'
import { hashSentences } from '../../../src/utils/contentHash'
import { normalizeTableRows, toTableBlockFields } from '../../../src/utils/tableBlock'
import type { BookData, StructuredChapter, StructureMeta } from '../../../src/global'

/**
 * 智能解码 Markdown 文件：自动检测编码。
 * 回退链：UTF-8 → GBK → latin1（确保中文小说不丢字）
 */
function decodeMarkdownSafe(filePath: string): string {
  const buffer = readFileSync(filePath)
  const iconv = require('iconv-lite')
  const utf8 = iconv.decode(buffer, 'utf-8')
  if (!utf8.includes('\uFFFD')) return utf8

  // 尝试 jschardet
  try {
    const jschardet = require('jschardet')
    const result = jschardet.detect(buffer)
    const enc = result.encoding || 'utf-8'
    if (enc.toUpperCase() !== 'UTF-8' && enc.toUpperCase() !== 'UTF8') {
      return iconv.decode(buffer, enc, { errors: 'ignore' })
    }
  } catch {
    /* 回退 */
  }
  // 尝试 GBK
  try {
    const gbkText = iconv.decode(buffer, 'gbk', { errors: 'ignore' })
    let badCount = 0
    const sample = Math.min(gbkText.length, 5000)
    for (let i = 0; i < sample; i++) {
      const c = gbkText.charCodeAt(i)
      if (c >= 0x80 && c <= 0x9f) badCount++
    }
    if (badCount / sample < 0.05) return gbkText
  } catch {
    /* 继续 */
  }
  // 最终兜底
  return utf8
}

/** 清洗 block 文本中的 MD 行内标记 */
function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/\[(.+?)\]\(.+?\)/g, '$1')
}

/** GFM 表格分隔行：| --- | :---: | ---: | */
const MD_TABLE_SEPARATOR = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/

function isMarkdownTableSeparator(line: string): boolean {
  return line.includes('-') && MD_TABLE_SEPARATOR.test(line)
}

/** 候选表行：含管道且不是围栏行 */
function isMarkdownTableRow(line: string): boolean {
  return line.includes('|') && !line.startsWith('```')
}

/** 切单元格：支持 `\|` 转义，首尾管道可省 */
function splitMarkdownTableRow(line: string): string[] {
  let raw = line.trim()
  if (raw.startsWith('|')) raw = raw.slice(1)
  if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]
    if (char === '\\' && raw[i + 1] === '|') {
      cell += '|'
      i += 1
      continue
    }
    if (char === '|') {
      cells.push(cell)
      cell = ''
      continue
    }
    cell += char
  }
  cells.push(cell)
  return cells.map((value) => value.trim())
}

/**
 * 逐行解析 Markdown 为结构化章节。
 * 每个 heading 开启新章；block 按类型标注。
 */
// 非正文区段标题（如 batch_ocr 输出的书签目录），整段跳过不入 structure
const SKIP_SECTION_TITLES = new Set(['书签'])

export function parseMarkdownToStructure(raw: string): StructuredChapter[] {
  const lines = raw.split(/\r?\n/)
  const chapters: StructuredChapter[] = []
  const ctx: { chapter: StructuredChapter | null } = { chapter: null }
  let paragraphLines: string[] = []
  let inCodeBlock = false
  let codeLines: string[] = []
  let skipLevel = 0 // >0 时处于跳过区段，值为该区段标题级别

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0 || !ctx.chapter) return
    const text = cleanInlineMarkdown(paragraphLines.join('\n').trim())
    if (text) {
      ctx.chapter.blocks.push({
        blockId: uuidv4(),
        type: 'paragraph',
        text,
        ttsSkip: false,
        sentenceRange: [0, 0]
      })
    }
    paragraphLines = []
  }

  const ensureChapter = (title: string, level: number): void => {
    flushParagraph()
    ctx.chapter = { title, level, blocks: [], sentenceRange: [0, 0] }
    chapters.push(ctx.chapter)
  }

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    const trimmed = line.trim()

    // 代码块
    if (trimmed.startsWith('```')) {
      if (inCodeBlock) {
        // 结束代码块
        if (ctx.chapter && codeLines.length > 0) {
          ctx.chapter.blocks.push({
            blockId: uuidv4(),
            type: 'code',
            text: codeLines.join('\n'),
            ttsSkip: true,
            sentenceRange: [0, 0]
          })
        }
        codeLines = []
        inCodeBlock = false
      } else {
        flushParagraph()
        if (!ctx.chapter) ensureChapter('\u6b63\u6587', 1)
        inCodeBlock = true
      }
      continue
    }
    if (inCodeBlock) {
      codeLines.push(line)
      continue
    }

    // 表格：表头行 + 分隔行 → 整表收成一个 table 块（块内句子交给 deriveSentences）
    if (
      skipLevel === 0 &&
      isMarkdownTableRow(trimmed) &&
      isMarkdownTableSeparator((lines[lineIndex + 1] || '').trim())
    ) {
      flushParagraph()
      if (!ctx.chapter) ensureChapter('\u6b63\u6587', 1)
      const rawRows: string[] = [trimmed]
      const rows: string[][] = [splitMarkdownTableRow(trimmed).map(cleanInlineMarkdown)]
      let cursor = lineIndex + 2
      while (cursor < lines.length) {
        const rowLine = lines[cursor].trim()
        if (!isMarkdownTableRow(rowLine) || isMarkdownTableSeparator(rowLine)) break
        rawRows.push(rowLine)
        rows.push(splitMarkdownTableRow(rowLine).map(cleanInlineMarkdown))
        cursor += 1
      }
      lineIndex = cursor - 1

      const table = normalizeTableRows(rows, true)
      if (table) {
        const fields = toTableBlockFields(table)
        ctx.chapter!.blocks.push({
          blockId: uuidv4(),
          type: 'table',
          text: fields.text,
          meta: fields.meta,
          ttsSkip: true,
          sentenceRange: [0, 0]
        })
      } else {
        // 表格无有效内容 → 退回普通段落，不丢原文
        paragraphLines.push(...rawRows)
      }
      continue
    }

    // 标题
    const headerMatch = trimmed.match(/^(#{1,6})\s+(.+)/)
    if (headerMatch) {
      const level = headerMatch[1].length
      const headingText = headerMatch[2].trim()

      // 跳过区段：遇到同级或更高级标题时退出
      if (skipLevel > 0) {
        if (level > skipLevel) continue // 仍属跳过区段
        skipLevel = 0 // 退出跳过
      }

      // 进入跳过区段
      if (SKIP_SECTION_TITLES.has(headingText)) {
        flushParagraph()
        skipLevel = level
        continue
      }

      if (level === 1 || !ctx.chapter) ensureChapter(headingText, level)
      else flushParagraph()
      // heading 本身也作为一个 block（用于卡片渲染）
      ctx.chapter!.blocks.push({
        blockId: uuidv4(),
        type: 'heading',
        level,
        text: headingText,
        ttsSkip: false,
        sentenceRange: [0, 0]
      })
      continue
    }

    // 跳过区段内的非标题行
    if (skipLevel > 0) continue

    // 脚注
    const footnoteMatch = trimmed.match(/^\[\^(\w+)\]:?\s*(.*)/)
    if (footnoteMatch) {
      flushParagraph()
      if (!ctx.chapter) ensureChapter('正文', 1)
      ctx.chapter!.blocks.push({
        blockId: uuidv4(),
        type: 'footnote',
        text: footnoteMatch[2] || '',
        ttsSkip: true,
        sentenceRange: [0, 0],
        meta: { ref: footnoteMatch[1] }
      })
      continue
    }

    // 引用
    if (trimmed.startsWith('> ') || trimmed === '>') {
      flushParagraph()
      if (!ctx.chapter) ensureChapter('正文', 1)
      ctx.chapter!.blocks.push({
        blockId: uuidv4(),
        type: 'quote',
        text: cleanInlineMarkdown(trimmed.replace(/^>\s?/, '')),
        ttsSkip: false,
        sentenceRange: [0, 0]
      })
      continue
    }

    // 列表项
    if (/^[-*+]\s/.test(trimmed) || /^\d+\.\s/.test(trimmed)) {
      flushParagraph()
      if (!ctx.chapter) ensureChapter('正文', 1)
      const ordered = /^(\d+)\.\s/.exec(trimmed)
      ctx.chapter!.blocks.push({
        blockId: uuidv4(),
        type: 'list',
        text: cleanInlineMarkdown(trimmed.replace(/^[-*+]\s|^\d+\.\s/, '')),
        // 符号/序号只用于显示，朗读仍读正文
        meta: { marker: ordered ? `${ordered[1]}.` : '•' },
        ttsSkip: false,
        sentenceRange: [0, 0]
      })
      continue
    }

    // 空行 → 段落分隔
    if (!trimmed) {
      flushParagraph()
      continue
    }

    // 普通文本行 → 累积到段落
    if (!ctx.chapter) ensureChapter('正文', 1)
    paragraphLines.push(trimmed)
  }

  // 收尾
  if (inCodeBlock && codeLines.length > 0 && ctx.chapter) {
    ctx.chapter.blocks.push({
      blockId: uuidv4(),
      type: 'code',
      text: codeLines.join('\n'),
      ttsSkip: true,
      sentenceRange: [0, 0]
    })
  }
  flushParagraph()

  // 无内容时兜底
  if (chapters.length === 0) {
    chapters.push({ title: '正文', level: 1, blocks: [], sentenceRange: [0, 0] })
  }

  return chapters
}

/**
 * Parse Markdown (.md) files.
 * 产出含 structure 的 BookData；sentences/chapters 从 structure 派生。
 */
export function parseMarkdown(filePath: string): BookData {
  let content = decodeMarkdownSafe(filePath)
  content = sanitizeControlChars(content)

  const structure = parseMarkdownToStructure(content)
  const allSentences = deriveSentences(structure)

  // 先按 original 规则切开超长章（含「只有 1 个正文」的无标题 MD），再记原料边界
  const refined = regroupStructuredChapters(structure, { mode: 'original' })
  const finalStructure = refined.structure
  const finalChapters = refined.chapters
  // 原料边界优先用切分后的章起点；若仍是单 blob 则留给 finalize 伪分章
  const sourceBoundaries = finalChapters.map((c) => ({
    title: c.title,
    sentenceIndex: c.startIndex
  }))

  // MD 无内嵌元数据，直接用文件名作为书名
  const title = filePath.split(/[\\/]/).pop()?.replace(/\.md$/i, '') || structure[0]?.title || '未命名'

  const structureMeta: StructureMeta = {
    schemaVersion: 1,
    contentHash: hashSentences(allSentences),
    sourceFormat: 'md'
  }

  return {
    id: '',
    title,
    author: '未知作者',
    filePath,
    format: 'md',
    sentences: allSentences,
    chapters: finalChapters,
    sourceBoundaries,
    currentChapterIndex: 0,
    currentSentenceIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: new Date().toISOString(),
    lastReadAt: new Date().toISOString(),
    structure: finalStructure,
    structureMeta
  }
}
