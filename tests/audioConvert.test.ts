/**
 * WAV 编码兜底测试（不触发 AudioContext）。
 * Run: npx tsx tests/audioConvert.test.ts
 */
import { encodeWavMonoPcm16 } from '../src/utils/audioConvert'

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

console.log('\nAudio convert')

assert('writes valid 16k mono PCM WAV header', () => {
  const samples = new Float32Array([0, 0.5, -0.5])
  const buffer = encodeWavMonoPcm16(samples, 16_000)
  const view = new DataView(buffer)
  const ascii = (offset: number, length: number): string =>
    Array.from({ length }, (_, index) => String.fromCharCode(view.getUint8(offset + index))).join('')
  return (
    ascii(0, 4) === 'RIFF' &&
    ascii(8, 4) === 'WAVE' &&
    view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === 16_000 &&
    view.getUint32(40, true) === samples.length * 2 &&
    view.byteLength === 44 + samples.length * 2
  )
})

assert('clamps samples into int16 range', () => {
  const buffer = encodeWavMonoPcm16(new Float32Array([2, -2]), 16_000)
  const view = new DataView(buffer)
  return view.getInt16(44, true) === 32767 && view.getInt16(46, true) === -32768
})

console.log(`\nAudio convert: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
