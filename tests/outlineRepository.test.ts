import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ChapterOutlineRepository,
  OUTLINE_CACHE_VERSION,
  OUTLINE_CACHE_MIN_READABLE_VERSION,
  OUTLINE_SCHEMA_LEGACY,
  OUTLINE_SCHEMA_BRIEF,
  OUTLINE_SCHEMA_SUMMARY,
  normalizeOutlineRecord
} from '../electron/services/ai/outline-repository'

const root = mkdtempSync(join(tmpdir(), 'ting-ear-outline-repository-'))
try {
  const repository = new ChapterOutlineRepository(root)

  // === schema=3 纯文本简述：save→load 往返命中 ===
  const summaryRecord = {
    bookId: 'book-summary',
    chapterKey: 'chapter-0',
    chapterIndex: 0,
    contentHash: 'hash-a',
    status: 'generated' as const,
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '本章讲述了内容简述的核心逻辑与实现方式。',
    summaryLength: 500,
    generatedAt: '2026-08-13T00:00:00.000Z'
  }
  assert.equal(repository.load(summaryRecord.bookId, summaryRecord.chapterKey, summaryRecord.contentHash), null, 'save 前应 miss')
  repository.save(summaryRecord)
  const summaryLoaded = repository.load(summaryRecord.bookId, summaryRecord.chapterKey, summaryRecord.contentHash)
  assert.ok(summaryLoaded, 'schema=3 应命中')
  assert.equal(summaryLoaded!.schemaVersion, OUTLINE_SCHEMA_SUMMARY)
  assert.equal(summaryLoaded!.summary, '本章讲述了内容简述的核心逻辑与实现方式。')
  assert.equal(summaryLoaded!.summaryLength, 500)
  assert.equal(summaryLoaded!.sections, undefined, 'schema=3 不应有 sections')

  // hash 不匹配 → miss
  assert.equal(repository.load(summaryRecord.bookId, summaryRecord.chapterKey, 'hash-b'), null)

  // === schema=3 short_chapter 命中 ===
  const shortRecord = {
    bookId: 'book-short',
    chapterKey: 'ch-0',
    chapterIndex: 0,
    contentHash: 'hash-short',
    status: 'short_chapter' as const,
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    generatedAt: '2026-08-13T00:00:00.000Z'
  }
  repository.save(shortRecord)
  const shortLoaded = repository.load('book-short', 'ch-0', 'hash-short')
  assert.ok(shortLoaded, 'schema=3 short_chapter 应命中')
  assert.equal(shortLoaded!.summary, undefined, '短章无 summary')

  // === 旧 schema（1/2）视为 miss，触发重生 ===
  const legacyRecord = {
    bookId: 'book-legacy',
    chapterKey: 'ch-0',
    chapterIndex: 0,
    contentHash: 'hash-legacy',
    status: 'generated' as const,
    schemaVersion: OUTLINE_SCHEMA_LEGACY,
    minimumSections: 2,
    sections: [{ id: 's1', originalTitle: '总论', startOffset: 0 }]
  }
  repository.save(legacyRecord)
  assert.equal(repository.load('book-legacy', 'ch-0', 'hash-legacy'), null, 'schema=1 旧记录应 miss')

  const briefRecord = {
    bookId: 'book-brief',
    chapterKey: 'ch-0',
    chapterIndex: 0,
    contentHash: 'hash-brief',
    status: 'generated' as const,
    schemaVersion: OUTLINE_SCHEMA_BRIEF,
    minimumSections: 2,
    sections: [{ id: 's1', originalTitle: '总论', startOffset: 0 }],
    thesis: '本章主张'
  }
  repository.save(briefRecord)
  assert.equal(repository.load('book-brief', 'ch-0', 'hash-brief'), null, 'schema=2 旧记录应 miss')

  // === 文件格式层面兼容 ===
  const cachePath = join(root, 'outlines', 'book-summary.json')
  const cache = JSON.parse(readFileSync(cachePath, 'utf8')) as { version: number }
  assert.equal(cache.version, OUTLINE_CACHE_VERSION)

  // v2 过旧：整文件不可读
  cache.version = 2
  writeFileSync(cachePath, JSON.stringify(cache), 'utf8')
  assert.equal(repository.load(summaryRecord.bookId, summaryRecord.chapterKey, summaryRecord.contentHash), null)

  // v3 必须可读（历史事故：只认 v4 导致用户磁盘大纲整库 miss）
  mkdirSync(join(root, 'outlines'), { recursive: true })
  const v3Path = join(root, 'outlines', 'book-v3.json')
  writeFileSync(
    v3Path,
    JSON.stringify({
      version: 3,
      records: {
        '0:0:12': {
          bookId: 'book-v3',
          chapterKey: '0:0:12',
          chapterIndex: 0,
          contentHash: 'hash-v3',
          status: 'generated',
          schemaVersion: OUTLINE_SCHEMA_SUMMARY,
          summary: 'v3 文件中的简述内容。',
          summaryLength: 500,
          generatedAt: '2026-07-27T00:00:00.000Z'
        }
      }
    }),
    'utf8'
  )
  const v3Repo = new ChapterOutlineRepository(root)
  const v3Hit = v3Repo.load('book-v3', '0:0:12', 'hash-v3')
  assert.ok(v3Hit, 'v3 cache must hit')
  assert.equal(v3Hit!.schemaVersion, OUTLINE_SCHEMA_SUMMARY)
  assert.equal(v3Hit!.summary, 'v3 文件中的简述内容。')

  // 对 v3 文件 save 一章后：文件抬升到当前版本，旧章仍在
  v3Repo.save({
    bookId: 'book-v3',
    chapterKey: '0:0:13',
    chapterIndex: 1,
    contentHash: 'hash-v3b',
    status: 'generated',
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '新增章的简述。',
    summaryLength: 500,
    generatedAt: '2026-08-13T00:00:00.000Z'
  })
  const v3File = JSON.parse(readFileSync(v3Path, 'utf8')) as {
    version: number
    records: Record<string, { summary?: string }>
  }
  assert.equal(v3File.version, OUTLINE_CACHE_VERSION)
  assert.ok(v3File.records['0:0:13']?.summary)

  // === normalizeOutlineRecord：schema=3 记录 ===
  const normalized = normalizeOutlineRecord({
    bookId: 'x',
    chapterKey: 'k',
    contentHash: 'h',
    status: 'generated',
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '  归一化后的简述  ',
    summaryLength: 1000
  })
  assert.ok(normalized)
  assert.equal(normalized!.schemaVersion, OUTLINE_SCHEMA_SUMMARY)
  assert.equal(normalized!.summary, '归一化后的简述')
  assert.equal(normalized!.summaryLength, 1000)
  assert.equal(normalized!.sections, undefined, 'schema=3 无 sections')

  // 无 schemaVersion 的旧 JSON 归一化为 LEGACY
  const legacyNormalized = normalizeOutlineRecord({
    bookId: 'x',
    chapterKey: 'k',
    contentHash: 'h',
    status: 'generated',
    sections: [{ originalTitle: '一', startOffset: 0 }]
  })
  assert.ok(legacyNormalized)
  assert.equal(legacyNormalized!.schemaVersion, OUTLINE_SCHEMA_LEGACY)

  // failed 状态保存后可读（但 load 不命中，因为 status 检查）
  const failed = { ...summaryRecord, bookId: 'book-failed', chapterKey: 'ch-f', status: 'failed' as const, error: 'timeout' }
  repository.save(failed)
  assert.equal(repository.load('book-failed', 'ch-f', failed.contentHash), null, 'failed 状态不命中')

  repository.deleteBook(summaryRecord.bookId)
  assert.equal(repository.load(summaryRecord.bookId, summaryRecord.chapterKey, summaryRecord.contentHash), null)

  // === loadAny 不受 schemaVersion / status 限制（调试用） ===
  const anyLoaded = repository.loadAny('book-brief', 'ch-0')
  assert.ok(anyLoaded, 'loadAny 应返回旧 schema 记录')
  assert.equal(anyLoaded!.schemaVersion, OUTLINE_SCHEMA_BRIEF)

  console.log('Outline repository result: schema=3 hit, legacy miss, v3 compat, normalize passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}

// 静态导出验证
assert.equal(OUTLINE_CACHE_MIN_READABLE_VERSION, 3)
assert.equal(OUTLINE_SCHEMA_LEGACY, 1)
assert.equal(OUTLINE_SCHEMA_BRIEF, 2)
assert.equal(OUTLINE_SCHEMA_SUMMARY, 3)
