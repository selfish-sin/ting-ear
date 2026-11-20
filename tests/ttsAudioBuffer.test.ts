/**
 * 音频导出契约：内置引擎回 audioBytes（不是 base64），导出必须认得这个字段。
 * Run: npx tsx tests/ttsAudioBuffer.test.ts
 */
import assert from 'node:assert/strict'
import { audioResultToBuffer } from '../electron/utils/tts-audio-buffer'

console.log('\nTTS audio buffer')

// Edge/HTTP 适配器返回 audioBytes：导出必须能拿到字节，否则「成功」会被当成失败
const mp3 = Uint8Array.from([0xff, 0xfb, 0x90, 0x64])
const fromBytes = audioResultToBuffer({ audioBytes: mp3 })
assert.ok(fromBytes, 'audioBytes 必须被识别')
assert.equal(fromBytes?.length, 4)
assert.deepEqual([...fromBytes!], [...mp3])
console.log('  ok audioBytes is exported as bytes')

// ArrayBuffer 形态（跨进程结构化克隆后可能变体）
const ab = new Uint8Array([1, 2, 3]).buffer
const fromArrayBuffer = audioResultToBuffer({ audioBytes: ab })
assert.equal(fromArrayBuffer?.length, 3)
console.log('  ok ArrayBuffer form is accepted')

// 旧 base64 路径仍兼容
const legacy = audioResultToBuffer({ audio: Buffer.from('abc').toString('base64') })
assert.equal(legacy?.toString(), 'abc')
console.log('  ok legacy base64 still works')

// 两者都空 → null（调用方计为失败）
assert.equal(audioResultToBuffer({}), null)
assert.equal(audioResultToBuffer({ audioBytes: new Uint8Array(0) }), null)
assert.equal(audioResultToBuffer({ audio: '' }), null)
assert.equal(audioResultToBuffer(null), null)
console.log('  ok empty results are treated as failure')

// 优先 audioBytes：两者同时存在时不重复解码 base64
const both = audioResultToBuffer({ audioBytes: mp3, audio: Buffer.from('zzzz').toString('base64') })
assert.equal(both?.length, 4)
console.log('  ok audioBytes wins when both are present')

console.log('TTS audio buffer result: 5 passed')
