/**
 * 录音 VAD 状态机 + 章节导航时间线测试。
 * Run: npx tsx tests/recorderVad.test.ts
 */
import { VadSegmenter, rmsFromTimeDomain } from '../src/utils/vad'
import { ChapterNavLog } from '../src/utils/chapterNavLog'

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

console.log('\nRecorder VAD')

assert('rms is zero for silence and positive for signal', () => {
  return rmsFromTimeDomain(new Float32Array(8)) === 0 && rmsFromTimeDomain(new Float32Array([0.5, -0.5])) === 0.5
})

assert('speech start then silence end after configured gap', () => {
  const vad = new VadSegmenter({ silenceMs: 1000, minSpeechMs: 300 })
  const events = [
    ...vad.feed(0.001, 0),
    ...vad.feed(0.001, 500),
    ...vad.feed(0.2, 1000),
    ...vad.feed(0.2, 1500),
    ...vad.feed(0.001, 2000),
    ...vad.feed(0.001, 2900),
    ...vad.feed(0.001, 3000)
  ]
  return (
    events.filter((event) => event.type === 'speech-start').length === 1 &&
    events.filter((event) => event.type === 'segment-end').length === 1 &&
    events[events.length - 1].reason === 'silence'
  )
})

assert('short blip still closes the recorder segment and reports short voicedMs', () => {
  const vad = new VadSegmenter({ silenceMs: 500, minSpeechMs: 800 })
  const events = [
    ...vad.feed(0.2, 0),
    ...vad.feed(0.001, 100),
    ...vad.feed(0.001, 700)
  ]
  const ends = events.filter((event) => event.type === 'segment-end')
  return ends.length === 1 && ends[0].voicedMs < 800 && !vad.isSpeaking
})

assert('after a dropped short blip the next real speech starts a fresh segment', () => {
  const vad = new VadSegmenter({ silenceMs: 500, minSpeechMs: 800 })
  vad.feed(0.2, 0)
  vad.feed(0.001, 700)
  const events = [
    ...vad.feed(0.2, 1000),
    ...vad.feed(0.2, 2000),
    ...vad.feed(0.001, 2600)
  ]
  const starts = events.filter((event) => event.type === 'speech-start')
  const ends = events.filter((event) => event.type === 'segment-end')
  return starts.length === 1 && ends.length === 1 && ends[0].voicedMs >= 800
})

assert('stopping mid-segment exposes voiced duration for the tail segment', () => {
  const vad = new VadSegmenter({ silenceMs: 1000, minSpeechMs: 800 })
  vad.feed(0.2, 0)
  vad.feed(0.2, 1200)
  return vad.isSpeaking && vad.currentVoicedMs(1200) === 1200 && vad.currentVoicedMs(0) === 0
})

assert('max duration forces segment end and keeps speaking', () => {
  const vad = new VadSegmenter({ maxSegmentMs: 3000, silenceMs: 1000, minSpeechMs: 100 })
  const events = []
  for (let now = 0; now <= 3500; now += 100) {
    events.push(...vad.feed(0.2, now))
  }
  const ends = events.filter((event) => event.type === 'segment-end')
  return ends.length >= 1 && ends[0].reason === 'max-duration' && vad.isSpeaking
})

console.log('\nChapter nav log')

assert('dedupes consecutive same chapter and resolves by timestamp', () => {
  const log = new ChapterNavLog()
  log.record({ chapterKey: '0:0:10', chapterIndex: 0, title: '一', startIndex: 0, ts: 0 })
  log.record({ chapterKey: '0:0:10', chapterIndex: 0, title: '一', startIndex: 0, ts: 100 })
  log.record({ chapterKey: '1:10:12', chapterIndex: 1, title: '二', startIndex: 10, ts: 5000 })
  return (
    log.list().length === 2 &&
    log.resolveAt(3000)?.chapterKey === '0:0:10' &&
    log.resolveAt(5000)?.chapterKey === '1:10:12' &&
    log.resolveAt(9999)?.chapterIndex === 1 &&
    log.resolveAt(-1) === undefined
  )
})

console.log(`\nRecorder VAD: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
