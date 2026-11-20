/**
 * 记忆注入测试：本章优先 / 同话题合并 / 失效注记 / 全局条件注入 / 预算。
 * Run: npx tsx tests/memoryInjection.test.ts
 */
import type { MemoryClaim, MemoryFile, TranscriptSession } from '../src/global'
import { buildMemoryInjectionSection } from '../electron/services/ai/memory-injection'

let passed = 0
let failed = 0

function assert(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

function claim(id: string, overrides: Partial<MemoryClaim> = {}): MemoryClaim {
  return {
    id,
    bookId: 'book-1',
    chapterKey: 'ch-1',
    kind: 'understanding',
    text: `关于先验演绎的判断 ${id}`,
    status: 'active',
    origin: 'model_inferred',
    confidence: 0.4,
    evidence: [
      {
        bookId: 'book-1',
        sessionId: 's-old',
        segmentIds: ['seg-old'],
        chapterKey: 'ch-1'
      }
    ],
    premises: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    userEdited: false,
    ...overrides
  }
}

function memory(scope: 'book' | 'global', claims: MemoryClaim[]): MemoryFile {
  return {
    schemaVersion: 1,
    revision: 1,
    scope,
    bookId: scope === 'book' ? 'book-1' : null,
    updatedAt: '2026-11-20T00:00:00.000Z',
    claims
  }
}

const session = {
  id: 's-new',
  bookId: 'book-1',
  startTime: Date.now(),
  startChapterKey: 'ch-1',
  navLog: [{ chapterKey: 'ch-1', chapterIndex: 0, title: '先验演绎', startIndex: 0, ts: 0 }],
  segments: [
    {
      id: 'seg-new',
      timeRange: [0, 3000],
      chapterRef: 'ch-1',
      rawText: '我觉得这里还是在循环论证',
      status: 'corrected',
      intent: 'comment'
    }
  ],
  engineId: 'test',
  revision: 1,
  schema: 1
} as unknown as TranscriptSession

console.log('\nMemory injection')

assert('empty memory injects nothing', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', []),
    globalMemory: memory('global', [])
  })
  return result.injected === false && result.section === ''
})

assert('current chapter claim is injected ahead of text matches, with unrelated chapters omitted', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [
      claim('c-other-chapter', { chapterKey: 'ch-9', text: '别的章里还是在循环论证' }),
      claim('c-this-chapter', { chapterKey: 'ch-1', text: '这一章的判断' }),
      claim('c-unrelated', { chapterKey: 'ch-9', text: '星座与海洋' })
    ]),
    globalMemory: memory('global', [])
  })
  const firstIndex = result.section.indexOf('c-this-chapter')
  const secondIndex = result.section.indexOf('c-other-chapter')
  return result.injected && firstIndex >= 0 && firstIndex < secondIndex && !result.section.includes('c-unrelated')
})

assert('same-topic claims merge into one item with extra record line', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [
      claim('c-a', { text: '康德在这里是循环论证' }),
      claim('c-b', { text: '康德在这里是循环论证，前提和结论互推' })
    ]),
    globalMemory: memory('global', [])
  })
  return (
    result.injected &&
    result.bookItems === 1 &&
    result.section.includes('另一次记录')
  )
})

assert('needs_review and stale evidence are annotated per item', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [
      claim('c-review', { status: 'needs_review' }),
      claim('c-stale', {
        text: '另一条完全不同的立场判断',
        kind: 'stance',
        evidence: [
          {
            bookId: 'book-1',
            sessionId: 's-old',
            segmentIds: ['seg-old'],
            possiblyStale: true
          }
        ]
      })
    ]),
    globalMemory: memory('global', [])
  })
  return (
    result.injected &&
    result.section.includes('needs_review') &&
    result.section.includes('证据可能已过期')
  )
})

assert('global memories are added only when no strong book match exists', () => {
  const withStrong = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [claim('c-strong', { chapterKey: 'ch-1' })]),
    globalMemory: memory('global', [claim('g-1', { bookId: null, text: '这里还是在循环论证' })])
  })
  const withoutStrong = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', []),
    globalMemory: memory('global', [claim('g-1', { bookId: null, text: '这里还是在循环论证' })])
  })
  return (
    withStrong.globalItems === 0 &&
    withoutStrong.globalItems === 1 &&
    withoutStrong.section.includes('跨书')
  )
})

assert('book items are capped at 12', () => {
  const texts = [
    '循环论证的问题',
    '先验统觉是前提',
    '图型法连接范畴与直观',
    '二律背反的第三组',
    '物自体不可知',
    '现象界由时空构成',
    '范畴表分为四类',
    '统觉的先验统一',
    '想象力参与综合',
    '知性是规则的能力',
    '感性接受性',
    '空间是外感形式',
    '时间是内感形式',
    '因果性来自知性',
    '实体常住性',
    '必然性与偶然性',
    '自由意志的悬设',
    '道德律令的普遍性',
    '至善是德福一致',
    '判断力连接理论与实践'
  ]
  const claims = texts.map((text, index) =>
    claim(`c-${index}`, {
      chapterKey: 'ch-1',
      kind: index % 2 === 0 ? 'understanding' : 'question',
      text
    })
  )
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', claims),
    globalMemory: memory('global', [])
  })
  return result.bookItems <= 12 && result.truncated === true
})

assert('terminated claims are never injected', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [
      claim('c-sup', { status: 'superseded' }),
      claim('c-ret', { status: 'retracted' }),
      claim('c-res', { status: 'resolved' })
    ]),
    globalMemory: memory('global', [])
  })
  return result.injected === false
})

assert('an active successor carries its historical correction without promoting the retired claim', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', [
      claim('c-old', { status: 'superseded', text: '过往认为存在循环论证' }),
      claim('c-new', { predecessor: 'c-old', text: '现在认为统觉作为前提' })
    ]),
    globalMemory: memory('global', [])
  })
  return result.bookItems === 1 && result.section.includes('过往认为存在循环论证')
})

assert('short or unrelated cross-book memories are not sent to the summary model', () => {
  const result = buildMemoryInjectionSection({
    bookId: 'book-1',
    session,
    bookMemory: memory('book', []),
    globalMemory: memory('global', [
      claim('g-short', { bookId: null, text: '循环' }),
      claim('g-unrelated', { bookId: null, text: '读者在另一部书里关注海洋和民俗' })
    ])
  })
  return result.section === ''
})

console.log(`\nMemory injection: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
