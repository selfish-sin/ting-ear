import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildReconcileModel,
  computeLedgerCorrections,
  type ReconcileInput
} from '../electron/services/ai/kb-reconcile'
import { IngestScheduler } from '../electron/services/ai/ingest-scheduler'
import { IngestService } from '../electron/services/ai/ingest-service'
import type { NmemBridge, NmemSourceInfo, NmemIngestResult } from '../electron/services/ai/nmem-bridge'
import type { BookSyncState } from '../electron/services/ai/ingest-service'
import type { BookData } from '../src/global'

function makeSource(overrides: Partial<NmemSourceInfo> = {}): NmemSourceInfo {
  return {
    id: 'src-1',
    name: '测试书 [bookId=book-1]',
    status: 'ready',
    ...overrides
  }
}

function makeLocalState(overrides: Partial<BookSyncState> = {}): BookSyncState {
  return {
    sourceId: 'src-1',
    contentHash: 'abc123',
    status: 'searchable',
    updatedAt: '2026-08-08T00:00:00.000Z',
    fingerprint: 'fp-1',
    ...overrides
  }
}

function makeInput(overrides: Partial<ReconcileInput> = {}): ReconcileInput {
  return {
    online: true,
    sources: [],
    status: {},
    bookIndex: [{ id: 'book-1', fingerprint: 'fp-1', sentenceCount: 10, title: '测试书' }],
    bookTitles: new Map([['book-1', '测试书']]),
    vectors: new Map(),
    ...overrides
  }
}

function makeBook(overrides: Partial<BookData> = {}): BookData {
  const sentences = overrides.sentences || [
    '第一句关于经济危机。',
    '第二句关于社会变革。',
    '第三句关于政治整合。'
  ]
  return {
    id: 'book-1',
    title: '测试之书',
    author: '作者',
    filePath: '',
    format: 'txt',
    sentences,
    chapters: [
      { title: '第一章', startIndex: 0, sentenceCount: 1 },
      { title: '第二章', startIndex: 1, sentenceCount: 1 },
      { title: '第三章', startIndex: 2, sentenceCount: 1 }
    ],
    currentChapterIndex: 0,
    currentSentenceIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: '2026-07-27T00:00:00.000Z',
    lastReadAt: '2026-07-27T00:00:00.000Z',
    ...overrides
  }
}

class FakeNmem {
  calls: Array<{ content: string; name: string; sourceType: string }> = []
  sources = new Map<string, NmemSourceInfo>()
  nextId = 1
  offline = false

  async checkHealth() {
    if (this.offline) throw new Error('offline')
    return { status: 'online' as const, checkedAt: new Date().toISOString() }
  }

  async ingestContent(input: {
    content: string
    name: string
    sourceType: string
  }): Promise<NmemIngestResult> {
    if (this.offline) throw new Error('offline')
    this.calls.push(input)
    const id = `src-${this.nextId++}`
    this.sources.set(id, { id, name: input.name, status: 'ready' })
    return { sourceId: id, isDuplicate: false }
  }

  async getSource(sourceId: string): Promise<NmemSourceInfo | null> {
    if (this.offline) throw new Error('offline')
    return this.sources.get(sourceId) || null
  }

  async listSources(): Promise<NmemSourceInfo[]> {
    return [...this.sources.values()]
  }

  async deleteSource(sourceId: string): Promise<boolean> {
    if (this.sources.has(sourceId)) {
      this.sources.delete(sourceId)
      return true
    }
    return false
  }

  async search(): Promise<never[]> {
    return []
  }
}

async function main(): Promise<void> {
  console.log('\nKB Reconcile')

  // 在线 + 远程有源 → ready
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource({ id: 'src-1', status: 'ready', version: 1 })],
      status: { 'book-1': makeLocalState({ sourceId: 'src-1' }) }
    }))
    assert.equal(result.online, true)
    assert.equal(result.rows.length, 1)
    assert.equal(result.rows[0].remoteStatus, 'ready')
    assert.equal(result.rows[0].remoteVersion, 1)
    assert.equal(result.rows[0].duplicateCount, 0)
    assert.equal(result.orphans.length, 0)
    console.log('  ok online with ready source → ready')
  }

  // 在线 + 远程 processing → indexing
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource({ status: 'processing' })]
    }))
    assert.equal(result.rows[0].remoteStatus, 'indexing')
    console.log('  ok online with processing source → indexing')
  }

  // 在线 + 远程 failed → failed with error
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource({ status: 'failed', error: 'parse error' })]
    }))
    assert.equal(result.rows[0].remoteStatus, 'failed')
    assert.equal(result.rows[0].remoteError, 'parse error')
    console.log('  ok online with failed source → failed with error')
  }

  // 在线 + 远程无源 → missing
  {
    const result = buildReconcileModel(makeInput({
      sources: []
    }))
    assert.equal(result.rows[0].remoteStatus, 'missing')
    console.log('  ok online with no source → missing')
  }

  // 在线 + 重复源 → duplicateCount = N-1
  {
    const result = buildReconcileModel(makeInput({
      sources: [
        makeSource({ id: 's1', status: 'ready', version: 2 }),
        makeSource({ id: 's2', status: 'ready', version: 1 }),
        makeSource({ id: 's3', status: 'processing', version: 3 })
      ],
      status: { 'book-1': makeLocalState({ sourceId: 's1' }) }
    }))
    assert.equal(result.rows[0].duplicateCount, 2)
    // pickPreferredSource: ready + higher version wins
    assert.equal(result.rows[0].remoteVersion, 2)
    assert.equal(result.rows[0].remoteStatus, 'ready')
    console.log('  ok duplicate sources → duplicateCount=2, picks ready v2')
  }

  // 在线 + 孤儿源（远程有 bookId 但书架无此书）
  {
    const result = buildReconcileModel(makeInput({
      sources: [
        makeSource({ id: 's1', name: '旧书 [bookId=ghost-1]', status: 'ready' }),
        makeSource({ id: 's2', name: '旧书 [bookId=ghost-1]', status: 'ready', version: 2 })
      ]
    }))
    assert.equal(result.rows.length, 1) // 只有书架里的 book-1
    assert.equal(result.orphans.length, 2) // 两个 ghost-1 源
    console.log('  ok orphan sources detected')
  }

  // 内容变更：双边 fingerprint 都有且不等 → contentChanged=true
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource()],
      status: { 'book-1': makeLocalState({ fingerprint: 'old-fp' }) },
      bookIndex: [{ id: 'book-1', fingerprint: 'new-fp', sentenceCount: 10 }]
    }))
    assert.equal(result.rows[0].contentChanged, true)
    console.log('  ok content changed detected when both fingerprints exist')
  }

  // 内容不变：fingerprint 相同 → contentChanged=false
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource()],
      status: { 'book-1': makeLocalState({ fingerprint: 'same-fp' }) },
      bookIndex: [{ id: 'book-1', fingerprint: 'same-fp', sentenceCount: 10 }]
    }))
    assert.equal(result.rows[0].contentChanged, false)
    console.log('  ok content unchanged when fingerprints match')
  }

  // 旧记录无 fingerprint → contentChanged=false（不误报）
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource()],
      status: { 'book-1': makeLocalState({ fingerprint: undefined }) },
      bookIndex: [{ id: 'book-1', fingerprint: 'new-fp', sentenceCount: 10 }]
    }))
    assert.equal(result.rows[0].contentChanged, false)
    console.log('  ok no fingerprint → no false content-changed alarm')
  }

  // 离线 → 所有书 remoteStatus=unknown，无孤儿
  {
    const result = buildReconcileModel(makeInput({
      online: false,
      error: 'Connection refused',
      status: { 'book-1': makeLocalState() }
    }))
    assert.equal(result.online, false)
    assert.equal(result.error, 'Connection refused')
    assert.equal(result.rows.length, 1)
    assert.equal(result.rows[0].remoteStatus, 'unknown')
    assert.equal(result.orphans.length, 0)
    // 本地账本仍然展示
    assert.ok(result.rows[0].local)
    console.log('  ok offline → unknown status, local state still shown')
  }

  // 向量元信息合并
  {
    const result = buildReconcileModel(makeInput({
      sources: [makeSource()],
      vectors: new Map([['book-1', { exists: true, model: 'text-embedding-3-small', dimension: 1536, chunkCount: 42, createdAt: '2026-08-01' }]])
    }))
    assert.equal(result.rows[0].vector.exists, true)
    assert.equal(result.rows[0].vector.model, 'text-embedding-3-small')
    assert.equal(result.rows[0].vector.chunkCount, 42)
    console.log('  ok vector metadata merged into row')
  }

  // 多本书混合状态
  {
    const result = buildReconcileModel(makeInput({
      sources: [
        makeSource({ id: 's1', name: '书A [bookId=a]', status: 'ready', version: 1 }),
        makeSource({ id: 's2', name: '书B [bookId=b]', status: 'processing' })
      ],
      status: {
        'a': makeLocalState({ sourceId: 's1' }),
        'b': makeLocalState({ sourceId: 's2' })
      },
      bookIndex: [
        { id: 'a', fingerprint: 'fp-a', sentenceCount: 10 },
        { id: 'b', fingerprint: 'fp-b', sentenceCount: 20 }
      ],
      bookTitles: new Map([['a', '书A'], ['b', '书B']]),
      vectors: new Map([
        ['a', { exists: true, model: 'm1', dimension: 128, chunkCount: 5 }],
        ['b', { exists: false }]
      ])
    }))
    assert.equal(result.rows.length, 2)
    const rowA = result.rows.find(r => r.bookId === 'a')!
    const rowB = result.rows.find(r => r.bookId === 'b')!
    assert.equal(rowA.remoteStatus, 'ready')
    assert.equal(rowB.remoteStatus, 'indexing')
    assert.equal(rowA.vector.chunkCount, 5)
    assert.equal(rowB.vector.exists, false)
    console.log('  ok multi-book mixed statuses')
  }

  // 非 ting-ear 源被跳过
  {
    const result = buildReconcileModel(makeInput({
      sources: [
        makeSource({ id: 's1', name: '别人的笔记.txt', status: 'ready' }),
        makeSource({ id: 's2', name: '书 [bookId=book-1]', status: 'ready' })
      ]
    }))
    assert.equal(result.orphans.length, 0)
    assert.equal(result.rows[0].remoteStatus, 'ready')
    console.log('  ok non-ting-ear sources skipped')
  }

  // ── overview：本地即时总览（不打网络） ──
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-overview-'))
    try {
      const nmem = new FakeNmem()
      const ingest = new IngestService(nmem as unknown as NmemBridge)
      const book = makeBook()
      const scheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [book],
        () => undefined,
        () => [{ id: book.id, title: book.title, fingerprint: 'fp-1', sentenceCount: 3 }]
      )

      // 先建本地账本（模拟已同步过）
      const status = {
        'book-1': {
          sourceId: 'src-1',
          contentHash: 'abc123',
          status: 'searchable',
          updatedAt: '2026-08-08T00:00:00.000Z'
        } as BookSyncState
      }
      writeFileSync(join(root, 'ingest-status.json'), JSON.stringify(status), 'utf-8')

      // 写一个向量元文件
      mkdirSync(join(root, 'vectors'), { recursive: true })
      writeFileSync(
        join(root, 'vectors', 'book-1.json'),
        JSON.stringify({
          bookId: 'book-1',
          model: 'bge-m3',
          dimension: 1024,
          createdAt: '2026-08-01T00:00:00.000Z',
          chunks: [{ text: 'x', vec: [], chapter: 0, chapterTitle: '第一章' }]
        }),
        'utf-8'
      )

      const overview = await scheduler.overview()
      assert.equal(overview.online, false)
      assert.equal(overview.rows.length, 1)
      const row = overview.rows[0]
      assert.equal(row.bookId, 'book-1')
      assert.equal(row.title, '测试之书')
      assert.equal(row.local?.sourceId, 'src-1')
      assert.equal(row.vector.exists, true)
      assert.equal(row.vector.model, 'bge-m3')
      assert.equal(row.vector.chunkCount, 1)
      // overview 不碰网络：FakeNmem 无任何调用
      assert.equal(nmem.calls.length, 0)
      console.log('  ok overview returns shelf + ledger + vector meta without network')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ── syncBooksById：skipped 语义（hash 匹配 → skipped=true；不匹配 → 真上传） ──
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-skipped-'))
    try {
      const nmem = new FakeNmem()
      const ingest = new IngestService(nmem as unknown as NmemBridge)
      const book = makeBook()
      const scheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [book],
        () => undefined
      )

      // 首次：无记录 → 真上传（ok=true, 无 skipped）
      const first = await scheduler.syncBooksById([book.id])
      assert.equal(first.results.length, 1)
      assert.equal(first.results[0].ok, true)
      assert.equal(first.results[0].skipped, undefined)
      assert.equal(first.synced, 1)
      assert.equal(first.skipped, 0)
      assert.equal(nmem.calls.length, 1)

      // 第二次：内容未变 → skipped=true，不再上传
      const second = await scheduler.syncBooksById([book.id])
      assert.equal(second.results[0].ok, true)
      assert.equal(second.results[0].skipped, true)
      assert.equal(second.synced, 0)
      assert.equal(second.skipped, 1)
      assert.equal(nmem.calls.length, 1, 'skipped must not re-upload')

      // force → 真重传（skipped 不存在）
      const forced = await scheduler.syncBooksById([book.id], { force: true })
      assert.equal(forced.results[0].skipped, undefined)
      assert.equal(forced.synced, 1)
      assert.equal(nmem.calls.length, 2)

      // 内容变更 → 真上传（不 skipped）
      const changed = makeBook({ sentences: [...(book.sentences ?? []), '新增一句关于市场。'] })
      const changedScheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [changed],
        () => undefined
      )
      const afterChange = await changedScheduler.syncBooksById(['book-1'])
      assert.equal(afterChange.results[0].ok, true)
      assert.equal(afterChange.results[0].skipped, undefined)
      assert.equal(nmem.calls.length, 3, 'content change must re-upload')
      console.log('  ok syncBooksById skipped semantics (skip on unchanged, upload on first/force/change)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ── getBookIngestStatus：远程核对（unknown / 离线信任账本） ──
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-bookstatus-'))
    try {
      const nmem = new FakeNmem()
      const ingest = new IngestService(nmem as unknown as NmemBridge)
      const book = makeBook()
      const scheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [book],
        () => undefined
      )
      writeFileSync(
        join(root, 'ingest-status.json'),
        JSON.stringify({
          'book-1': {
            sourceId: 'src-missing',
            contentHash: 'abc123',
            status: 'searchable',
            updatedAt: '2026-08-08T00:00:00.000Z'
          }
        }),
        'utf-8'
      )

      // 账本有 sourceId 但远程没有该源 → unknown
      const unknown = await scheduler.getBookIngestStatus('book-1')
      assert.equal(unknown.status, 'unknown')
      assert.ok(unknown.error?.includes('远程未找到'))

      // 远程核对成功 → 返回账本状态
      nmem.sources.set('src-real', { id: 'src-real', name: 'x [bookId=book-1]', status: 'ready' })
      writeFileSync(
        join(root, 'ingest-status.json'),
        JSON.stringify({
          'book-1': {
            sourceId: 'src-real',
            contentHash: 'abc123',
            status: 'searchable',
            updatedAt: '2026-08-08T00:00:00.000Z'
          }
        }),
        'utf-8'
      )
      const ok = await scheduler.getBookIngestStatus('book-1')
      assert.equal(ok.status, 'searchable')

      // nmem 离线 → 信任账本（不报错、不 unknown）
      nmem.offline = true
      const offline = await scheduler.getBookIngestStatus('book-1')
      assert.equal(offline.status, 'searchable')
      console.log('  ok getBookIngestStatus verifies remote (unknown on missing, ledger trusted on offline)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ── 看板 SWR 缓存：reconcile 落盘 + loadReconcileCache 读取 ──
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-swrcache-'))
    try {
      const nmem = new FakeNmem()
      nmem.sources.set('src-1', { id: 'src-1', name: '测试书 [bookId=book-1]', status: 'ready', version: 1 })
      const ingest = new IngestService(nmem as unknown as NmemBridge)
      const book = makeBook()
      const scheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [book],
        () => undefined,
        () => [{ id: book.id, title: book.title, fingerprint: 'fp-1', sentenceCount: 3 }]
      )

      // 缓存文件不存在 → null
      const before = await scheduler.loadReconcileCache()
      assert.equal(before, null)

      // reconcile 落盘缓存
      const result = await scheduler.reconcile()
      assert.equal(result.online, true)
      assert.equal(result.rows[0].remoteStatus, 'ready')
      const cachePath = join(root, 'kb-dashboard-cache.json')
      assert.ok(existsSync(cachePath), 'reconcile 应写出 kb-dashboard-cache.json')

      // 读回应与结果一致
      const cached = await scheduler.loadReconcileCache()
      assert.ok(cached, '缓存命中应返回非 null')
      assert.equal(cached!.online, true)
      assert.equal(cached!.rows.length, 1)
      assert.equal(cached!.rows[0].bookId, 'book-1')
      assert.equal(cached!.rows[0].remoteStatus, 'ready')
      console.log('  ok reconcile persists cache + loadReconcileCache round-trip')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ── loadReconcileCache 防御：损坏 JSON / 结构不符 → null ──
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-swrcache-bad-'))
    try {
      const nmem = new FakeNmem()
      const ingest = new IngestService(nmem as unknown as NmemBridge)
      const scheduler = new IngestScheduler(
        () => root,
        nmem as unknown as NmemBridge,
        ingest,
        () => [],
        () => undefined
      )

      // 损坏 JSON
      writeFileSync(join(root, 'kb-dashboard-cache.json'), '{not valid json', 'utf-8')
      assert.equal(await scheduler.loadReconcileCache(), null)

      // 结构不符（无 rows 数组）
      writeFileSync(join(root, 'kb-dashboard-cache.json'), JSON.stringify({ online: true }), 'utf-8')
      assert.equal(await scheduler.loadReconcileCache(), null)

      console.log('  ok loadReconcileCache returns null on corrupt/invalid cache')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 账本自愈修正规则：仅「远程 ready + 账本卡 indexing/submitting」升级；其余不动
  {
    const rows = buildReconcileModel(
      makeInput({
        sources: [
          makeSource({ id: 'src-A', name: '甲书 [bookId=book-1]', status: 'ready' }),
          makeSource({ id: 'src-B', name: '乙书 [bookId=book-2]', status: 'ready' }),
          makeSource({ id: 'src-C', name: '丙书 [bookId=book-3]', status: 'processing' })
        ],
        status: {
          'book-1': makeLocalState({ sourceId: 'src-A', status: 'indexing' }),
          'book-2': makeLocalState({ sourceId: 'src-B', status: 'searchable' }),
          'book-3': makeLocalState({ sourceId: 'src-C', status: 'indexing' })
        },
        bookIndex: [
          { id: 'book-1', fingerprint: 'fp-1', sentenceCount: 10, title: '甲书' },
          { id: 'book-2', fingerprint: 'fp-2', sentenceCount: 10, title: '乙书' },
          { id: 'book-3', fingerprint: 'fp-3', sentenceCount: 10, title: '丙书' }
        ]
      })
    ).rows

    const corrections = computeLedgerCorrections(rows, '2026-08-28T00:00:00.000Z')
    assert.deepEqual(
      Object.keys(corrections),
      ['book-1'],
      'only ledger-stuck indexing rows with remote ready are corrected'
    )
    assert.equal(corrections['book-1'].status, 'searchable')
    assert.equal(corrections['book-1'].sourceId, 'src-A')
    assert.equal(corrections['book-1'].error, undefined)
    assert.equal(corrections['book-1'].updatedAt, '2026-08-28T00:00:00.000Z')
    assert.equal(corrections['book-1'].contentHash, 'abc123', 'contentHash carried over')
    console.log('  ok computeLedgerCorrections heals stuck indexing only when remote is ready')
  }

  console.log('KB Reconcile result: 19 passed')
}

void main()
