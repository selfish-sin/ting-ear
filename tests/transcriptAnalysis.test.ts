/**
 * 分析遍纯函数测试：JSON 容错 / 原文锚定 / 模糊兜底。
 * Run: npx tsx tests/transcriptAnalysis.test.ts
 */
import { parseJson, resolveAnchor } from '../electron/services/transcript-analysis'
import type { BookData } from '../src/global'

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

const book = {
  id: 'b1',
  sentences: [
    '黄帝内经素问第一篇上古天真论。',
    '昔在黄帝，生而神灵，弱而能言。',
    '乃问于天师曰：余闻上古之人，春秋皆度百岁。',
    '今时之人不然也，以酒为浆，以妄为常。'
  ],
  chapters: [
    { title: '上古天真论', startIndex: 0, sentenceCount: 4 }
  ]
} as unknown as BookData

const ranges = [{ chapterIndex: 0, start: 0, end: 4 }]

console.log('\nTranscript analysis')

assert('parseJson tolerates code fences and prose around JSON', () => {
  const parsed = parseJson('好的，结果如下：\n```json\n{"segments":[{"id":"s1","intent":"comment"}],"summary":"ok"}\n```\n以上。')
  return parsed.segments?.length === 1 && parsed.summary === 'ok'
})

assert('parseJson returns empty object for invalid input', () => {
  const parsed = parseJson('not json')
  return !parsed.segments && !parsed.summary && !parsed.findings
})

assert('resolveAnchor finds exact sentence', () => {
  const anchor = resolveAnchor(book, ranges, '生而神灵，弱而能言')
  return (
    anchor?.sentenceIndex === 1 &&
    anchor.chapterIndex === 0 &&
    anchor.content.includes('生而神灵') &&
    anchor.chapterKey.startsWith('0:0:4')
  )
})

assert('resolveAnchor survives small ASR differences via fuzzy match', () => {
  const anchor = resolveAnchor(book, ranges, '今时之人不然矣 以酒为浆以妄为常')
  return anchor?.sentenceIndex === 3
})

assert('resolveAnchor returns undefined when quote is unrelated', () => {
  return resolveAnchor(book, ranges, '量子力学与广义相对论') === undefined
})

assert('resolveAnchor handles empty quote', () => {
  return resolveAnchor(book, ranges, '') === undefined
})

console.log(`\nTranscript analysis: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
