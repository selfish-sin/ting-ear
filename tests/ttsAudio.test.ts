import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { createTtsAudioBlob, decodeTtsAudio } from '../src/utils/ttsAudio'

const wav = Buffer.alloc(256)
wav.write('RIFF', 0); wav.write('WAVE', 8)
const mp3 = Buffer.alloc(256)
mp3.write('ID3', 0)

test('byte/base64 MP3 and WAV agree, byte path avoids base64 decoding and invalid data is visible', async () => {
  for (const bytes of [wav, mp3]) {
    const a = decodeTtsAudio({ audioBytes: Uint8Array.from(bytes), audio: 'invalid', audioFormat: 'mp3' })
    const b = decodeTtsAudio({ audio: bytes.toString('base64') })
    assert.deepEqual(a, b)
    const blob = createTtsAudioBlob({ audioBytes: Uint8Array.from(bytes) })
    assert.equal(blob.type, bytes === wav ? 'audio/wav' : 'audio/mp3')
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes)
  }
  assert.throws(() => decodeTtsAudio({ audio: '%%%invalid' }), /音频/)
  assert.throws(() => decodeTtsAudio({ audioBytes: new Uint8Array() }), /音频/)
  assert.throws(() => decodeTtsAudio({ audioBytes: Uint8Array.from(Buffer.from('{"error":"failed"}')) }), /音频/)
})

test('HTTP binary/base64/URL synthesis uses byte cache and write failures keep successful audio visible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-tts-audio-'))
  let requests = 0
  let responseMode = 'binary'
  const server = createServer((req, res) => {
    requests++
    if (req.url === '/audio') return res.end(wav)
    req.resume()
    if (responseMode === 'base64') return res.end(JSON.stringify({ audio: wav.toString('base64') }))
    if (responseMode === 'url') return res.end(JSON.stringify({ url: address + '/audio' }))
    res.end(wav)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const require = createRequire(import.meta.url)
  const Module = require('node:module'), originalLoad = Module._load
  Module._load = function(name: string, ...args: unknown[]) {
    if (name === '../../ipc/fileHandlers') return { getDataDir: () => root }
    return originalLoad.call(this, name, ...args)
  }
  const warnings: unknown[][] = [], originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args) }
  try {
    const { HttpAdapter } = require('../electron/services/tts-engines/http-adapter')
    for (const mode of ['binary', 'base64', 'url'] as const) {
      responseMode = mode
      const adapter = new HttpAdapter({ id: mode, name: mode, type: 'http', enabled: true, apiUrl: address, responseFormat: mode })
      const first = await adapter.synthesize('测试缓存', 'test', 1, 1)
      assert.equal(first.success, true)
      assert.ok(first.audioBytes instanceof Uint8Array)
      assert.equal(first.audio, undefined)
      const count = requests
      const cached = await adapter.synthesize('测试缓存', 'test', 1, 1)
      assert.equal(requests, count, 'cache hit must not request synthesis')
      assert.deepEqual(decodeTtsAudio(cached), decodeTtsAudio(first))
    }
    responseMode = 'binary'
    const adapter = new HttpAdapter({ id: 'write-failure', name: 'test', type: 'http', enabled: true, apiUrl: address })
    const fs = require('node:fs/promises')
    const originalWrite = fs.writeFile
    fs.writeFile = async () => { throw new Error('测试缓存写入失败') }
    try {
      const result = await adapter.synthesize('测试不可写缓存', 'test', 1, 1)
      assert.equal(result.success, true)
      assert.ok(result.audioBytes)
      assert.ok(warnings.some(args => String(args).includes('测试缓存写入失败')))
    } finally { fs.writeFile = originalWrite }
    // A cached empty file must regenerate instead of returning unusable success.
    const cacheDir = join(root, 'cache_binary')
    const files = require('node:fs').readdirSync(cacheDir)
    require('node:fs').writeFileSync(join(cacheDir, files[0]), '')
    const fresh = new HttpAdapter({ id: 'binary', name: 'test', type: 'http', enabled: true, apiUrl: address })
    const before = requests
    assert.equal((await fresh.synthesize('测试缓存', 'test', 1, 1)).success, true)
    assert.equal(requests, before + 1)

    let edgeCalls = 0
    Module._load = function(name: string, ...args: unknown[]) {
      if (name === '../../ipc/fileHandlers') return { getDataDir: () => root }
      if (name === 'msedge-tts') return {
        OUTPUT_FORMAT: { AUDIO_24KHZ_48KBITRATE_MONO_MP3: 'mp3' },
        MsEdgeTTS: class {
          async setMetadata() {}
          close() {}
          toStream() {
            edgeCalls++
            const audioStream = new EventEmitter()
            queueMicrotask(() => { audioStream.emit('data', mp3); audioStream.emit('close') })
            return { audioStream }
          }
        }
      }
      return originalLoad.call(this, name, ...args)
    }
    const { EdgeAdapter } = require('../electron/services/tts-engines/edge-adapter')
    const edge = new EdgeAdapter()
    const firstEdge = await edge.synthesize('Edge 缓存测试', 'zh-CN-XiaoxiaoNeural', 1, 1)
    const cachedEdge = await edge.synthesize('Edge 缓存测试', 'zh-CN-XiaoxiaoNeural', 1, 1)
    assert.equal(edgeCalls, 1)
    assert.deepEqual(decodeTtsAudio(firstEdge), decodeTtsAudio(cachedEdge))
    assert.ok(cachedEdge.audioBytes instanceof Uint8Array)
  } finally {
    console.warn = originalWarn
    Module._load = originalLoad
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
