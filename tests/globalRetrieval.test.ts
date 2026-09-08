import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeVec, saveVectors, type VectorBookData } from '../electron/services/ai/vector-store'
import {
  classifyNmemSource,
  focusBooksByRelevance,
  rrfFuse,
  retrieveGlobal,
  type GlobalMemory
} from '../electron/services/ai/global-retrieval'
import type { NmemMemory } from '../electron/services/ai/nmem-bridge'

function memory(overrides: Partial<NmemMemory>): NmemMemory {
  return { id: 'n1', content: '经济危机的内容', source: '《宏观经济学》 [bookId=libA]', score: 3.2, ...overrides }
}

function book(data: Partial<VectorBookData> & { bookId: string; chunks: VectorBookData['chunks'] }): VectorBookData {
  return {
    model: 'embed-test',
    dimension: 3,
    createdAt: '2026-08-01T00:00:00.000Z',
    ...data
  }
}

async function run(): Promise<void> {
  console.log('\nGlobal retrieval (nmem‖全部本地向量库 RRF)')

  // 纯 RRF：跨列表同内容共识叠加；并列稳定保持插入序；limit 截断
  {
    const l1 = [
      { id: 'a1', content: '甲', source: 's1', score: 1 },
      { id: 'a2', content: '乙', source: 's1', score: 0.9 }
    ] as GlobalMemory[]
    const l2 = [
      { id: 'b1', content: '甲', source: 's2', score: 1 },
      { id: 'b2', content: '丙', source: 's2', score: 0.8 }
    ] as GlobalMemory[]
    const fused = rrfFuse([l1, l2], 10)
    assert.deepEqual(
      fused.map((m) => m.content),
      ['甲', '乙', '丙'],
      'shared content ranks first with additive consensus; ties keep insertion order'
    )
    // 甲 = 1/61 + 1/61（两个列表都排第 0）；乙 = 丙 = 1/62
    assert.ok(Math.abs(fused[0].score - 2 / 61) < 1e-9, 'shared content score summed across lists')
    assert.ok(Math.abs(fused[1].score - 1 / 62) < 1e-9, 'single-list rank-1 score')
    assert.ok(fused[1].score === fused[2].score, 'cross-list ties score equal')
    const limited = rrfFuse([l1, l2], 2)
    assert.deepEqual(
      limited.map((m) => m.content),
      ['甲', '乙'],
      'limit slices after fusion'
    )
    console.log('  ok RRF ordering / consensus boost / limit')
  }

  // 端到端：nmem 全局 + 两个本地向量库融合，标签保真（nmem 原样、本地 [bookId=][ch=] 章名）
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-'))
    try {
      const getDir = () => root
      // 查询向量 [1,0,0]；两块都过 0.5×top 相对阈值 → 每库 2 条
      await saveVectors(
        getDir,
        book({
          bookId: 'book-x',
          chunks: [
            { chapter: 0, index: 0, chapterTitle: '第一章', text: '经济危机的内容', vec: encodeVec([1, 0, 0]) },
            { chapter: 0, index: 1, chapterTitle: '第一章', text: '经济政策分析', vec: encodeVec([0.9, 0.1, 0]) },
            { chapter: 1, index: 2, chapterTitle: '第二章', text: '无关噪声块', vec: encodeVec([0, 1, 0]) }
          ]
        })
      )
      await saveVectors(
        getDir,
        book({
          bookId: 'book-y',
          chunks: [
            { chapter: 3, index: 0, chapterTitle: '第四章', text: '经济危机的内容', vec: encodeVec([1, 0, 0]) },
            { chapter: 3, index: 1, chapterTitle: '第四章', text: '通货膨胀历史', vec: encodeVec([0.8, 0.3, 0]) }
          ]
        })
      )

      const nmemSearch = async () => [
        memory({ id: 'n1', content: '经济危机的内容' }),
        memory({ id: 'n2', content: '凯恩斯理论' })
      ]
      const errors: string[] = []
      const results = await retrieveGlobal('经济危机', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch,
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test',
        onRetrievalError: (m) => errors.push(m)
      })
      // 经济危机三榜共识 → 3/61 必居首；其余三条各 1/62 并列，谁先谁后取决于各榜遍历序（不锁定）
      assert.equal(results.length, 4)
      assert.equal(results[0].content, '经济危机的内容')
      assert.ok(Math.abs(results[0].score - 3 / 61) < 1e-9, 'three-rank consensus score')
      assert.deepEqual(
        results.slice(1).map((r) => r.content).sort(),
        ['凯恩斯理论', '经济政策分析', '通货膨胀历史']
      )
      const localLabels = results.filter((r) => r.source.startsWith('[bookId=')).map((r) => r.source)
      assert.equal(localLabels.length, 2, 'two local hits survive')
      assert.ok(localLabels.every((s) => /^\[bookId=book-[xy]\]\[ch=\d+\] 第.+章$/.test(s)), 'local label format')
      const nmemLabel = results.find((r) => r.content === '凯恩斯理论')!.source
      assert.equal(nmemLabel, '《宏观经济学》 [bookId=libA]', 'nmem label passes through untouched')
      assert.equal(errors.length, 0, 'happy path records no errors')
      console.log('  ok nmem‖local fused, labels intact, consensus ranks first')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // nmem 失败 → onRetrievalError 记录 + 本地照常
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-degrade-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-x',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '经济危机的内容', vec: encodeVec([1, 0, 0]) }]
        })
      )
      const errors: string[] = []
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => {
          throw new Error('nmem offline')
        },
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test',
        onRetrievalError: (m) => errors.push(m)
      })
      assert.equal(errors.length, 1)
      assert.equal(errors[0], 'nmem offline')
      assert.equal(results.length, 1, 'local vectors still on the board when nmem fails')
      assert.match(results[0].source, /^\[bookId=book-x\]\[ch=0\] 第一章$/)
      console.log('  ok nmem failure degrades via onRetrievalError, local survives')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 嵌入失败 → 本地缺席，nmem 保留
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-embed-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-x',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '经济危机的内容', vec: encodeVec([1, 0, 0]) }]
        })
      )
      const errors: string[] = []
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [memory({ id: 'n1', content: '凯恩斯理论' })],
        embedReady: true,
        embedText: async () => {
          throw new Error('no embedding model configured')
        },
        getDataDir: getDir,
        expectedModel: 'embed-test',
        onRetrievalError: (m) => errors.push(m)
      })
      assert.equal(errors.length, 1)
      assert.match(errors[0], /^嵌入失败：/)
      assert.deepEqual(results.map((r) => r.content), ['凯恩斯理论'], 'nmem remains when embedding fails')
      console.log('  ok embedding failure drops local only, error visible')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 模型不兼容：VectorCompatError → 该库跳过并记录，其余源不受影响
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-compat-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-z',
          model: 'embed-legacy',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '老模型内容', vec: encodeVec([1, 0, 0]) }]
        })
      )
      const errors: string[] = []
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [memory({ id: 'n1', content: '凯恩斯理论' })],
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test',
        onRetrievalError: (m) => errors.push(m)
      })
      assert.equal(errors.length, 1)
      assert.match(errors[0], /本地向量库跳过（不兼容）/)
      assert.equal(results.length, 1, 'incompatible library skipped, nmem intact')
      assert.equal(results[0].content, '凯恩斯理论')
      console.log('  ok VectorCompatError recorded per-library, does not block the rest')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 双源都不可用 → 空结果不抛错（上层按「未命中」兜底）
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-empty-'))
    try {
      const getDir = () => root
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: false,
        nmemSearch: async () => [],
        embedReady: false,
        embedText: async () => [],
        getDataDir: getDir
      })
      assert.equal(results.length, 0)
      console.log('  ok neither source available returns [] without throwing')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 指定书过滤：nmem 按标签后过滤 + 本地只遍历指定库
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-filter-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-x',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '经济危机的内容', vec: encodeVec([1, 0, 0]) }]
        })
      )
      await saveVectors(
        getDir,
        book({
          bookId: 'book-y',
          chunks: [{ chapter: 3, index: 0, chapterTitle: '第四章', text: '通货膨胀历史', vec: encodeVec([1, 0, 0]) }]
        })
      )
      const results = await retrieveGlobal('经济危机', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [
          memory({ id: 'n1', content: '经济危机的内容' }), // libA ∈ 指定集合，保留
          memory({ id: 'n2', content: '凯恩斯理论' }) // libA ∈ 指定集合，保留
        ],
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test',
        bookFilter: new Set(['book-x', 'libA'])
      })
      // book-y 本地库不遍历（内容不得出现）；nmem 的 libA 保留；
      // book-x 与 libA 同文本 → RRF 共识合并只留先到的来源标签（预期行为，引用归并）
      const bookIds = results.map((r) => {
        const m = /\[bookId=([^\]]+)\]/.exec(r.source)
        return m ? m[1] : '?'
      })
      assert.ok(!bookIds.includes('book-y'), 'unlisted local library must not be traversed')
      assert.ok(!results.some((r) => r.content === '通货膨胀历史'), 'book-y content absent')
      assert.ok(results.some((r) => r.content === '凯恩斯理论'), 'nmem hit inside filter survives')
      assert.ok(results.length >= 1, 'filter set keeps at least the consensus evidence')
      console.log('  ok bookFilter prunes nmem hits and local libraries outside the set')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 自动选书按书聚焦：融合后按首次出现序只保留前 K 本；无 bookId 条目始终保留
  {
    const items = [
      { id: '1', content: '甲', source: '《甲书》 [bookId=bA]', score: 5 },
      { id: '2', content: '乙', source: '[bookId=bB][ch=0] 章', score: 4 },
      { id: '3', content: '丙', source: '[bookId=bC][ch=1] 章', score: 3 },
      { id: '4', content: '丁', source: '[bookId=bB][ch=2] 章', score: 2 },
      { id: '5', content: '戊', source: '无书源', score: 1 }
    ] as GlobalMemory[]
    const focused = focusBooksByRelevance(items, 2)
    assert.deepEqual(
      focused.map((i) => i.id),
      ['1', '2', '4', '5'],
      'keep first-K distinct books in fused order; tag-less items always kept'
    )
    assert.equal(focusBooksByRelevance(items, 0).length, 5, 'invalid maxBooks is a no-op')
    console.log('  ok focusBooksByRelevance caps distinct books, keeps untagged evidence')
  }

  // 端到端 maxBooks：三本书参与时只留最相关两本
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-focus-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-x',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '经济政策分析', vec: encodeVec([1, 0, 0]) }]
        })
      )
      await saveVectors(
        getDir,
        book({
          bookId: 'book-y',
          chunks: [{ chapter: 3, index: 0, chapterTitle: '第四章', text: '通货膨胀历史', vec: encodeVec([1, 0, 0]) }]
        })
      )
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [
          memory({ id: 'n1', content: '经济危机的内容' }),
          memory({ id: 'n2', content: '凯恩斯理论' })
        ],
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test',
        maxBooks: 2
      })
      const books = new Set(
        results.map((r) => /\[bookId=([^\]]+)\]/.exec(r.source)?.[1]).filter(Boolean)
      )
      assert.ok(books.size <= 2, `at most 2 distinct books, got ${[...books].join(',')}`)
      console.log('  ok end-to-end maxBooks caps distinct books in fused evidence')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 「仅书」白名单：classifyNmemSource 纯函数（标签直出 / srcId 经索引 / 非书排除）
  {
    const index = new Map([
      ['src_bookA', '《宏观经济学》 [bookId=libA].md'],
      ['src_bookB', '《微观经济学》 [bookId=libB]']
    ])
    assert.deepEqual(classifyNmemSource('《宏观经济学》 [bookId=libA]', index), { bookId: 'libA' }, 'label direct')
    assert.deepEqual(classifyNmemSource('library:src_bookA', index), { bookId: 'libA' }, 'srcId resolved via index')
    assert.equal(classifyNmemSource('library:src_notBook', index), null, 'srcId not in index → non-book')
    assert.equal(classifyNmemSource('AI 读书笔记.md', index), null, 'plain non-book name → non-book')
    assert.equal(classifyNmemSource('library:src_bookA', undefined), null, 'no index → cannot classify srcId')
    console.log('  ok classifyNmemSource labels, index resolution, non-book rejection')
  }

  // 白名单过滤 + 排除计数（onExcluded）：非书源剔除，书源（标签直出 + srcId 经索引）保留
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-whitelist-'))
    try {
      const getDir = () => root
      const excluded: Array<{ count: number; sampleSource?: string }> = []
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [
          memory({ id: 'n1', content: '经济危机的内容' }),
          { id: 'n2', content: '凯恩斯理论', source: 'library:src_bookA', score: 2 },
          { id: 'n3', content: 'AI 读书笔记摘录', source: 'AI 读书笔记.md', score: 1 },
          { id: 'n4', content: '知识卡片', source: 'library:src_notBook', score: 1.5 }
        ],
        embedReady: false,
        embedText: async () => [],
        getDataDir: getDir,
        bookSourceIndex: new Map([['src_bookA', '《宏观经济学》 [bookId=libA]']]),
        onExcluded: (info) => excluded.push(info)
      })
      assert.deepEqual(results.map((r) => r.content).sort(), ['凯恩斯理论', '经济危机的内容'], 'only book sources survive')
      assert.equal(excluded.length, 1, 'onExcluded fired once')
      assert.equal(excluded[0].count, 2, 'two non-book chunks counted')
      assert.ok(excluded[0].sampleSource, 'sample source recorded for visibility')
      const srcHit = results.find((r) => r.content === '凯恩斯理论')!
      assert.equal(srcHit.source, '《宏观经济学》 [bookId=libA]', 'src_id hit rewritten to original_name so downstream parses it')
      console.log('  ok whitelist keeps book sources, counts excluded non-book with sample')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // srcId 经索引解析出 bookId：指定书过滤对「未解析 src_id」也一样可靠
  {
    const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
      nmemEnabled: true,
      nmemSearch: async () => [
        { id: 'n1', content: '书A内容', source: 'library:src_bookA', score: 2 },
        { id: 'n2', content: '书B内容', source: 'library:src_bookB', score: 2 }
      ],
      embedReady: false,
      embedText: async () => [],
      getDataDir: () => '',
      bookSourceIndex: new Map([
        ['src_bookA', '《宏观经济学》 [bookId=libA]'],
        ['src_bookB', '《微观经济学》 [bookId=libB]']
      ]),
      bookFilter: new Set(['libA'])
    })
    assert.deepEqual(results.map((r) => r.content), ['书A内容'], 'src_id resolved to bookId then filtered correctly')
    console.log('  ok bookFilter applies to src_id hits via bookSourceIndex')
  }

  // 本地绝对地板（minAbsoluteScore 0.45）：弱相关库整库踢出融合池，nmem 照常
  {
    const root = mkdtempSync(join(tmpdir(), 'ting-ear-global-floor-'))
    try {
      const getDir = () => root
      await saveVectors(
        getDir,
        book({
          bookId: 'book-weak',
          chunks: [{ chapter: 0, index: 0, chapterTitle: '第一章', text: '微弱相关噪声', vec: encodeVec([0.3, 0.9, 0.1]) }]
        })
      )
      const results = await retrieveGlobal('经济', 6, new AbortController().signal, {
        nmemEnabled: true,
        nmemSearch: async () => [memory({ id: 'n1', content: '凯恩斯理论' })],
        embedReady: true,
        embedText: async () => [1, 0, 0],
        getDataDir: getDir,
        expectedModel: 'embed-test'
      })
      assert.deepEqual(results.map((r) => r.content), ['凯恩斯理论'], 'weak local library dropped by absolute floor')
      console.log('  ok minAbsoluteScore removes weakly-related local libraries')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // 结果截回 limit：融合/聚焦候选池大于 limit 时仍按 limit 返回（多候选公平竞争，条数受控）
  {
    const results = await retrieveGlobal('经济', 3, new AbortController().signal, {
      nmemEnabled: true,
      nmemSearch: async () =>
        [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
          memory({ id: `n${n}`, content: `高分候选内容 ${n}`, score: 10 - n })
        ),
      embedReady: false,
      embedText: async () => [],
      getDataDir: () => ''
    })
    assert.equal(results.length, 3, 'fused candidates sliced back to limit')
    console.log('  ok oversized candidate pool sliced back to limit')
  }

  console.log('Global retrieval result: 14 passed')
}

void run()