import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BookData } from '../../src/global'
import type { CleanRule } from '../../src/cleanRules'
import { parseEpub } from './parsers/epubParser'
import { parseTxt } from './parsers/txtParser'
import { parsePdf } from './parsers/pdfParser'
import { parseDocx } from './parsers/docxParser'
import { parseMarkdown } from './parsers/mdParser'
import { parseHtml } from './parsers/htmlParser'
import { preprocessText, splitSentences } from './parsers/textPreprocessor'
import { buildSkeletonStructure, healBookLayoutForReading, isUnhealthyBookLayout, mapChaptersToNewSentences, MAX_STRUCTURE_BLOCKS_IN_MEMORY, normalizeBookData, normalizeChapters, normalizeSentences } from '../../src/utils/bookData'
import { generatePseudoStructure, regroupStructuredChapters, validateStructure } from './parsers/structureBuilder'
import { buildChaptersByMode, chaptersToBoundaries, type Boundary } from './parsers/chapterBuilder'
import { hashSentences } from '../../src/utils/contentHash'

export interface ParsedBookFile {
  title: string
  author: string
  sentences: string[]
  chapters: Array<{ title: string; startIndex: number; sentenceCount: number }>
  sourceBoundaries?: Boundary[]
  epubCoverDataUrl?: string
  structure?: import('../../src/global').StructuredChapter[]
  structureMeta?: import('../../src/global').StructureMeta
  /** 全书级「原始换行」句末下标（伪结构书用，渲染成 <br/>） */
  lineBreaks?: number[]
}

/** 解析结果统一补全 sourceBoundaries + original 默认章节 */
function finalizeParsedChapters(parsed: ParsedBookFile): ParsedBookFile {
  const sentences = parsed.sentences || []
  const sourceBoundaries: Boundary[] =
    parsed.sourceBoundaries && parsed.sourceBoundaries.length > 0
      ? parsed.sourceBoundaries
      : chaptersToBoundaries(parsed.chapters || [])
  const chapters = normalizeChapters(
    buildChaptersByMode(sentences.length, sourceBoundaries, 'original'),
    sentences.length
  )
  return { ...parsed, sentences, chapters, sourceBoundaries }
}

/** 按扩展名分发到对应 parser（file:import 与 book:reparse 共用） */
export async function parseBookFile(filePath: string, ext: string, cacheDir: string): Promise<ParsedBookFile> {
  let parsed: ParsedBookFile
  if (ext === 'epub') {
    const r = await parseEpub(filePath, cacheDir)
    parsed = {
      title: r.title,
      author: r.author,
      sentences: r.sentences,
      chapters: r.chapters,
      sourceBoundaries: r.sourceBoundaries,
      epubCoverDataUrl: r.coverDataUrl,
      structure: r.structure,
      structureMeta: r.structureMeta
    }
  } else if (ext === 'txt') {
    parsed = { ...parseTxt(filePath) }
  } else if (ext === 'pdf') {
    parsed = { ...(await parsePdf(filePath)) }
  } else if (ext === 'docx') {
    parsed = { ...(await parseDocx(filePath)) }
  } else if (ext === 'md') {
    const r = parseMarkdown(filePath)
    parsed = {
      title: r.title,
      author: r.author,
      sentences: r.sentences,
      chapters: r.chapters,
      sourceBoundaries: r.sourceBoundaries,
      structure: r.structure,
      structureMeta: r.structureMeta
    }
  } else if (ext === 'html' || ext === 'htm') {
    parsed = { ...parseHtml(filePath) }
  } else {
    throw new Error(`不支持的格式: ${ext}`)
  }
  return finalizeParsedChapters(parsed)
}

export function prepareImportedBook(parsed: ParsedBookFile, existingBook: BookData | null, filePath: string, ext: string, newId: string, dataDir: string, emitProgress: (phase: string, detail?: string) => void): BookData {
  const title = parsed.title
  const author = parsed.author || '未知作者'
  const epubCoverDataUrl = parsed.epubCoverDataUrl
  const parsedStructure = parsed.structure
  const parsedStructureMeta = parsed.structureMeta

  emitProgress('normalizing', '正在分句与结构化…')
  const sentences = normalizeSentences(parsed.sentences)
  const chapters = normalizeChapters(parsed.chapters, sentences.length)
  const sourceBoundaries = parsed.sourceBoundaries || chaptersToBoundaries(chapters)
  if (sentences.length === 0) {
    const emptyHint =
      ext === 'pdf'
        ? '无法提取文本内容。扫描版 PDF 仅有图片层，请先 OCR 或改用文字版 PDF/EPUB/TXT'
        : '无法提取文本内容，请确认文件未损坏'
    throw new Error(emptyHint)
  }

  // === 结构化处理 ===
  // 有解析产出的 structure（MD/EPUB）先按 original 切开超长章；其他格式生成 pseudo
  let finalStructure = parsedStructure
  let finalStructureMeta = parsedStructureMeta
  if (finalStructure?.length) {
    const refined = regroupStructuredChapters(finalStructure, { mode: 'original' })
    finalStructure = refined.structure
    // 章表以 finalize 的 chapters 为准；若 structure 仍巨量 block 则改骨架入库
    let blockCount = 0
    for (const ch of finalStructure) blockCount += ch.blocks?.length || 0
    if (blockCount > MAX_STRUCTURE_BLOCKS_IN_MEMORY) {
      finalStructure = buildSkeletonStructure(chapters)
      finalStructureMeta = finalStructureMeta
        ? {
            ...finalStructureMeta,
            sourceFormat: `${finalStructureMeta.sourceFormat || 'import'}-skeleton`
          }
        : undefined
    }
  } else {
    const pseudo = generatePseudoStructure(sentences, chapters, parsed.lineBreaks)
    finalStructure = pseudo.structure
    finalStructureMeta = pseudo.structureMeta
  }

  // Check for existing book with same path（轻量查 index，不读全部书文件）
  emitProgress('saving', '正在写入书架…')

  // 哈希只算一次；旧书优先用 structureMeta.contentHash，避免再扫一遍全文
  const incomingContentHash = hashSentences(sentences)
  const existingStructureValid = existingBook ? validateStructure(existingBook) : false
  const existingHash =
    existingBook?.structureMeta?.contentHash ||
    (existingBook ? hashSentences(existingBook.sentences) : null)

  // 正文是否实质变化：比较全文稳定哈希，避免后文变化却错误沿用旧结构。
  const contentChanged = !existingBook || existingHash !== incomingContentHash

  const structureMetaForSave =
    !contentChanged && existingStructureValid
      ? existingBook?.structureMeta
      : finalStructureMeta
        ? { ...finalStructureMeta, contentHash: incomingContentHash, schemaVersion: 1 as const }
        : {
            schemaVersion: 1 as const,
            contentHash: incomingContentHash,
            sourceFormat: ext
          }

  // 传入已算 contentHash，避免 normalize 内再扫一遍全文
  const book = normalizeBookData(
    {
      ...existingBook,
      id: existingBook?.id || newId,
      title: existingBook?.title || title,
      originalTitle: title,
      author,
      filePath,
      format: ext,
      sentences,
      chapters,
      sourceBoundaries,
      // 导入默认「原始」切法；用户在预选页可改合并并写库
      chapterMode: 'original' as const,
      currentChapterIndex: existingBook?.currentChapterIndex ?? 0,
      currentSentenceIndex: existingBook?.currentSentenceIndex ?? 0,
      progressPercent: existingBook?.progressPercent ?? 0,
      isCompleted: existingBook?.isCompleted ?? false,
      addedAt: existingBook?.addedAt || new Date().toISOString(),
      lastReadAt: new Date().toISOString(),
      bookmarks: existingBook?.bookmarks || [],
      // 重导入且正文变了：用新正文作为原文，并丢弃失效的清洗版本
      originalSentences: contentChanged ? sentences : (existingBook?.originalSentences ?? sentences),
      editHistory: contentChanged ? undefined : existingBook?.editHistory,
      timeMap: contentChanged ? undefined : existingBook?.timeMap,
      // 结构化：内容未变且旧 structure 健康才沿用；病态旧数据绝不「修完又盖回去」
      structure:
        !contentChanged &&
        existingStructureValid &&
        existingBook &&
        !isUnhealthyBookLayout(existingBook)
          ? existingBook.structure
          : finalStructure,
      structureMeta: structureMetaForSave
    },
    { contentHash: incomingContentHash }
  )

  if (!book) {
    throw new Error('解析结果不包含可朗读的有效文本')
  }

  // 入库关口：统一治愈超长章 / 巨 structure（与打开路径同一把尺子）
  let bookToSave = healBookLayoutForReading(book).book

  // 封面先写好再一次性落盘，避免 saveSingleBook 两次
  if (epubCoverDataUrl && bookToSave.coverSource !== 'custom') {
    try {
      const coversDir = join(dataDir, 'covers')
      if (!existsSync(coversDir)) mkdirSync(coversDir, { recursive: true })
      const base64 = epubCoverDataUrl.replace(/^data:[^;]+;base64,/, '')
      const coverPath = join(coversDir, `${bookToSave.id}.png`)
      writeFileSync(coverPath, Buffer.from(base64, 'base64'))
      bookToSave = { ...bookToSave, coverPath, coverSource: 'auto' }
    } catch (error) {
      emitProgress('warning', `封面保存失败：${String(error)}`)
    }
  }

  return bookToSave
}

export function reprocessBookDocument(book: BookData, rules: CleanRule[]) {
  const oldSentenceCount = book.sentences.length
  // Join all sentences, preprocess, re-split
  const joined = book.sentences.join('\n')
  const { text, stats } = preprocessText(joined, rules)
  const newSentences = splitSentences(text)
  if (newSentences.length === 0) {
    throw new Error('处理后没有可朗读文本，已保留原书内容')
  }

  // Rebuild chapters: search for first sentence of each old chapter in new sentences.
  // Fallback to proportional mapping if text not found.
  const chapterList = mapChaptersToNewSentences(book.chapters, book.sentences, newSentences)
  const chapters = normalizeChapters(chapterList, newSentences.length)
  // 正文已变，structure 的 block.text 会过期（渲染端读 block.text），必须重建伪结构；
  // 否则清洗后 AI 阅读正文仍是旧文本（与导入校对稿重建同规，contentHash 也随之更新，
  // 否则 outline 缓存按旧 hash 命中错内容）
  const pseudo = generatePseudoStructure(newSentences, chapters)

  const updatedBook = normalizeBookData({
    ...book,
    sentences: newSentences,
    chapters,
    sourceBoundaries: chaptersToBoundaries(chapters),
    structure: pseudo.structure,
    structureMeta: {
      schemaVersion: 1 as const,
      contentHash: hashSentences(newSentences),
      sourceFormat: 'reprocessed'
    }
  })
  if (!updatedBook) {
    throw new Error('处理结果无效，已保留原书内容')
  }
  return { book: updatedBook, stats, oldSentenceCount }
}
