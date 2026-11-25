import AdmZip from 'adm-zip'
import type { Block, BookData, Chapter } from '../../src/global'
import { readTableBlock, type TableData } from '../../src/utils/tableBlock'

/**
 * 书籍正文导出纯函数层（主进程 + 测试共用）。
 *
 * 正文口径：book.sentences / book.structure 的当前 canonical 文本，
 * 不读取书签、笔记、AI 大纲，也不回读源文件。
 */

export type BookExportFormat = 'markdown' | 'txt' | 'html' | 'epub'
/** 用户可选导出方式；html/epub 只通过「跟随原格式」命中 */
export type BookExportFormatChoice = 'auto' | 'markdown' | 'txt'

export const BOOK_EXPORT_FORMAT_CHOICES: readonly BookExportFormatChoice[] = ['auto', 'markdown', 'txt']

const FORMAT_EXTENSION: Record<BookExportFormat, string> = {
  markdown: 'md',
  txt: 'txt',
  html: 'html',
  epub: 'epub'
}

const EXTENSION_FORMAT: Record<string, BookExportFormat> = {
  txt: 'txt',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  epub: 'epub'
}

export function isBookExportFormatChoice(value: unknown): value is BookExportFormatChoice {
  return typeof value === 'string' && (BOOK_EXPORT_FORMAT_CHOICES as readonly string[]).includes(value)
}

export function extensionForFormat(format: BookExportFormat): string {
  return FORMAT_EXTENSION[format]
}

/** 「跟随原格式」：文本类跟随源扩展名；PDF/DOCX/MOBI 等非文本源回退 Markdown */
export function resolveExportFormat(
  sourceFormat: string | undefined,
  choice: BookExportFormatChoice
): BookExportFormat {
  if (choice !== 'auto') return choice
  const ext = String(sourceFormat || '').trim().toLowerCase().replace(/^\./, '')
  return EXTENSION_FORMAT[ext] || 'markdown'
}

export interface ExportBlock {
  kind: 'heading' | 'paragraph' | 'quote' | 'list' | 'code' | 'table'
  level?: number
  text?: string
  items?: string[]
  table?: TableData
}

export interface ExportChapter {
  title: string
  blocks: ExportBlock[]
}

function displayChapterTitle(chapter: Chapter, index: number): string {
  return (chapter.customTitle || chapter.title || '').trim() || `第 ${index + 1} 章`
}

/** 中文相邻不加空格，西文相邻补一个空格，避免回退分块时中英混排粘连 */
function joinSentences(parts: string[]): string {
  const cjk = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
  let out = ''
  for (const part of parts) {
    const text = part.trim()
    if (!text) continue
    if (!out) {
      out = text
      continue
    }
    const previous = out[out.length - 1]
    const next = text[0]
    out += cjk.test(previous) || cjk.test(next) ? '' : ' '
    out += text
  }
  return out
}

function blockToExport(block: Block): ExportBlock | null {
  const text = String(block.text ?? '').trim()
  switch (block.type) {
    case 'paragraph':
    case 'footnote':
    case 'endnote':
      return text ? { kind: 'paragraph', text } : null
    case 'quote':
      return text ? { kind: 'quote', text } : null
    case 'list': {
      const items = text
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean)
      return items.length > 0 ? { kind: 'list', items } : null
    }
    case 'code':
      return text ? { kind: 'code', text } : null
    case 'table': {
      const table = readTableBlock(block)
      if (table && table.rows.length > 0) return { kind: 'table', table }
      return text ? { kind: 'paragraph', text } : null
    }
    default:
      return null
  }
}

/** 按章收集可导出块：structure blocks 优先；骨架巨书按句分块回退 */
export function collectExportChapters(book: BookData): ExportChapter[] {
  const sentences = book.sentences || []
  const chapters: Chapter[] =
    book.chapters && book.chapters.length > 0
      ? book.chapters
      : [{ title: '正文', startIndex: 0, sentenceCount: sentences.length }]
  const structure =
    book.structure && book.structure.length === chapters.length ? book.structure : null

  return chapters.map((chapter, index) => {
    const title = displayChapterTitle(chapter, index)
    const blocks: ExportBlock[] = []
    const structured = structure?.[index]
    if (structured && structured.blocks && structured.blocks.length > 0) {
      let firstHeading = true
      for (const block of structured.blocks) {
        if (block.type === 'heading') {
          // 章标题已由 chapters 提供；首个 heading 不再重复输出
          if (firstHeading) {
            firstHeading = false
            continue
          }
          const level = Math.min(6, Math.max(3, (block.level || 1) + 2))
          const text = String(block.text ?? '').trim()
          if (text) blocks.push({ kind: 'heading', level, text })
          continue
        }
        if (block.type === 'page_break' || block.type === 'toc_entry') continue
        const converted = blockToExport(block)
        if (converted) blocks.push(converted)
      }
    } else {
      const start = Math.max(0, Math.min(sentences.length, chapter.startIndex || 0))
      const count = Math.max(0, chapter.sentenceCount || 0)
      const slice = sentences.slice(start, start + count)
      for (let offset = 0; offset < slice.length; offset += 5) {
        const text = joinSentences(slice.slice(offset, offset + 5))
        if (text) blocks.push({ kind: 'paragraph', text })
      }
    }
    return { title, blocks }
  })
}

// === 文本渲染 ===

function markdownTable(table: TableData): string {
  const rows = table.rows.map((row) => row.map((cell) => String(cell ?? '').replace(/\|/g, '\\|')))
  const first = rows[0] || []
  const columnCount = Math.max(1, ...rows.map((row) => row.length))
  const pad = (row: string[]) => [...row, ...Array(Math.max(0, columnCount - row.length)).fill('')]
  const header = pad(first)
  const body = rows.slice(1).map(pad)
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`]
  for (const row of body) lines.push(`| ${row.join(' | ')} |`)
  return lines.join('\n')
}

function txtTable(table: TableData): string {
  const lines = table.rows.map((row) => row.map((cell) => String(cell ?? '').replace(/\s+/g, ' ')).join('\t'))
  return [table.caption ? table.caption.trim() : '', ...lines].filter(Boolean).join('\n')
}

export function renderMarkdown(book: BookData, chapters: ExportChapter[]): string {
  const parts: string[] = []
  parts.push(`# ${book.title || '未命名'}`.trim())
  if (book.author) parts.push(`作者：${book.author}`)
  for (const chapter of chapters) {
    parts.push(`## ${chapter.title}`)
    for (const block of chapter.blocks) {
      switch (block.kind) {
        case 'heading':
          parts.push(`${'#'.repeat(block.level || 3)} ${block.text}`)
          break
        case 'paragraph':
          parts.push(block.text || '')
          break
        case 'quote':
          parts.push(
            (block.text || '')
              .split(/\r?\n/)
              .map((line) => `> ${line}`)
              .join('\n')
          )
          break
        case 'list':
          parts.push((block.items || []).map((item) => `- ${item}`).join('\n'))
          break
        case 'code':
          parts.push(['```', block.text || '', '```'].join('\n'))
          break
        case 'table':
          if (block.table) {
            if (block.table.caption?.trim()) parts.push(`**${block.table.caption.trim()}**`)
            parts.push(markdownTable(block.table))
          }
          break
      }
    }
  }
  return `${parts.filter((part) => part !== '').join('\n\n').trim()}\n`
}

export function renderTxt(book: BookData, chapters: ExportChapter[]): string {
  const parts: string[] = []
  parts.push(book.title || '未命名')
  if (book.author) parts.push(`作者：${book.author}`)
  for (const chapter of chapters) {
    parts.push(chapter.title)
    for (const block of chapter.blocks) {
      switch (block.kind) {
        case 'heading':
        case 'paragraph':
        case 'quote':
        case 'code':
          if (block.text) parts.push(block.text)
          break
        case 'list':
          if (block.items?.length) parts.push(block.items.map((item) => `• ${item}`).join('\n'))
          break
        case 'table':
          if (block.table) parts.push(txtTable(block.table))
          break
      }
    }
  }
  return `${parts.filter((part) => part !== '').join('\n\n').trim()}\n`
}

// === HTML / EPUB ===

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function htmlTable(table: TableData): string {
  const rows = table.rows
  if (rows.length === 0) return ''
  const header = table.header ? rows[0] : null
  const body = table.header ? rows.slice(1) : rows
  const renderRow = (row: string[], tag: 'th' | 'td') =>
    `<tr>${row.map((cell) => `<${tag}>${escapeHtml(String(cell ?? ''))}</${tag}>`).join('')}</tr>`
  const caption = table.caption?.trim() ? `<caption>${escapeHtml(table.caption.trim())}</caption>` : ''
  return [
    '<table>',
    caption,
    header ? `<thead>${renderRow(header, 'th')}</thead>` : '',
    `<tbody>${body.map((row) => renderRow(row, 'td')).join('')}</tbody>`,
    '</table>'
  ]
    .filter(Boolean)
    .join('\n')
}

function renderHtmlBlocks(chapters: ExportChapter[], xhtml: boolean): string {
  const br = xhtml ? '<br/>' : '<br>'
  const parts: string[] = []
  for (const chapter of chapters) {
    parts.push(`<section class="chapter">`)
    parts.push(`<h2>${escapeHtml(chapter.title)}</h2>`)
    for (const block of chapter.blocks) {
      switch (block.kind) {
        case 'heading': {
          const level = Math.min(6, Math.max(3, block.level || 3))
          parts.push(`<h${level}>${escapeHtml(block.text || '')}</h${level}>`)
          break
        }
        case 'paragraph':
          parts.push(`<p>${escapeHtml(block.text || '').replace(/\r?\n/g, br)}</p>`)
          break
        case 'quote':
          parts.push(`<blockquote><p>${escapeHtml(block.text || '').replace(/\r?\n/g, br)}</p></blockquote>`)
          break
        case 'list':
          parts.push(
            `<ul>${(block.items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
          )
          break
        case 'code':
          parts.push(`<pre><code>${escapeHtml(block.text || '')}</code></pre>`)
          break
        case 'table':
          if (block.table) parts.push(htmlTable(block.table))
          break
      }
    }
    parts.push('</section>')
  }
  return parts.join('\n')
}

export function renderHtml(book: BookData, chapters: ExportChapter[]): string {
  const title = escapeHtml(book.title || '未命名')
  const author = book.author ? `<p class="book-author">作者：${escapeHtml(book.author)}</p>` : ''
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<style>
body { margin: 0; background: #f7f7f5; color: #222; font-family: "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif; line-height: 1.9; }
main { max-width: 760px; margin: 0 auto; padding: 48px 24px 96px; }
h1 { font-size: 2rem; margin: 0 0 8px; }
.book-author { color: #666; margin: 0 0 40px; }
.chapter { margin-top: 48px; }
.chapter h2 { font-size: 1.35rem; border-bottom: 1px solid #ddd; padding-bottom: 8px; }
.chapter h3, .chapter h4, .chapter h5, .chapter h6 { font-size: 1.1rem; margin-top: 28px; }
p { margin: 0 0 1em; text-align: justify; }
blockquote { margin: 1em 0; padding: 4px 16px; border-left: 3px solid #bbb; color: #555; }
pre { background: #eee; padding: 12px; overflow-x: auto; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; vertical-align: top; }
caption { caption-side: top; font-weight: 600; margin-bottom: 6px; }
</style>
</head>
<body>
<main>
<article>
<h1>${title}</h1>
${author}
${renderHtmlBlocks(chapters, false)}
</article>
</main>
</body>
</html>
`
}

function chapterXhtml(bookTitle: string, chapter: ExportChapter): string {
  const body = renderHtmlBlocks([chapter], true)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(chapter.title)} · ${escapeHtml(bookTitle)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${body}
</body>
</html>
`
}

/** EPUB 书名页：与 Markdown/TXT/HTML 一致，正文开头保留书名与作者 */
function titlePageXhtml(book: BookData): string {
  const title = escapeHtml(book.title || '未命名')
  const author = book.author ? `<p class="book-author">作者：${escapeHtml(book.author)}</p>` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
<section class="title-page">
<h1>${title}</h1>
${author}
</section>
</body>
</html>
`
}

function epubNav(bookTitle: string, chapters: ExportChapter[]): string {
  const items = chapters
    .map(
      (chapter, index) =>
        `<li><a href="chapter-${index}.xhtml">${escapeHtml(chapter.title)}</a></li>`
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(bookTitle)} 目录</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>目录</h1>
<ol>
${items}
</ol>
</nav>
</body>
</html>
`
}

function epubOpf(book: BookData, chapters: ExportChapter[]): string {
  const identifier = escapeHtml(`ting-ear-${book.id}`)
  const title = escapeHtml(book.title || '未命名')
  const creator = book.author ? `<dc:creator>${escapeHtml(book.author)}</dc:creator>` : ''
  const manifestItems = chapters
    .map(
      (_chapter, index) =>
        `<item id="chapter-${index}" href="chapter-${index}.xhtml" media-type="application/xhtml+xml"/>`
    )
    .join('\n')
  const spineItems = chapters.map((_chapter, index) => `<itemref idref="chapter-${index}"/>`).join('\n')
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${identifier}</dc:identifier>
<dc:title>${title}</dc:title>
<dc:language>zh-CN</dc:language>
${creator}
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
<item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="style" href="style.css" media-type="text/css"/>
${manifestItems}
</manifest>
<spine>
<itemref idref="titlepage"/>
${spineItems}
</spine>
</package>
`
}

const EPUB_CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`

const EPUB_STYLE = `body { font-family: serif; line-height: 1.8; margin: 1.2em; }
h1, h2, h3 { line-height: 1.4; }
h2 { font-size: 1.3em; border-bottom: 1px solid #ddd; padding-bottom: 0.3em; }
p { text-indent: 2em; margin: 0 0 0.8em; }
.title-page { margin-top: 28%; text-align: center; }
.title-page h1 { font-size: 2.2em; margin: 0 0 1.2em; }
.title-page .book-author { text-indent: 0; }
blockquote { margin: 0.8em 0; padding-left: 1em; border-left: 2px solid #bbb; color: #555; }
pre { background: #eee; padding: 0.6em; white-space: pre-wrap; }
table { border-collapse: collapse; width: 100%; margin: 0.8em 0; }
th, td { border: 1px solid #ccc; padding: 0.3em 0.5em; text-align: left; vertical-align: top; }
`

export function buildEpubBuffer(book: BookData, chapters: ExportChapter[]): Buffer {
  // EPUB 规范要求 mimetype 是第一条；adm-zip 默认按名称排序，这里关闭排序
  const zip = new AdmZip(undefined, { noSort: true })
  // mimetype 必须是第一条且不压缩
  zip.addFile('mimetype', Buffer.from('application/epub+zip', 'utf-8'))
  zip.addFile('META-INF/container.xml', Buffer.from(EPUB_CONTAINER, 'utf-8'))
  zip.addFile('OEBPS/content.opf', Buffer.from(epubOpf(book, chapters), 'utf-8'))
  zip.addFile('OEBPS/titlepage.xhtml', Buffer.from(titlePageXhtml(book), 'utf-8'))
  zip.addFile('OEBPS/nav.xhtml', Buffer.from(epubNav(book.title || '未命名', chapters), 'utf-8'))
  zip.addFile('OEBPS/style.css', Buffer.from(EPUB_STYLE, 'utf-8'))
  chapters.forEach((chapter, index) => {
    zip.addFile(
      `OEBPS/chapter-${index}.xhtml`,
      Buffer.from(chapterXhtml(book.title || '未命名', chapter), 'utf-8')
    )
  })
  const mimetype = zip.getEntry('mimetype')
  if (mimetype) mimetype.header.method = 0
  return zip.toBuffer()
}

export interface BookExportPayload {
  buffer: Buffer
  extension: string
}

export function buildBookExportPayload(book: BookData, format: BookExportFormat): BookExportPayload {
  const chapters = collectExportChapters(book)
  switch (format) {
    case 'txt':
      return { buffer: Buffer.from(renderTxt(book, chapters), 'utf-8'), extension: 'txt' }
    case 'html':
      return { buffer: Buffer.from(renderHtml(book, chapters), 'utf-8'), extension: 'html' }
    case 'epub':
      return { buffer: buildEpubBuffer(book, chapters), extension: 'epub' }
    case 'markdown':
    default:
      return { buffer: Buffer.from(renderMarkdown(book, chapters), 'utf-8'), extension: 'md' }
  }
}

/** 跨平台安全文件名：替换非法字符，保留中文；空标题回退 fallback */
export function sanitizeExportFileName(value: string, fallback = 'book'): string {
  let text = String(value ?? '')
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
  if (text.length > 80) text = text.slice(0, 80).replace(/[.\s]+$/g, '')
  if (!text || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(text)) return fallback
  return text
}

export function buildBookExport(
  book: BookData,
  formatChoice: BookExportFormatChoice
): BookExportPayload & { format: BookExportFormat } {
  const format = resolveExportFormat(book.format, formatChoice)
  return { ...buildBookExportPayload(book, format), format }
}
