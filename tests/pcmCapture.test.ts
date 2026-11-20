/**
 * PCM 采集工具测试：环形缓冲 / 16k 降采样 / WAV 头。
 * Run: npx tsx tests/pcmCapture.test.ts
 */
import {
  PcmRingBuffer,
  concatSamples,
  downsampleTo16k,
  encodeWav16k
} from '../src/utils/pcmCapture'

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

function same(actual: Float32Array, expected: number[]): boolean {
  if (actual.length !== expected.length) return false
  return expected.every((value, index) => Math.abs(actual[index] - value) < 1e-6)
}

console.log('\nPCM capture')

assert('ring buffer keeps only the newest capacity samples', () => {
  const ring = new PcmRingBuffer(4)
  ring.push(Float32Array.from([1, 2, 3]))
  ring.push(Float32Array.from([4, 5]))
  return ring.size === 4 && same(ring.peekLast(4), [2, 3, 4, 5])
})

assert('peekLast does not consume; takeLast consumes', () => {
  const ring = new PcmRingBuffer(10)
  ring.push(Float32Array.from([1, 2, 3, 4]))
  const peeked = ring.peekLast(2)
  const taken = ring.takeLast(2)
  return (
    same(peeked, [3, 4]) &&
    same(taken, [3, 4]) &&
    ring.size === 2 &&
    same(ring.peekLast(2), [1, 2]) &&
    same(ring.takeLast(10), [1, 2]) &&
    ring.size === 0
  )
})

assert('push copies input so later mutation cannot corrupt history', () => {
  const ring = new PcmRingBuffer(4)
  const frame = Float32Array.from([0.1, 0.2])
  ring.push(frame)
  frame.fill(0.9)
  return same(ring.peekLast(2), [0.1, 0.2])
})

assert('concatSamples preserves order', () => {
  return same(
    concatSamples([Float32Array.from([1, 2]), Float32Array.from([3])]),
    [1, 2, 3]
  )
})

assert('downsample 48k → 16k keeps length ratio and average level', () => {
  const input = new Float32Array(48_000).fill(0.5)
  const out = downsampleTo16k(input, 48_000)
  return out.length === 16_000 && Math.abs(out[0] - 0.5) < 1e-6
})

assert('downsample leaves 16k input untouched', () => {
  const input = Float32Array.from([1, 2, 3])
  const out = downsampleTo16k(input, 16_000)
  return out.length === 3 && out[0] === 1
})

assert('wav header is 16-bit mono with correct sizes', () => {
  const samples = new Float32Array(1600).fill(0.25)
  const buffer = encodeWav16k(samples)
  const view = new DataView(buffer)
  const ascii = (offset: number): string =>
    String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  return (
    buffer.byteLength === 44 + samples.length * 2 &&
    ascii(0) === 'RIFF' &&
    ascii(8) === 'WAVE' &&
    ascii(12) === 'fmt ' &&
    ascii(36) === 'data' &&
    view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === 16_000 &&
    view.getUint16(34, true) === 16 &&
    view.getUint32(40, true) === samples.length * 2
  )
})

assert('wav samples clamp instead of wrapping', () => {
  const buffer = encodeWav16k(Float32Array.from([2, -2]))
  const view = new DataView(buffer)
  return view.getInt16(44, true) === 32767 && view.getInt16(46, true) === -32768
})

console.log(`\nPCM capture: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
