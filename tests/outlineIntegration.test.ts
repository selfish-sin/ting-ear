import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ChapterOutlineRepository, OUTLINE_SCHEMA_SUMMARY } from '../electron/services/ai/outline-repository'
import { hashSentences } from '../src/utils/contentHash'

const root = mkdtempSync(join(tmpdir(), 'ting-ear-outline-integration-'))
try {
  const sentences = Array.from({ length: 12 }, (_, index) => `句子 ${index}`)
  const hash = hashSentences(sentences)
  const repository = new ChapterOutlineRepository(root)

  const recordBase = {
    bookId: 'book-integration',
    chapterKey: '0:0:12',
    chapterIndex: 0,
    status: 'generated' as const,
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '本章整合测试的简述内容。',
    summaryLength: 500,
    generatedAt: '2026-08-13T00:00:00.000Z'
  }
  repository.save({ ...recordBase, contentHash: hash })

  // 重启后命中
  const restarted = new ChapterOutlineRepository(root)
  const hit = restarted.load(recordBase.bookId, recordBase.chapterKey, hash)
  assert.ok(hit, '重启后应命中')
  assert.equal(hit!.status, 'generated')
  assert.equal(hit!.summary, '本章整合测试的简述内容。')

  // hash 不匹配 → miss
  assert.equal(restarted.load(recordBase.bookId, recordBase.chapterKey, hashSentences([...sentences, 'changed'])), null)

  // 删除后 → miss
  restarted.deleteBook(recordBase.bookId)
  assert.equal(restarted.load(recordBase.bookId, recordBase.chapterKey, hash), null)

  console.log('Outline integration result: restart, invalidation, and deletion passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
