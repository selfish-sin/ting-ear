import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeVec, saveVectors, type VectorBookData } from '../electron/services/ai/vector-store'
import { rrfFuse, retrieveGlobal, type GlobalMemory } from '../electron/services/ai/global-retrieval'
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

  console.log('Global retrieval result: 6 passed')
}

void run()