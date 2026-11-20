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
  chapters: [
    { title: '第一章', startIndex: 0, sentenceCount: 1 },
    { title: '第二章', startIndex: 1, sentenceCount: 1 },
    { title: '第三章', startIndex: 2, sentenceCount: 1 }
  ]
} as unknown as BookData

function makeHarness(options?: {
  onEmit?: (progress: WikiExportProgress) => void
  syncStore?: WikiSyncStore
}) {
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
    syncStore: options?.syncStore ?? store,
    emit: options?.onEmit ?? (() => undefined),
    log: () => undefined,
    appVersion: 'test'
  })
  return {
    rootA,
    rootB,
    dataDir,
    store,
    service,
    setProjectRoot: (path: string) => {
      settings.projectRoot = path
    },
    setBook: (next: BookData) => {
      book = next
    },
    setMaxChars: (value: number) => {
      settings.bookFileMaxChars = value
    },
    cleanup: () => {
      rmSync(dataDir, { recursive: true, force: true })
      rmSync(rootA, { recursive: true, force: true })
      rmSync(rootB, { recursive: true, force: true })
    }
  }
}

function exportedFile(root: string, name: string): string {
  return join(root, 'raw', 'sources', 'ting-ear', 'books', '测试书-book-1', name)
}

test('换项目后无需 force 即可导出整本到新项目（P0 回归）', async (t) => {
  const harness = makeHarness()
  t.after(harness.cleanup)

  const first = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(first.ok, true)
  if (first.ok) assert.equal(first.exported, 3)
  assert.ok(existsSync(exportedFile(harness.rootA, '测试书.md')))

  harness.setProjectRoot(harness.rootB)
  const preview = await harness.service.preview('book-1')
  assert.equal(preview.ok, true)
  if (preview.ok) assert.equal(preview.chapters[0].status, 'notExported')

  const switched = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(switched.ok, true)
  if (switched.ok) {
    assert.equal(switched.exported, 3)
    assert.equal(switched.skipped, 0)
  }
  assert.ok(existsSync(exportedFile(harness.rootB, '测试书.md')))
})

test('未变化时整本跳过；force 与标题变化会重写同一个书源文件', async (t) => {
  const harness = makeHarness()
  t.after(harness.cleanup)

  await harness.service.exportBook({ bookId: 'book-1' })
  const skipped = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(skipped.ok, true)
  if (skipped.ok) assert.equal(skipped.skipped, 3)

  const forced = await harness.service.exportBook({ bookId: 'book-1', force: true })
  assert.equal(forced.ok, true)
  if (forced.ok) assert.equal(forced.exported, 3)

  harness.setBook({
    ...BOOK,
    chapters: [
      { title: '第一章（修订）', startIndex: 0, sentenceCount: 1 },
      { title: '第二章', startIndex: 1, sentenceCount: 1 },
      { title: '第三章', startIndex: 2, sentenceCount: 1 }
    ]
  } as unknown as BookData)
  const stalePreview = await harness.service.preview('book-1')
  assert.equal(stalePreview.ok, true)
  if (stalePreview.ok) assert.equal(stalePreview.chapters[0].status, 'stale')

  const retitled = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(retitled.ok, true)
  if (retitled.ok) assert.equal(retitled.exported, 3)
  const markdown = readFileSync(exportedFile(harness.rootA, '测试书.md'), 'utf-8')
  assert.match(markdown, /^# 测试书$/m)
  assert.match(markdown, /^## 第一章（修订）$/m)
})

test('超过文件上限时按章边界拆包，旧整本文件保留为残留提醒', async (t) => {
  const harness = makeHarness()
  t.after(harness.cleanup)

  await harness.service.exportBook({ bookId: 'book-1' })
  harness.setMaxChars(9)
  const preview = await harness.service.preview('book-1')
  assert.equal(preview.ok, true)
  if (preview.ok) {
    assert.equal(preview.chapters[0].status, 'stale')
    assert.equal(preview.fileParts, 2)
  }

  const split = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(split.ok, true)
  if (split.ok) assert.equal(split.exported, 3)
  assert.ok(existsSync(exportedFile(harness.rootA, '测试书-p1.md')))
  assert.ok(existsSync(exportedFile(harness.rootA, '测试书-p2.md')))

  const after = await harness.service.preview('book-1')
  assert.equal(after.ok, true)
  if (after.ok) {
    assert.equal(after.chapters[0].status, 'exported')
    assert.deepEqual(after.leftoverPaths, ['raw/sources/ting-ear/books/测试书-book-1/测试书.md'])
  }
})

test('项目目录缺少 raw/ 时拒绝导出，不自动建目录', async (t) => {
  const harness = makeHarness()
  const badRoot = mkdtempSync(join(tmpdir(), 'tingear-wiki-bad-'))
  t.after(() => {
    harness.cleanup()
    rmSync(badRoot, { recursive: true, force: true })
  })
  harness.setProjectRoot(badRoot)

  const preview = await harness.service.preview('book-1')
  assert.equal(preview.ok, false)
  const result = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'pathInvalid')
  assert.ok(!existsSync(join(badRoot, 'raw')))
})

test('取消导出后已写出的分包保留，未写出的不再生成', async (t) => {
  let serviceRef: WikiExportService | null = null
  let writes = 0
  const harness = makeHarness({
    onEmit: (progress) => {
      if (progress.phase !== 'writing') return
      writes += 1
      // 模拟真实用户取消：取消请求在写文件后异步到达，必须等主进程让出事件循环才生效
      if (writes === 1) queueMicrotask(() => serviceRef?.cancel('book-1'))
    }
  })
  t.after(harness.cleanup)
  serviceRef = harness.service
  harness.setMaxChars(4)

  const result = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.status, 'cancelled')
  assert.ok(existsSync(exportedFile(harness.rootA, '测试书-p1.md')))
  assert.ok(!existsSync(exportedFile(harness.rootA, '测试书-p2.md')))
  assert.ok(!existsSync(exportedFile(harness.rootA, '测试书-p3.md')))
})

test('账本保存失败不报成功，也不会把这本书永久锁在「正在导出」', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tingear-wiki-svc-ledger-'))
  const realStore = new WikiSyncStore(() => dataDir, () => undefined)
  const throwingStore = {
    load: (projectRoot: string) => realStore.load(projectRoot),
    update: async () => {
      throw new Error('EPERM: 账本不可写')
    }
  } as unknown as WikiSyncStore
  const harness = makeHarness({ syncStore: throwingStore })
  t.after(() => {
    harness.cleanup()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const first = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(first.ok, true)
  if (first.ok) {
    // 文件写出了但账本没记上：必须如实标失败，不能报 exported
    assert.equal(first.status, 'partial')
    assert.equal(first.exported, 0)
    assert.equal(first.failed, 3)
    assert.match(first.chapters[0].error ?? '', /账本保存失败/)
  }

  // 锁必须已释放：紧接着的第二次导出不能返回 busy
  const second = await harness.service.exportBook({ bookId: 'book-1' })
  assert.equal(second.ok, true)
  assert.ok(!(second.ok === false && second.code === 'busy'), '账本失败不能把书锁死')
})
