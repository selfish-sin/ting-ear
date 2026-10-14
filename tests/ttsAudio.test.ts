import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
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
  // Edge 用例的服务器放这里声明，失败时也能在 finally 里收干净（否则进程会挂住）
  let edgeServer: { clients: Iterable<{ terminate: () => void }>; close: () => void } | null = null
  let edgeHttp: ReturnType<typeof createServer> | null = null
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

    // Edge：用真实的本地 ws 服务器而不是打桩——打桩在这个 harness 下无效
    // （tsx 的 ESM loader 直接加载裸 CJS 包，绕过 Module._load），
    // 而且真服务器顺带能验握手鉴权：v1 令牌/缺 muid 一律 403。
    const { WebSocketServer } = require('ws')
    // 帧格式与真实服务一致：[2 字节头部长度][头部块(Path:audio 在头部块内)][音频]
    const audioFrame = () => {
      const header = Buffer.from('X-RequestId:stub\r\nPath:audio\r\nContent-Type:audio/mpeg\r\n\r\n')
      const headerLen = Buffer.alloc(2)
      headerLen.writeUInt16BE(header.length, 0)
      return Buffer.concat([headerLen, header, mp3])
    }
    const turnEnd = Buffer.from('X-RequestId:stub\r\nPath:turn.end\r\n\r\n')
    const handshakes: { version: string; token: string; cookie: string }[] = []
    let rejectNext = false
    edgeServer = new WebSocketServer({ noServer: true })
    edgeHttp = createServer()
    edgeServer.on('connection', (socket: { send: (d: string | Buffer) => void }) => {
      socket.send(audioFrame())
      socket.send(turnEnd)
    })
    edgeServer.on('upgrade', (
      req: { url: string; headers: Record<string, string> },
      socket: { write: (d: string) => void; destroy: () => void },
      head: Buffer
    ) => {
      const query = new URL(req.url, 'http://localhost').searchParams
      const version = query.get('Sec-MS-GEC-Version') ?? ''
      const token = query.get('Sec-MS-GEC') ?? ''
      const cookie = req.headers.cookie ?? ''
      handshakes.push({ version, token, cookie })
      // 鉴权不达标一律 403 —— 与真实服务一致，v1 令牌就是死在这里
      const authorized = /^2-/.test(version) && /^[0-9A-F]{16}-[0-9A-F]{64}$/.test(token) && /^muid=[0-9A-F]{32};$/.test(cookie)
      if (!authorized || rejectNext) {
        rejectNext = false
        socket.write(`HTTP/1.1 403 Forbidden\r\nDate: ${new Date(Date.now() + 42_000).toUTCString()}\r\nContent-Length: 0\r\n\r\n`)
        socket.destroy()
        return
      }
      edgeServer.handleUpgrade(req, socket as never, head, (ws: never) => edgeServer.emit('connection', ws, req))
    })
    edgeHttp.on('upgrade', (req, socket, head) => edgeServer.emit('upgrade', req, socket as never, head as never))
    await new Promise<void>(resolve => edgeHttp.listen(0, '127.0.0.1', resolve))
    const edgeUrl = `ws://127.0.0.1:${(edgeHttp.address() as { port: number }).port}`

    const { EdgeAdapter } = require('../electron/services/tts-engines/edge-adapter')
    const edge = new EdgeAdapter({ wssUrl: edgeUrl })
    const firstEdge = await edge.synthesize('Edge 缓存测试', 'zh-CN-XiaoxiaoNeural', 1, 1)
    assert.equal(firstEdge.success, true, `edge synth failed: ${firstEdge.error}`)
    assert.ok(firstEdge.audioBytes instanceof Uint8Array)
    assert.deepEqual(Buffer.from(firstEdge.audioBytes), mp3, 'audio payload must survive the binary frame split')
    const cachedEdge = await edge.synthesize('Edge 缓存测试', 'zh-CN-XiaoxiaoNeural', 1, 1)
    assert.equal(handshakes.length, 1, 'cache hit must not open a new connection')
    assert.deepEqual(decodeTtsAudio(firstEdge), decodeTtsAudio(cachedEdge))
    assert.ok(cachedEdge.audioBytes instanceof Uint8Array)
    assert.match(handshakes[0].version, /^2-/, 'v1 version prefix gets rejected with 403')
    assert.match(handshakes[0].token, /^[0-9A-F]{16}-[0-9A-F]{64}$/, 'v2 token must be cs64-sha256 shaped')
    assert.match(handshakes[0].cookie, /^muid=[0-9A-F]{32};$/, 'muid cookie is required')

    // 服务端 403（含 Date 头）→ 校正时钟并重试一次，最终成功
    rejectNext = true
    const afterRejection = await edge.synthesize('Edge 403 纠偏测试', 'zh-CN-XiaoxiaoNeural', 1, 1)
    assert.equal(afterRejection.success, true, `retry after 403 failed: ${afterRejection.error}`)
    assert.equal(handshakes.length, 3, 'a 403 handshake must be retried exactly once')
    assert.ok(
      warnings.some(args => String(args).includes('校正时钟偏差')),
      'clock skew correction must be logged, not silently applied'
    )
  } finally {
    console.warn = originalWarn
    Module._load = originalLoad
    if (edgeServer) {
      for (const client of edgeServer.clients) client.terminate()
      edgeServer.close()
    }
    if (edgeHttp) await new Promise<void>(resolve => edgeHttp.close(() => resolve()))
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
