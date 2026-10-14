// 本机 IPv6 到 speech.platform.bing.com 的 TLS 握手会被中间盒 RST（TCP 可通），
// 而 Node 17+ DNS 默认 verbatim（v6在前）、Electron 28/Node 18 无 Happy-Eyeballs 回退，
// 只连首个地址 → 每次 ECONNRESET。ipv4first 仅重排序不丢弃 v6，纯 v6 主机不受影响。
import { setDefaultResultOrder } from 'node:dns'
setDefaultResultOrder('ipv4first')

import { join } from 'path'
import { createHash, randomBytes } from 'node:crypto'
import { readdir, stat, unlink } from 'node:fs/promises'
import { readCachedAudio, writeCachedAudio } from './audio-cache'
import { buildHandshakeHeaders, buildSynthUrl, generateMuid, parseServerDate, WSS_BASE_URL } from './edge-drm'
import type { ITTSAdapter, TTSResult, TTSVoice } from './adapter'
import { getDataDir } from '../../ipc/fileHandlers'

/**
 * Edge TTS adapter.
 *
 * 直接讲 Edge ReadAloud 的 WebSocket 协议（Sec-MS-GEC v2 鉴权 + SSML over WSS），
 * 不再经过 `msedge-tts`：那个库只发 v1 令牌，服务端已稳定返回 403。
 * 令牌算法见 `edge-drm.ts`。
 *
 * Voice list comes from Microsoft's official /voices/list endpoint
 * (fetched 2026-07) and only contains voices that actually return audio.
 *
 * Local cache: MD5(text+voice+speed) → MP3 file. Cuts latency from ~500ms to ~5ms
 * on repeated sentences. Cache expires after 10 days.
 */

type HandshakeResponse = { statusCode?: number; headers: Record<string, unknown> }

type WsLike = {
  on(event: 'open', listener: () => void): void
  on(event: 'message', listener: (data: Buffer, isBinary: boolean) => void): void
  on(event: 'error', listener: (err: unknown) => void): void
  on(event: 'unexpected-response', listener: (req: unknown, res: HandshakeResponse) => void): void
  on(event: 'close', listener: () => void): void
  send(data: string): void
  close(): void
  terminate(): void
}

// Lazy-loaded to play nice with electron-vite externalization.
let WebSocketModule: (new (url: string, opts: { headers: Record<string, string> }) => WsLike) | null = null
function getWebSocket(): new (url: string, opts: { headers: Record<string, string> }) => WsLike {
  const cached = WebSocketModule
  if (cached) return cached
  const loaded = require('ws') as new (url: string, opts: { headers: Record<string, string> }) => WsLike
  WebSocketModule = loaded
  return loaded
}

/**
 * Real, verified-available Chinese voices on the Edge ReadAloud service.
 */
const EDGE_VOICES: TTSVoice[] = [
  // zh-CN (Mandarin, Simplified)
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', description: '女声 · 新闻/小说', gender: 'female', language: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊', description: '女声 · 卡通/小说', gender: 'female', language: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', name: '云健', description: '男声 · 体育/小说', gender: 'male', language: 'zh-CN' },
  { id: 'zh-CN-YunxiNeural', name: '云希', description: '男声 · 小说', gender: 'male', language: 'zh-CN' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏', description: '男声 · 卡通/小说', gender: 'male', language: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', name: '云扬', description: '男声 · 新闻', gender: 'male', language: 'zh-CN' },
  // zh-HK (Cantonese)
  { id: 'zh-HK-HiuGaaiNeural', name: '曉佳', description: '女声 · 粤语', gender: 'female', language: 'zh-HK' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼', description: '女声 · 粤语', gender: 'female', language: 'zh-HK' },
  { id: 'zh-HK-WanLungNeural', name: '雲龍', description: '男声 · 粤语', gender: 'male', language: 'zh-HK' },
  // zh-TW (Mandarin, Traditional)
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻', description: '女声 · 台湾', gender: 'female', language: 'zh-TW' },
  { id: 'zh-TW-HsiaoYuNeural', name: '曉雨', description: '女声 · 台湾', gender: 'female', language: 'zh-TW' },
  { id: 'zh-TW-YunJheNeural', name: '雲哲', description: '男声 · 台湾', gender: 'male', language: 'zh-TW' },
]

const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'

/** Convert our (speed multiplier, volume 0..1) into SSML prosody attributes. */
function toProsody(speed: number, volume: number) {
  const ratePercent = Math.round((speed - 1) * 100)
  const rate = ratePercent >= 0 ? `+${ratePercent}%` : `${ratePercent}%`
  const volPercent = Math.max(0, Math.min(100, Math.round(volume * 100)))
  return { rate, volume: `+${volPercent}%` }
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * 服务端会拒绝一批控制字符（OCR 文本里常见的竖直制表符等），这里统一换成空格，
 * 否则整句合成直接失败。保持与参考实现相同的区间。
 */
function stripUnsupportedChars(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 32
    out += (code <= 8 || (code >= 11 && code <= 12) || (code >= 14 && code <= 31)) ? ' ' : ch
  }
  return out
}

function buildSsml(text: string, voice: string, prosody: { rate: string; volume: string }): string {
  const body = escapeXml(stripUnsupportedChars(text))
  return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>"
    + `<voice name='${voice}'>`
    + `<prosody pitch='+0Hz' rate='${prosody.rate}' volume='${prosody.volume}'>`
    + body
    + '</prosody></voice></speak>'
}

class EdgeHandshakeError extends Error {
  /** 服务端 Date 头（秒），用于在 403 后校准时钟偏差。 */
  readonly serverTime: number | null
  readonly statusCode?: number
  constructor(message: string, statusCode?: number, serverTime: number | null = null) {
    super(message)
    this.statusCode = statusCode
    this.serverTime = serverTime
  }
}

export type EdgeAdapterOptions = {
  /**
   * 覆盖握手地址。仅测试用（指向本地 ws 服务器）——生产不要传，
   * 否则会绕开真实的 Edge 服务与 DRM 校验。
   */
  wssUrl?: string
}

export class EdgeAdapter implements ITTSAdapter {
  readonly engineId = 'edge'
  readonly engineName = 'Edge TTS（微软免费）'

  private cacheDir: string
  private wssUrl: string
  /** 本机与服务端的时钟偏差；握手 403 时按服务端 Date 头校正。 */
  private static clockSkewSeconds = 0

  constructor(options: EdgeAdapterOptions = {}) {
    this.wssUrl = options.wssUrl ?? WSS_BASE_URL
    try {
      this.cacheDir = join(getDataDir(), 'edge_cache')
    } catch (error) {
      console.warn('[Edge] 缓存目录不可用，改用临时目录:', error)
      this.cacheDir = join(require('os').tmpdir(), 'ting-ear-edge-cache')
    }
  }

  /** 清理超过 10 天的缓存文件（启动时调用） */
  static async cleanupCache(): Promise<void> {
    try {
      const dir = join(getDataDir(), 'edge_cache')
      const cutoff = Date.now() - 10 * 86400000
      for (const f of await readdir(dir)) {
        const fp = join(dir, f)
        if ((await stat(fp)).mtimeMs < cutoff) {
          await unlink(fp)
          console.info(`[Edge] cache cleaned: ${f}`)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[Edge] 缓存清理失败:', error)
    }
  }

  private getCacheKey(text: string, voice: string, speed: number): string {
    // toFixed(2) 与 http-adapter 一致：1.05 与 1.14 若按 1 位小数会碰撞，命中错误语速缓存
    return createHash('md5').update(text + '|' + voice + '|' + speed.toFixed(2)).digest('hex')
  }

  /** 走 WebSocket 合成一段文本，返回完整 MP3。 */
  private synthesizeOnce(text: string, voice: string, speed: number, volume: number, timeoutMs: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const WebSocketImpl = getWebSocket()
      const ws = new WebSocketImpl(buildSynthUrl(EdgeAdapter.clockSkewSeconds, this.wssUrl), {
        headers: buildHandshakeHeaders(generateMuid())
      })

      const chunks: Buffer[] = []
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { ws.close() } catch { /* ignore */ }
        fn()
      }
      const timer = setTimeout(() => {
        finish(() => reject(new Error(`Edge TTS: synthesize timeout (${Math.round(timeoutMs / 1000)}s)`)))
        try { ws.terminate() } catch { /* ignore */ }
      }, timeoutMs)

      ws.on('open', () => {
        ws.send('Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n'
          + '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false",'
          + `"wordBoundaryEnabled":"true"},"outputFormat":"${OUTPUT_FORMAT}"}}}}\r\n`)
        ws.send(`X-RequestId:${randomBytes(16).toString('hex')}\r\n`
          + 'Content-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n'
          + buildSsml(text, voice, toProsody(speed, volume)))
      })

      ws.on('message', (raw, isBinary) => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
        // 二进制帧前 2 字节是头部长度（big-endian，不含这 2 字节本身）
        const headerStart = isBinary ? 2 : 0
        const headerLength = isBinary ? buf.readUInt16BE(0) : buf.indexOf('\r\n\r\n')
        const header = buf.subarray(headerStart, headerStart + headerLength).toString()
        const path = /Path:(\S+)/.exec(header)?.[1]

        if (path === 'audio') {
          const start = headerStart + headerLength
          const data = buf.subarray(start)
          if (data.length > 0) chunks.push(data)
        } else if (path === 'turn.end') {
          finish(() => resolve(Buffer.concat(chunks)))
        }
      })

      ws.on('error', (event) => {
        const underlying = (event as { error?: { message?: string } } | undefined)?.error ?? event
        const message = (underlying as { message?: string } | undefined)?.message ?? String(underlying)
        finish(() => reject(new EdgeHandshakeError(`Edge TTS WebSocket error: ${message}`)))
      })

      ws.on('unexpected-response', (_req, res) => {
        const dateHeader = res.headers?.date as string | undefined
        const serverTime = parseServerDate(dateHeader)
        const status = res.statusCode
        if (status === 403 && serverTime !== null) {
          const skew = serverTime - Date.now() / 1000
          EdgeAdapter.clockSkewSeconds = skew
          console.warn(`[Edge] 握手 403，按服务端 Date 校正时钟偏差 ${skew.toFixed(1)}s 后重试`)
        }
        finish(() => reject(new EdgeHandshakeError(
          `Edge TTS 握手被拒: HTTP ${status ?? '未知'}`
          + (status === 403 ? '（Sec-MS-GEC 令牌或本地时钟与服务端偏差过大）' : ''),
          status, serverTime
        )))
      })

      ws.on('close', () => {
        finish(() => reject(new Error('Edge TTS: 连接在收到音频结束标记前关闭')))
      })
    })
  }

  async synthesize(text: string, voiceId: string, speed: number, volume: number): Promise<TTSResult> {
    // 防止音色跨引擎串台：验证 voiceId 是否在 Edge 已知音色列表中
    const isValid = EDGE_VOICES.some((v) => v.id === voiceId)
    const voice = (voiceId && isValid) ? voiceId : 'zh-CN-XiaoxiaoNeural'
    if (voiceId && !isValid) {
      console.info(`[Edge] voice "${voiceId}" not found in Edge list, falling back to ${voice}`)
    }
    // === 检查本地缓存 ===
    const cacheKey = this.getCacheKey(text, voice, speed)
    const cachePath = join(this.cacheDir, `${cacheKey}.mp3`)
    const cached = await readCachedAudio(cachePath)
    if (cached) return { success: true, audioBytes: cached, audioFormat: 'mp3' }

    // === 实时合成（超时重试；403 校正时钟后额外再试一次） ===
    // 按时长与字数给更宽超时：短句 12s，长句最多 45s
    const timeoutMs = Math.min(45000, Math.max(12000, 8000 + text.length * 40))
    let lastError: unknown
    let clockRetried = false
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        console.info(`[Edge] retry attempt ${attempt} after 500ms backoff`)
        await new Promise((r) => setTimeout(r, 500))
      }
      try {
        const audioBuffer = await this.synthesizeOnce(text, voice, speed, volume, timeoutMs)
        const total = audioBuffer.length
        console.info(`[Edge] audio: ${total} bytes for voice=${voice}`)
        if (total === 0) {
          return {
            success: false,
            error: `Edge TTS: 该音色(${voice})未返回音频，可能不可用`,
            fallback: true
          }
        }
        await writeCachedAudio(cachePath, audioBuffer)
        return { success: true, audioBytes: Uint8Array.from(audioBuffer), audioFormat: 'mp3' }
      } catch (error) {
        lastError = error
        const isHandshake = error instanceof EdgeHandshakeError
        const msg = error instanceof Error ? error.message : String(error)
        console.info(`[Edge] attempt ${attempt} failed: ${msg}`)
        // 握手被拒但已按服务端 Date 校正时钟 → 换新令牌再试一次
        if (isHandshake && !clockRetried && (error as EdgeHandshakeError).statusCode === 403) {
          clockRetried = true
          continue
        }
        // 其余情况：仅超时值得原样重试
        if (!isHandshake && msg.includes('timeout')) continue
        break
      }
    }
    console.info(`[Edge] all retries exhausted, error:`, lastError)
    return {
      success: false,
      error: String(lastError instanceof Error ? lastError.message : lastError),
      fallback: true
    }
  }

  async fetchVoices(): Promise<TTSVoice[]> {
    return EDGE_VOICES
  }

  async testConnection(): Promise<boolean> {
    const result = await this.synthesize('测试', 'zh-CN-XiaoxiaoNeural', 1.0, 0.5)
    return result.success
  }
}
