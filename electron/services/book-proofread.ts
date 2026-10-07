import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { BookData, EditRecord } from '../../src/global'
import { stripProofreadMarkup, diffSentenceStats } from '../utils/proofreadText'
import { splitSentences } from './parsers/textPreprocessor'
import { decodeBufferSafe } from './parsers/txtParser'
import { formatFullTime } from '../../src/utils/timeFormat'
import { healBookLayoutForReading, mapChaptersToNewSentences, normalizeBookData, normalizeChapters } from '../../src/utils/bookData'
import { generatePseudoStructure } from './parsers/structureBuilder'
import { chaptersToBoundaries } from './parsers/chapterBuilder'
import { hashSentences } from '../../src/utils/contentHash'

export function readProofreadSentences(filePath: string): string[] {
  const sentences = splitSentences(stripProofreadMarkup(decodeBufferSafe(readFileSync(filePath))))
  if (!sentences.length) throw new Error('导入文件没有可朗读文本，已保留原书内容')
  return sentences
}

export function previewProofreadExport(book: BookData) {
  return {
    sentenceCount: book.sentences.length,
    charCount: book.sentences.reduce((sum, sentence) => sum + sentence.length, 0),
    preview: book.sentences.slice(0, 30)
  }
}

export function previewProofread(book: BookData, sentences: string[]) {
  return { stats: diffSentenceStats(book.sentences, sentences), preview: sentences.slice(0, 30) }
}

/** 后台同书事务消费最新主本：external 记录是导入前备份，原文锚点不变。 */
export function importProofreadDocument(book: BookData, sentences: string[]) {
  const oldCount = book.sentences.length
  const now = new Date()
  const backup: EditRecord = {
    id: `edit_${randomUUID()}`, type: 'external',
    label: `导入校对稿前 · ${formatFullTime(now)}`, timestamp: now.toISOString(),
    sentenceCount: oldCount, sentences: book.sentences
  }
  const chapters = normalizeChapters(
    mapChaptersToNewSentences(book.chapters, book.sentences, sentences), sentences.length
  )
  const updated = normalizeBookData({
    ...book, sentences, chapters, sourceBoundaries: chaptersToBoundaries(chapters),
    editHistory: [...(book.editHistory || []).filter(r => r.type !== 'external'), backup].slice(-20),
    structure: generatePseudoStructure(sentences, chapters).structure,
    structureMeta: { schemaVersion: 1, contentHash: hashSentences(sentences), sourceFormat: 'proofread' }
  })
  if (!updated) throw new Error('导入结果无效，已保留原书内容')
  return { book: healBookLayoutForReading(updated).book, stats: { oldCount, newCount: sentences.length } }
}
