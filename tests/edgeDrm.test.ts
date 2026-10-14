import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildHandshakeHeaders,
  buildSynthUrl,
  generateMuid,
  generateSecMsGecV2,
  msGecSha256,
  parseServerDate,
  SEC_MS_GEC_VERSION
} from '../electron/services/tts-engines/edge-drm'

/**
 * 这些向量由 edge-tts 参考实现（Python）生成，用于钉死算法：
 * 微软会不定期调整 Sec-MS-GEC 鉴权，改动任何一步常量都会导致握手 403，
 * 而 403 在应用里只表现为"合成失败并回退"，很难第一时间定位到算法被改坏。
 */
const VECTORS: [number, string][] = [
  [1786000000.123, 'E4AD0E2F91F43177-2AB13D10348B1AD26285A210A565183FE800BCBCA94B19F44D2A46E44E995EBD'],
  [1786001234.5, '21C771EB6EB48C5B-417AA7768FE3CB6D4E48B6B46E27D94E49144D7B7D87F809E0D98D6091FB4C25'],
  [1600000000, '1F5E89103EC98A08-E69D008C1241797258F0EE06F56044C11FAEC4B60F95C6AB0DB3C5E79BE2F010'],
  [2000000000.999, '2D62557F1142BC5D-FD9C30C68FF194A5EE6B45FEFC5E2BA1D1239F88A90569AB55CFFFAA7799F40E']
]

test('Sec-MS-GEC v2 token matches the reference implementation vectors', () => {
  for (const [timestamp, expected] of VECTORS) {
    assert.equal(generateSecMsGecV2(timestamp), expected, `timestamp=${timestamp}`)
  }
})

test('Sec-MS-GEC v2 token is cs64-sha256 shaped and stable within a 5-minute window', () => {
  const token = generateSecMsGecV2(1786000000)
  assert.match(token, /^[0-9A-F]{16}-[0-9A-F]{64}$/)
  // 5 分钟内取整到同一窗口 → 令牌不变；跨窗口必须变
  assert.equal(generateSecMsGecV2(1786000000), generateSecMsGecV2(1786000100))
  assert.notEqual(generateSecMsGecV2(1786000000), generateSecMsGecV2(1786000400))
})

test('clock skew shifts the token like a server-side clock correction', () => {
  assert.notEqual(generateSecMsGecV2(1786000000, 0), generateSecMsGecV2(1786000000, 400))
})

test('the token digest is not standard SHA-256 and rejects payloads under 7 bytes', () => {
  // 钉住"不能改用 node:crypto 的 sha256"这一关键约束
  const payload = Buffer.from('1324447350000000006A5AA1D4EAFF4E9FB37E23D68491D6F4', 'ascii')
  const digest = msGecSha256(payload).toString('hex')
  assert.equal(digest.length, 64)
  assert.notEqual(digest, require('node:crypto').createHash('sha256').update(payload).digest('hex'))
  assert.throws(() => msGecSha256(Buffer.from('short')), /7/)
})

test('handshake URL carries v2 token, v2 version and a connection id', () => {
  const url = buildSynthUrl(0)
  assert.match(url, /^wss:\/\/speech\.platform\.bing\.com\/consumer\/speech\/synthesize\/readaloud\/edge\/v1\?/)
  assert.match(url, /Sec-MS-GEC=[0-9A-F]{16}-[0-9A-F]{64}/)
  assert.ok(url.includes(`Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`))
  assert.ok(SEC_MS_GEC_VERSION.startsWith('2-'), 'v1 version prefix is rejected with 403')
  assert.match(url, /ConnectionId=[0-9a-f]{32}$/)
})

test('handshake headers carry a per-connection muid cookie and browser identity', () => {
  const headers = buildHandshakeHeaders(generateMuid())
  assert.match(headers.Cookie, /^muid=[0-9A-F]{32};$/)
  assert.ok(headers.Origin.startsWith('chrome-extension://'))
  assert.match(headers['User-Agent'], /Edg\/143\./)
  assert.notEqual(generateMuid(), generateMuid())
})

test('server Date header is parsed into a usable skew correction', () => {
  assert.equal(parseServerDate('Wed, 14 Oct 2026 10:36:36 GMT'), Date.parse('Wed, 14 Oct 2026 10:36:36 GMT') / 1000)
  assert.equal(parseServerDate(undefined), null)
  assert.equal(parseServerDate('not-a-date'), null)
})
