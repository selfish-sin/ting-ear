import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IngestScheduler } from '../electron/services/ai/ingest-scheduler'
import { IngestService } from '../electron/services/ai/ingest-service'
import { bookContentFingerprint } from '../electron/services/library-storage'
import { testBook } from './helpers/books'

test('manual sync loads only deduplicated targets and skips unchanged books from the lightweight index', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-target-sync-'))
  try {
    const a = testBook(), b = testBook('book-b')
    const reads: string[] = [], uploads: string[] = []
    const nmem = {
      ingestContent: async (input: { name: string }) => { uploads.push(input.name); return { sourceId: 'src-' + uploads.length, isDuplicate: false } },
      getSource: async () => ({ status: 'ready' }),
      listSources: async () => []
    } as never
    const scheduler = new IngestScheduler(
      () => root, nmem, new IngestService(nmem),
      async id => { assert.ok(id, 'full-library read is forbidden'); reads.push(id); assert.equal(id, a.id, 'unselected B must not be loaded'); return a },
      () => {},
      () => [a, b].map(book => ({ id: book.id, title: book.title, fingerprint: bookContentFingerprint(book), sentenceCount: book.sentences.length }))
    )
    const first = await scheduler.syncBooksById([a.id, a.id])
    assert.equal(first.synced, 1)
    assert.equal(first.results.length, 1)
    assert.deepEqual(reads, [a.id])
    const skipped = await scheduler.syncBooksById([a.id])
    assert.equal(skipped.skipped, 1)
    assert.deepEqual(reads, [a.id], 'already current books need no full-text read')
    await scheduler.syncBooksById([a.id], { force: true })
    assert.deepEqual(reads, [a.id, a.id])
    assert.equal(uploads.length, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('load failure and missing target remain actionable while subsequent books continue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-sync-errors-'))
  try {
    const a = testBook(), b = testBook('book-b')
    const nmem = { ingestContent: async () => ({ sourceId: 'src-good', isDuplicate: false }), getSource: async () => ({ status: 'ready' }), listSources: async () => [] } as never
    const progress: number[] = [], reads: string[] = []
    const scheduler = new IngestScheduler(
      () => root, nmem, new IngestService(nmem),
      async id => { reads.push(id); if (id === a.id) throw new Error('测试文件损坏'); return id === b.id ? b : null },
      () => {},
      () => [a, b].map(book => ({ id: book.id, title: book.title, fingerprint: bookContentFingerprint(book), sentenceCount: book.sentences.length }))
    )
    const result = await scheduler.syncBooksById([a.id, 'missing', b.id], {}, done => progress.push(done))
    assert.equal(result.failed, 2)
    assert.equal(result.synced, 1)
    assert.match(result.results[0].error ?? '', /文件损坏/)
    assert.deepEqual(progress, [1, 2, 3])
    assert.deepEqual(reads, [a.id, b.id])
    const ledger = JSON.parse(readFileSync(join(root, 'ingest-status.json'), 'utf8'))
    assert.equal(ledger[a.id]?.status, 'failed')
    assert.match(ledger[a.id]?.error ?? '', /文件损坏/)
    const all = await scheduler.syncAll({ force: true })
    assert.equal(all.failed, 1)
    assert.equal(all.synced, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('legacy head/tail fingerprint must not conceal a change in the middle of the book', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-legacy-sync-'))
  try {
    let current = { ...testBook(), structure: undefined, structureMeta: undefined }
    let uploads = 0
    const nmem = { ingestContent: async () => ({ sourceId: 'src-' + ++uploads, isDuplicate: false }), getSource: async () => ({ status: 'ready' }), listSources: async () => [] } as never
    const scheduler = new IngestScheduler(() => root, nmem, new IngestService(nmem), async () => current, () => {},
      () => [{ id: current.id, title: current.title, fingerprint: bookContentFingerprint(current), sentenceCount: current.sentences.length }])
    await scheduler.syncBooksById([current.id])
    current = { ...current, sentences: current.sentences.map((s, i) => i === 1 ? '中间正文发生了改变，需要整本重传但不应读取其他书籍。' : s) }
    assert.equal((await scheduler.syncBooksById([current.id])).synced, 1)
    assert.equal(uploads, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
