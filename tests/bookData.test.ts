import assert from 'node:assert/strict'
import {
  BOOK_TITLE_MAX_LENGTH,
  MIN_READABLE_SENTENCE_LENGTH,
  clampSentenceIndex,
  collectAiChapterTitleTargets,
  mapChaptersToNewSentences,
  normalizeBookData,
  normalizeBookTitle,
  normalizeChapters,
  normalizeSentenceRange,
  splitReadableSentences,
  validatePlayPref,
  versionSentenceCount
} from '../src/utils/bookData'

let passed = 0

function test(name: string, run: () => void): void {
  run()
  passed++
  console.log(`  ok ${name}`)
}

console.log('\nBook data normalization')

test('filters unreadable fragments and joins short natural sentences', () => {
  assert.deepEqual(splitReadableSentences('第一句。\n；\n\x82第二句？\n——'), ['第一句。第二句？'])
})

test('fills forward to 20 readable characters and stops at the threshold', () => {
  const first = '甲'.repeat(8) + '。'
  const second = '乙'.repeat(12) + '！'
  const exact = '丙'.repeat(MIN_READABLE_SENTENCE_LENGTH) + '？'
  const over = '丁'.repeat(MIN_READABLE_SENTENCE_LENGTH + 1) + '。'
  const trailing = '尾声。'

  assert.deepEqual(splitReadableSentences(first + second + exact + over + trailing), [
    first + second,
    exact,
    over,
    trailing
  ])
})

test('handles mixed punctuation, decimals, ellipses, quotes, and English spacing', () => {
  const decimalSentence = '版本 v1.2.3 已经正式发布，请不要错误拆分这个版本号。'
  const mixedSentence = 'Dr. Smith arrived!他说：“真的吗？”然后离开。'
  assert.deepEqual(splitReadableSentences(decimalSentence + mixedSentence), [
    decimalSentence,
    mixedSentence
  ])

  assert.deepEqual(
    splitReadableSentences(`${'甲'.repeat(8)}……${'乙'.repeat(12)}；${'丙'.repeat(20)}。`),
    [`${'甲'.repeat(8)}……${'乙'.repeat(12)}；`, `${'丙'.repeat(20)}。`]
  )
  assert.deepEqual(splitReadableSentences('Hello world.\nThis is next.'), [
    'Hello world. This is next.'
  ])

  assert.deepEqual(
    splitReadableSentences(
      'After a sufficiently long introduction Dr. Smith arrived. Next sentence has enough letters.'
    ),
    [
      'After a sufficiently long introduction Dr. Smith arrived.',
      'Next sentence has enough letters.'
    ]
  )
})

test('repairs malformed chapters into a contiguous in-bounds partition', () => {
  assert.deepEqual(
    normalizeChapters(
      [
        { title: '后半', startIndex: 3, sentenceCount: 99 },
        { title: '越界', startIndex: 20, sentenceCount: 2 },
        { title: '重复', startIndex: 3, sentenceCount: 1 }
      ],
      5
    ),
    [
      { title: '正文', startIndex: 0, sentenceCount: 3 },
      { title: '后半', startIndex: 3, sentenceCount: 2 }
    ]
  )
})

test('normalizes legacy book content and clamps persisted progress', () => {
  const book = normalizeBookData({
    id: 'book-1',
    title: '  测试文章  ',
    author: '',
    filePath: 'book.txt',
    format: 'TXT',
    sentences: ['正文。', '；', '\x82', '结尾。'],
    chapters: [{ title: '坏章节', startIndex: -3, sentenceCount: 99 }],
    currentSentenceIndex: 999,
    currentChapterIndex: 999,
    progressPercent: 120,
    isCompleted: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    lastReadAt: '2026-01-01T00:00:00.000Z',
    editHistory: [
      {
        id: 'edit-1',
        type: 'manual',
        label: '手动',
        timestamp: '2026-01-01T00:00:00.000Z',
        sentenceCount: 2,
        sentences: ['有效。', '——']
      }
    ]
  })

  assert.ok(book)
  assert.equal(book.title, '测试文章')
  assert.deepEqual(book.sentences, ['正文。', '结尾。'])
  assert.deepEqual(book.chapters, [{ title: '全文', startIndex: 0, sentenceCount: 2 }])
  assert.equal(book.currentSentenceIndex, 1)
  assert.equal(book.currentChapterIndex, 0)
  assert.equal(book.progressPercent, 100)
  assert.equal(book.editHistory?.[0].sentenceCount, 1)
})

test('clamps ranges and indices to the selected reading window', () => {
  const range = normalizeSentenceRange({ start: -5, end: 99 }, 8)
  assert.equal(range, null)
  assert.equal(clampSentenceIndex(99, 8, { start: 2, end: 5 }), 4)
  assert.equal(clampSentenceIndex(-1, 8, { start: 2, end: 5 }), 2)
})

test('validates user titles without silently truncating rename input', () => {
  assert.equal(normalizeBookTitle('  新标题  '), '新标题')
  assert.equal(normalizeBookTitle('   '), null)
  assert.equal(normalizeBookTitle('长'.repeat(BOOK_TITLE_MAX_LENGTH + 1)), null)
})

test('trusted path keeps structure without rehashing and skips pseudo rebuild', () => {
  const sentences = Array.from({ length: 200 }, (_, i) => `句子${i}。内容足够长通过校验。`)
  const chapters = [
    { title: '第一章', startIndex: 0, sentenceCount: 100 },
    { title: '第二章', startIndex: 100, sentenceCount: 100 }
  ]
  const structure = chapters.map((c) => ({
    title: c.title,
    level: 1,
    blocks: [
      {
        blockId: `b-${c.startIndex}`,
        type: 'paragraph' as const,
        text: sentences[c.startIndex],
        ttsSkip: false,
        sentenceRange: [c.startIndex, c.startIndex + c.sentenceCount] as [number, number]
      }
    ],
    sentenceRange: [c.startIndex, c.startIndex + c.sentenceCount] as [number, number]
  }))
  // 故意错误的 hash：trusted 仍应接受形状合法的 structure
  const book = normalizeBookData(
    {
      id: 'trusted-1',
      title: '大书',
      author: '作者',
      filePath: 'a.txt',
      format: 'txt',
      sentences,
      chapters,
      currentSentenceIndex: 0,
      currentChapterIndex: 0,
      progressPercent: 0,
      isCompleted: false,
      addedAt: '2026-01-01T00:00:00.000Z',
      lastReadAt: '2026-01-01T00:00:00.000Z',
      structure,
      structureMeta: {
        schemaVersion: 1 as const,
        contentHash: 'deadbeefdeadbeef',
        sourceFormat: 'txt'
      }
    },
    { trusted: true, contentHash: 'deadbeefdeadbeef' }
  )
  assert.ok(book)
  assert.equal(book.sentences.length, 200)
  assert.equal(book.structure?.length, 2)
  assert.equal(book.structureMeta?.contentHash, 'deadbeefdeadbeef')
  // 二次 normalize 应命中缓存（同一对象）
  const again = normalizeBookData(book, { trusted: true })
  assert.equal(again, book)
})

test('maps chapters to re-split text by first-sentence prefix with proportional fallback', () => {
  const oldSentences = [
    '第一章的第一句话内容足够长便于匹配定位。',
    '第一章第二句话。',
    '第一章第三句话。',
    '第二章的首句也会足够长用于下一章匹配。',
    '第二章第二句。'
  ]
  const oldChapters = [
    { title: '第一章', startIndex: 0, sentenceCount: 3 },
    { title: '第二章', startIndex: 3, sentenceCount: 2 }
  ]
  // 新文本：首句被修改（保留 20 字前缀），第二句删除
  const newSentences = [
    '第一章的第一句话内容足够长便于匹配定位（校对修订）。',
    '第一章第三句话。',
    '第二章的首句也会足够长用于下一章匹配（修正错字）。',
    '第二章第二句。'
  ]
  const mapped = mapChaptersToNewSentences(oldChapters, oldSentences, newSentences)
  assert.deepEqual(mapped, [
    { title: '第一章', startIndex: 0, sentenceCount: 2 },
    { title: '第二章', startIndex: 2, sentenceCount: 2 }
  ])
})

test('mapChaptersToNewSentences falls back to proportional when no prefix matches', () => {
  const oldSentences = Array.from({ length: 100 }, (_, i) => `旧句${i}。内容足够长方便测试。`)
  const oldChapters = [
    { title: '甲', startIndex: 0, sentenceCount: 50 },
    { title: '乙', startIndex: 50, sentenceCount: 50 }
  ]
  const newSentences = Array.from({ length: 200 }, (_, i) => `新句${i}。内容完全改写无法匹配。`)
  const mapped = mapChaptersToNewSentences(oldChapters, oldSentences, newSentences)
  assert.equal(mapped.length, 2)
  assert.equal(mapped[0].title, '甲')
  assert.equal(mapped[0].startIndex, 0)
  assert.equal(mapped[1].startIndex, 100)
})

test('keeps external proofread records in editHistory after normalize', () => {
  const book = normalizeBookData({
    id: 'book-ext',
    title: '外部校对',
    author: '',
    filePath: 'book.txt',
    format: 'TXT',
    sentences: ['正文。', '结尾。'],
    chapters: [{ title: '全文', startIndex: 0, sentenceCount: 2 }],
    currentSentenceIndex: 0,
    currentChapterIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    lastReadAt: '2026-01-01T00:00:00.000Z',
    editHistory: [
      {
        id: 'edit-ext-1',
        type: 'external',
        label: '导入校对稿前 · 2026-08-24 10:00:00',
        timestamp: '2026-01-01T00:00:00.000Z',
        sentenceCount: 2,
        sentences: ['旧句一。', '旧句二。']
      }
    ]
  })
  assert.ok(book)
  assert.equal(book.editHistory?.[0].type, 'external')
  assert.equal(book.editHistory?.[0].label, '导入校对稿前 · 2026-08-24 10:00:00')
})

// ── 版本/原文回看与「当前正文」语义（导入校对稿后重开书必看）──
// 副本：原始版本 = 首次导入原文锚点；当前正文 = book.sentences；
// 导入校对稿后两者不同（7671 → 6009），未选择任何版本时必须显示当前正文，
// 否则重开书回到旧文本并把它整库保存覆盖回去（「导入没替换」假象）。
const proofreadBook = {
  sentences: Array.from({ length: 3 }, (_, i) => `新句${i}`),
  originalSentences: Array.from({ length: 5 }, (_, i) => `旧句${i}`),
  editHistory: [
    {
      id: 'edit-ext',
      type: 'external' as const,
      label: '导入校对稿前',
      timestamp: '2026-01-01T00:00:00.000Z',
      sentenceCount: 5,
      sentences: Array.from({ length: 5 }, (_, i) => `旧句${i}`)
    }
  ]
}

test('versionSentenceCount: null/undefined/__current__ = 当前正文，__original__ = 原文锚点', () => {
  assert.equal(versionSentenceCount(undefined, proofreadBook), 3)
  assert.equal(versionSentenceCount(null, proofreadBook), 3)
  assert.equal(versionSentenceCount('__current__', proofreadBook), 3)
  assert.equal(versionSentenceCount('__original__', proofreadBook), 5)
  assert.equal(versionSentenceCount('edit-ext', proofreadBook), 5)
  assert.equal(versionSentenceCount('missing', proofreadBook), 0)
})

test('versionSentenceCount 空选对 RangeSelector 的 {length} 假对象也返回当前句数', () => {
  // RangeSelector 的 prefBook 只用 length 做校验，绝不 new Array(sentenceCount)（大书会卡死）
  const fakeBook = {
    sentences: { length: 3 } as string[],
    originalSentences: { length: 5 } as string[],
    editHistory: proofreadBook.editHistory
  }
  assert.equal(versionSentenceCount(null, fakeBook), 3)
  assert.equal(versionSentenceCount('__current__', fakeBook), 3)
  assert.equal(versionSentenceCount('__original__', fakeBook), 5)
  const pref = { recordId: null, ver: 3, range: { start: 0, end: 2 } }
  assert.ok(validatePlayPref(pref, fakeBook))
})

test('导入校对稿后旧预选（null+原句数）失效，重开不会退回原文', () => {
  const stalePref = { recordId: null, ver: 5, range: { start: 0, end: 2 } }
  assert.equal(validatePlayPref(stalePref, proofreadBook), null)
})

// ── collectAiChapterTitleTargets（AI 章节名收集，阅读页/书架共用）──

test('collectAiChapterTitleTargets: 只收形态命中章节并切开头样本', () => {
  const book = {
    id: 'collect-test',
    title: '收集测试',
    sentences: Array.from({ length: 10 }, (_, i) => `句子${i}`.padEnd(30, '字')),
    chapters: [
      { title: '第一章 原章', startIndex: 0, sentenceCount: 2 },
      { title: '未命名', startIndex: 2, sentenceCount: 2 },
      { title: '巨章（第二部分）', startIndex: 4, sentenceCount: 3 },
      { title: '第一部分', startIndex: 7, sentenceCount: 1 },
      { title: 'A · B · C', startIndex: 8, sentenceCount: 2 }
    ],
    currentChapterIndex: 0,
    currentSentenceIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: '2026-09-13T00:00:00.000Z'
  } as never
  const items = collectAiChapterTitleTargets(book)
  assert.deepEqual(
    items.map((i) => i.title),
    ['未命名', '巨章（第二部分）', 'A · B · C'],
    'original/pseudo 必须被排除'
  )
  assert.deepEqual(items.map((i) => i.index), [1, 2, 4])
  const first = items[0]
  assert.ok(first.sampleText.length > 0)
  assert.ok(first.sampleText.length <= 400, '样本不超过 400 字')
  assert.equal(first.sampleText, book.sentences.slice(2, 4).join(''))
})

test('collectAiChapterTitleTargets: ephemeral/空句返回空', () => {
  const base = { id: 'x', title: 'x', chapters: [{ title: '未命名', startIndex: 0, sentenceCount: 1 }] }
  assert.deepEqual(collectAiChapterTitleTargets({ ...base, ephemeral: true, sentences: ['一'] } as never), [])
  assert.deepEqual(collectAiChapterTitleTargets({ ...base, sentences: [] } as never), [])
})

test('重开后新预选（__current__/__original__/记录）按各自句数校验', () => {
  const current = { recordId: '__current__', ver: 3, range: { start: 0, end: 2 } }
  assert.ok(validatePlayPref(current, proofreadBook))
  const original = { recordId: '__original__', ver: 5, range: { start: 0, end: 2 } }
  assert.ok(validatePlayPref(original, proofreadBook))
  const record = { recordId: 'edit-ext', ver: 5, range: { start: 0, end: 2 } }
  assert.ok(validatePlayPref(record, proofreadBook))
  // 句数变了就作废（清洗/再次导入后 ver 跟不上）
  const staleCurrent = { recordId: '__current__', ver: 2, range: { start: 0, end: 1 } }
  assert.equal(validatePlayPref(staleCurrent, proofreadBook), null)
})

console.log(`Book data result: ${passed} passed`)
