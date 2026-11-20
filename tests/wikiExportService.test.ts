import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { BookData, WikiExportProgress, WikiSettings } from '../src/global'
import { normalizeWikiSettings } from '../src/wikiSettings'
import { WikiExportService } from '../electron/services/wiki/wiki-export-service'
import { WikiSyncStore } from '../electron/services/wiki/wiki-sync-store'

const BOOK: BookData = {
  id: 'book-1',
  title: '测试书',
  author: '作者',
  sentences: ['甲甲甲甲', '乙乙乙乙', '丙丙丙丙'],
  chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 3 }]
} as unknown as BookData

function makeHarness(options?: { onEmit?: (progress: WikiExportProgress) => void }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tingear-wiki-svc-data-'))
  const rootA = mkdtempSync(join(tmpdir(), 'tingear-wiki-svc-a-'))
  const rootB = mkdtempSync(join(tmpdir(), 'tingear-wiki-svc-b-'))
  mkdirSync(join(rootA, 'raw'))
  mkdirSync(join(rootB, 'raw'))
  let book = BOOK
  const settings: WikiSettings = normalizeWikiSettings({
    enabled: true,
    projectRoot: rootA,
    // 故意指向必然拒绝连接的端口，避免测试触达真实 Wiki
    apiBase: 'http://127.0.0.1:1'
  })
  const store = new WikiSyncStore(() => dataDir, () => undefined)
  const service = new WikiExportService({
    getSettings: () => settings,
    loadBook: async (bookId) => (bookId === book.id ? book : null),
    syncStore: store,
    emit: options?.onEmit ?? (() => undefined),
    log: () => undefined,
    appVersion: 'test'
  })
  return {
    rootA,
    rootB,
    service,
    setProjectRoot: (path: string) => {
      settings.projectRoot = path
    },
    setBook: (next: BookData) => {
      book = next
    },
    setChunkChars: (value: number) => {
      settings.chapterChunkChars = value
    },
    cleanup: () => {
      rmSync(dataDir, { recursive: true, force: true })
      rmSync(rootA, { recursive: true, force: true })
      rmSync(rootB, { recursive: true, force: true })
    }
  }
}

function exportedFile(root: string, name: string): string {
  return join(root, 'raw', 'sources', 'ting-ear', 'books', 'book-1', name)
}

test('换项目后无需 force 即可导出到新项目（P0 回归）', async (t) => {
  const harness = makeHarness()
  t.after(harness.cleanup)

  const first = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  assert.equal(first.ok, true)
  if (first.ok) assert.equal(first.exported, 1)
  assert.ok(existsSync(exportedFile(harness.rootA, 'ch-0-0-3.md')))

  harness.setProjectRoot(harness.rootB)
  const preview = await harness.service.preview('book-1')
  assert.equal(preview.ok, true)
  if (preview.ok) {
    assert.equal(preview.chapters[0].status, 'notExported')
    assert.equal(preview.chapters[0].defaultSelected, true)
  }

  const switched = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  assert.equal(switched.ok, true)
  if (switched.ok) {
    assert.equal(switched.exported, 1)
    assert.equal(switched.skipped, 0)
  }
  assert.ok(existsSync(exportedFile(harness.rootB, 'ch-0-0-3.md')))
})

test('force 可重写已导出章节，标题变化与分包残留都会触发重导', async (t) => {
  const harness = makeHarness()
  t.after(harness.cleanup)

  await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  const skipped = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  assert.equal(skipped.ok, true)
  if (skipped.ok) assert.equal(skipped.skipped, 1)

  const forced = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'], force: true })
  assert.equal(forced.ok, true)
  if (forced.ok) assert.equal(forced.exported, 1)

  const renamed = {
    ...BOOK,
    chapters: [{ title: '第一章（修订）', startIndex: 0, sentenceCount: 3 }]
  } as unknown as BookData
  harness.setBook(renamed)
  const stalePreview = await harness.service.preview('book-1')
  assert.equal(stalePreview.ok, true)
  if (stalePreview.ok) assert.equal(stalePreview.chapters[0].status, 'stale')

  const retitled = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  assert.equal(retitled.ok, true)
  if (retitled.ok) assert.equal(retitled.exported, 1)
  assert.match(readFileSync(exportedFile(harness.rootA, 'ch-0-0-3.md'), 'utf-8'), /^# 第一章（修订）$/m)

  // 改单章上限后拆成 2 个文件，旧单文件应被标记为残留
  harness.setChunkChars(9)
  const splitPreview = await harness.service.preview('book-1')
  assert.equal(splitPreview.ok, true)
  if (splitPreview.ok) {
    assert.equal(splitPreview.chapters[0].status, 'stale')
    assert.deepEqual(splitPreview.chapters[0].leftoverPaths, [
      'raw/sources/ting-ear/books/book-1/ch-0-0-3.md'
    ])
  }
  const split = await harness.service.exportBook({ bookId: 'book-1', chapterKeys: ['0:0:3'] })
  assert.equal(split.ok, true)
  if (split.ok) assert.equal(split.exported, 1)
  assert.ok(existsSync(exportedFile(harness.rootA, 'ch-0-0-3-p1.md')))
  assert.ok(existsSync(exportedFile(harness.rootA, 'ch-0-0-3-p2.md')))
})

test('取消导出后已写章节保留，未写章节状态不变', async (t) => {
  let serviceRef: WikiExportService | null = null
  let writes = 0
  const harness = makeHarness({
    onEmit: (progress) => {
      if (progress.phase !== 'writing') return
      writes += 1
      if (writes === 1) serviceRef?.cancel('book-1')
    }
  })
  t.after(harness.cleanup)
  harness.setBook({
    ...BOOK,
    chapters: [
      { title: '第一章', startIndex: 0, sentenceCount: 1 },
      { title: '第二章', startIndex: 1, sentenceCount: 1 },
      { title: '第三章', startIndex: 2, sentenceCount: 1 }
    ]
  } as unknown as BookData)
  serviceRef = harness.service

  const result = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.status, 'cancelled')
    assert.equal(result.exported, 1)
    assert.equal(result.failed, 0)
  }
  assert.ok(existsSync(exportedFile(harness.rootA, 'ch-0-0-1.md')))
  assert.ok(!existsSync(exportedFile(harness.rootA, 'ch-1-1-1.md')))

  const preview = await harness.service.preview('book-1')
  assert.equal(preview.ok, true)
  if (preview.ok) {
    assert.equal(preview.chapters[0].status, 'exported')
    assert.equal(preview.chapters[1].status, 'notExported')
    assert.equal(preview.chapters[2].status, 'notExported')
  }
})
