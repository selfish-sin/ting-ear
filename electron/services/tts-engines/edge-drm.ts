import { randomBytes } from 'node:crypto'

/**
 * Edge ReadAloud DRM token (Sec-MS-GEC, v2).
 *
 * ## 为什么必须自己实现
 *
 * 微软在 2024 年后升级了 Edge ReadAloud 的 WebSocket 鉴权：服务端只认
 * **v2 令牌**（`<cs64>-<sha256>` 形式）、**v2 版本号**（`2-<chromium>`）以及
 * `muid` Cookie。任何一项缺失或过期，握手直接被拒：
 * `Unexpected server response: 403`。
 *
 * 曾经使用的 `msedge-tts@2.0.6` 只发 v1 令牌 + `1-143.0.3650.96`，已稳定 403，
 * 且该库不再维护、无注入请求头的入口，所以整套握手逻辑改由本项目自己实现。
 *
 * ## 算法要点（不要"顺手简化"）
 *
 * 1. 令牌载荷 = `<windowsTicks><TRUSTED_CLIENT_TOKEN>`，ticks 取本地时间
 *    （含时钟偏移）向下取整到 5 分钟，再乘 10,000,000（100ns 单位）。
 *    注意 ticks 必须用 BigInt 算：18 位数量级已超出 double 的 53 位尾数，
 *    用浮点乘会得到错的字符串。
 * 2. 载荷的 SHA-256 **不是标准 SHA-256**：初态由载荷前 7 字节经一张
 *    独立调度表派生，消息调度表也被改过。因此 `node:crypto` 的 sha256
 *    用不了，必须走下面这份手写压缩。
 * 3. CS64 摘要同样是非标准混合运算（依赖上面那份摘要的输出字节）。
 *
 * 本实现与 edge-tts 的参考实现逐位对拍一致，向量回归见
 * `tests/edgeDrm.test.ts`。
 */

/** 标准 SHA-256 轮常量。 */
const ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]

const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2
]

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]

/** 仅用于派生初态的那张调度表，与标准轮常量不同。 */
const INIT_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564
]

const SIGMA1_ADJUSTMENT = 0x000b92c0
const SIGMA0_ADJUSTMENT = 0x059c0b80
const ROUND14_ADJUSTMENT = 0xc9dc06a7

const CS64_COEFFICIENTS: [number, number][] = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf], [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb], [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167]
]
const CS64_FACTOR = 0x82893933
const CS64_ADJUSTMENT0 = 0xf2f90b1a
const CS64_ADJUSTMENT1 = 0x0b1a0000

export const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'

/** 必须带 v2 前缀；`1-` 前缀的服务端已不认。 */
export const SEC_MS_GEC_VERSION = '2-143.0.3650.75'

const CHROMIUM_MAJOR = '143'
const WIN_EPOCH_SECONDS = 11644473600
const TICKS_PER_SECOND = 10_000_000

const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0
const rotl16 = (x: number): number => ((x << 16) | (x >>> 16)) >>> 0
const sigma0 = (x: number): number => ((x >>> 7) ^ (x << 25) ^ (x >>> 18) ^ (x << 14) ^ (x >>> 3)) >>> 0
const sigma1 = (x: number): number => ((x >>> 17) ^ (x << 15) ^ (x >>> 19) ^ (x << 13) ^ (x >>> 10)) >>> 0

/** SHA-256 压缩，从第 `firstRound` 轮开始（初态块要跳过前 14 轮）。 */
function rounds(state: number[], words: number[], firstRound: number): number[] {
  let a = state[0], b = state[1], c = state[2], d = state[3]
  let e = state[4], f = state[5], g = state[6], h = state[7]
  for (let i = firstRound; i < 64; i++) {
    const k = firstRound === 14 && i === 14 ? ROUND14_ADJUSTMENT : ROUND_CONSTANTS[i]
    const sum1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
    const ch = (g ^ (e & (f ^ g))) >>> 0
    const t1 = (h + sum1 + ch + k + words[i]) >>> 0
    const sum0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
    const maj = ((a & b) | (c & (a | b))) >>> 0
    const t2 = (sum0 + maj) >>> 0
    h = g; g = f; f = e
    e = (d + t1) >>> 0
    d = c; c = b; b = a
    a = (t1 + t2) >>> 0
  }
  return [a, b, c, d, e, f, g, h]
}

function expandSchedule(words: number[], firstWord: number): void {
  for (let i = firstWord; i < 64; i++) {
    words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0
  }
}

/** 由载荷前 7 字节派生初态。 */
function sha256Init(prefix: Buffer): number[] {
  const words = new Array<number>(16).fill(0)
  words[14] = ((prefix[0] << 16) | (prefix[1] << 8) | prefix[2]) >>> 0
  words[15] = (((prefix[3] << 24) | (prefix[4] << 16) | (prefix[5] << 8) | prefix[6]) >>> 0)
  for (let i = 16; i < 30; i++) {
    let v = INIT_SCHEDULE[i - 16]
    if (i - 2 >= 14) v = (v + (i === 16 ? (sigma1(words[i - 2]) ^ SIGMA1_ADJUSTMENT) >>> 0 : sigma1(words[i - 2]))) >>> 0
    if (i - 7 >= 14) v = (v + words[i - 7]) >>> 0
    if (i - 15 >= 14) v = (v + (i === 29 ? (sigma0(words[i - 15]) ^ SIGMA0_ADJUSTMENT) >>> 0 : sigma0(words[i - 15]))) >>> 0
    words[i] = v >>> 0
  }
  words[30] = (sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + ROUND14_ADJUSTMENT - ROUND_CONSTANTS[14]) >>> 0
  expandSchedule(words, 31)
  const working = rounds(SHA256_STATE, words, 14)
  return SHA256_INITIAL.map((x, i) => (x + working[i]) >>> 0)
}

/** Edge 要求的非标准 SHA-256 变体。 */
export function msGecSha256(payload: Buffer): Buffer {
  if (payload.length < 7) throw new Error('Sec-MS-GEC 载荷至少需要 7 字节')
  const length = 57 + payload.length
  const block = Buffer.alloc(64)
  payload.subarray(7).copy(block, 0)
  block[payload.length - 7] = 0x80
  block.writeBigUInt64BE(BigInt(length) * 8n, 56)
  const words: number[] = []
  for (let i = 0; i < 16; i++) words.push(block.readUInt32BE(i * 4))
  expandSchedule(words, 16)
  const init = sha256Init(payload.subarray(0, 7))
  const working = rounds(init, words, 0)
  const state = init.map((x, i) => (x + working[i]) >>> 0)
  const out = Buffer.alloc(32)
  for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4)
  return out
}

/** 按 4 字节小端切词，数量补齐为偶数。 */
function wordsLe4Even(buf: Buffer): number[] {
  const padded = Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)])
  const words: number[] = []
  for (let i = 0; i + 4 <= padded.length; i += 4) words.push(padded.readUInt32LE(i))
  if (words.length % 2) words.push(0)
  return words
}

export function cs64Digest(data: Buffer, digest: Buffer): Buffer {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0]

  const terms: number[] = []
  const offsets: number[] = []
  CS64_COEFFICIENTS.forEach(([coeff, offset], i) => {
    terms.push(Math.imul(coeff, factors[i % 2]) >>> 0)
    offsets.push(offset)
  })

  // 前置一个 0 字节，让词边界相对载荷错开一字节（与参考实现一致）
  const seeded = Buffer.concat([Buffer.from([0]), data])
  for (const [i, word] of wordsLe4Even(seeded).entries()) {
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB)
    let offset = Math.imul(rotl16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db)
    if (i === 0) {
      term = (term + Math.imul(CS64_ADJUSTMENT0, factors[0])) >>> 0
      offset = (offset + CS64_ADJUSTMENT1) >>> 0
    }
    terms.push(term >>> 0)
    offsets.push(offset)
  }

  let swapAcc = 0, swapLast = 0, state = 0, acc = 0
  for (let i = 0; i + 1 < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1]
    let t = rotl16((offsets[i] + x) >>> 0)
    let q = Math.imul(t, 0x76f50f34) >>> 0
    swapAcc = (swapAcc + Math.imul(rotl16(q), 0xc3efea97) + q) >>> 0
    t = rotl16((offsets[i + 1] + y) >>> 0)
    q = Math.imul(t, 0x1881ce3c) >>> 0
    swapLast = (Math.imul(rotl16(q), 0x35bd1ec9) + q) >>> 0
    swapAcc = (swapAcc + swapLast) >>> 0

    state = (Math.imul(state, keyA) + x) >>> 0
    state = Math.imul(rotl16(state), 0xcf98b111) >>> 0
    state = Math.imul(rotl16(state), 0x87085b9f) >>> 0
    state = Math.imul(rotl16(state), 0x12ceb96d) >>> 0
    state = Math.imul(rotl16(state), 0x257e1d83) >>> 0
    acc = (acc + state) >>> 0
    t = (Math.imul(state, keyB) + y) >>> 0
    t = Math.imul(rotl16(t), 0xa27416f5) >>> 0
    t = Math.imul(rotl16(t), 0xd38396ff) >>> 0
    state = Math.imul(rotl16(Math.imul(rotl16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0
    acc = (acc + state) >>> 0
  }

  const out = Buffer.alloc(8)
  out.writeUInt32LE((swapLast ^ state) >>> 0, 0)
  out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4)
  return out
}

/**
 * 生成 v2 Sec-MS-GEC 令牌，格式 `<cs64>-<sha256>`。
 * @param unixTimestamp Unix 秒（默认取本地时间）
 * @param clockSkewSeconds 本机与服务端的时钟偏差（秒）
 */
export function generateSecMsGecV2(unixTimestamp = Date.now() / 1000, clockSkewSeconds = 0): string {
  let seconds = unixTimestamp + clockSkewSeconds + WIN_EPOCH_SECONDS
  seconds -= seconds % 300
  const ticks = BigInt(Math.round(seconds)) * BigInt(TICKS_PER_SECOND)
  const payload = Buffer.from(`${ticks}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  const digest = msGecSha256(payload)
  const cs64 = cs64Digest(payload, digest).toString('hex').toUpperCase()
  return `${cs64}-${digest.toString('hex').toUpperCase()}`
}

/** 每次连接一个随机 muid，服务端按它做设备标识。 */
export function generateMuid(): string {
  return randomBytes(16).toString('hex').toUpperCase()
}

/** 解析 RFC 2616 Date 头，用于 403 时校准本地时钟偏差。 */
export function parseServerDate(dateHeader: string | undefined): number | null {
  if (!dateHeader) return null
  const parsed = Date.parse(dateHeader)
  return Number.isNaN(parsed) ? null : parsed / 1000
}

export const WSS_BASE_URL =
  'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'

export function buildSynthUrl(clockSkewSeconds: number, baseUrl: string = WSS_BASE_URL): string {
  return `${baseUrl}`
    + `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`
    + `&Sec-MS-GEC=${generateSecMsGecV2(Date.now() / 1000, clockSkewSeconds)}`
    + `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`
    + `&ConnectionId=${randomBytes(16).toString('hex')}`
}

export function buildHandshakeHeaders(muid: string): Record<string, string> {
  return {
    'User-Agent':
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) `
      + `Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
    'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    'Pragma': 'no-cache',
    'Cache-Control': 'no-cache',
    'Accept-Encoding': 'gzip, deflate, br, zstd',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Cookie': `muid=${muid};`
  }
}
