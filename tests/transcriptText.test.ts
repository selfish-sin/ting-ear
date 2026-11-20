/**
 * 转写文本层级测试：editedText → correctedText → rawText 的统一取值与来源判定。
 * Run: npx tsx tests/transcriptText.test.ts
 */
import {
  isUserEdited,
  resolveSegmentText,
  resolveSegmentTextSource,
  segmentHasText
} from '../src/utils/transcriptText'
import type { TranscriptSegment } from '../src/global'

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

function segment(overrides: Partial<TranscriptSegment> = {}): TranscriptSegment {
  return {
    id: 'seg-1',
    timeRange: [0, 1000],
    rawText: '',
    status: 'transcribed',
    ...overrides
  }
}

console.log('\nTranscript text resolution')

assert('人工稿优先于清洗稿与原稿', () => {
  const target = segment({
    rawText: '原稿 文本',
    correctedText: '清洗稿文本',
    editedText: '人工稿文本'
  })
  return resolveSegmentText(target) === '人工稿文本'
})

assert('无人工稿时用清洗稿', () => {
  const target = segment({ rawText: '原稿', correctedText: '清洗稿', editedText: '   ' })
  return resolveSegmentText(target) === '清洗稿'
})

assert('清洗稿为空串时回退原稿', () => {
  const target = segment({ rawText: '原稿', correctedText: '' })
  return resolveSegmentText(target) === '原稿'
})

assert('三层都空返回空串，不抛错', () => {
  return (
    resolveSegmentText(segment()) === '' &&
    resolveSegmentText(null) === '' &&
    resolveSegmentText(undefined) === ''
  )
})

assert('segmentHasText 忽略纯空白', () => {
  return (
    !segmentHasText(segment({ rawText: '   ' })) &&
    !segmentHasText(segment({ rawText: '\n\t' })) &&
    segmentHasText(segment({ rawText: '有字' })) &&
    segmentHasText(segment({ editedText: '人工补写', status: 'failed' }))
  )
})

assert('isUserEdited 只认非空人工稿', () => {
  return (
    isUserEdited(segment({ editedText: '改了' })) &&
    !isUserEdited(segment({ editedText: '  ' })) &&
    !isUserEdited(segment())
  )
})

assert('来源判定：user_edited / corrected / raw / null', () => {
  return (
    resolveSegmentTextSource(segment({ editedText: '改', correctedText: '校', rawText: '原' })) ===
      'user_edited' &&
    resolveSegmentTextSource(segment({ correctedText: '校', rawText: '原' })) === 'corrected' &&
    resolveSegmentTextSource(segment({ rawText: '原' })) === 'raw' &&
    resolveSegmentTextSource(segment()) === null
  )
})

console.log(`\nTranscript text: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
