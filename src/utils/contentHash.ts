import type { BookData } from '../global'

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
] as const

const SHA256_ROUND = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
] as const

function rotateRight(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count))
}

function sha256(value: string): string {
  const input = new TextEncoder().encode(value)
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(input)
  padded[input.length] = 0x80

  const bitLength = input.length * 8
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  const hash: number[] = Array.from(SHA256_INITIAL)
  const words = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, false)
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15]
      const prior = words[index - 2]
      const sigma0 = rotateRight(previous, 7) ^ rotateRight(previous, 18) ^ (previous >>> 3)
      const sigma1 = rotateRight(prior, 17) ^ rotateRight(prior, 19) ^ (prior >>> 10)
      words[index] = (words[index - 16] + sigma0 + words[index - 7] + sigma1) >>> 0
    }

    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choice + SHA256_ROUND[index] + words[index]) >>> 0
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }

  return hash.map((word) => word.toString(16).padStart(8, '0')).join('')
}

/**
 * SHA-256 of the newline-joined sentence content, truncated to 16 hex characters.
 * 主进程优先用 Node crypto 流式更新，避免 join 出数十 MB 字符串卡死事件循环。
 * 结果与 `sha256(sentences.join('\\n')).slice(0, 16)` 一致。
 */
export function hashSentences(sentences: string[]): string {
  // Electron 主进程 / Node 测试环境
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createHash } = require('node:crypto') as typeof import('node:crypto')
    const h = createHash('sha256')
    for (let i = 0; i < sentences.length; i++) {
      if (i > 0) h.update('\n')
      h.update(sentences[i] ?? '', 'utf8')
    }
    return h.digest('hex').slice(0, 16)
  } catch {
    // 渲染进程无 node:crypto 时回退
  }
  return sha256(sentences.join('\n')).slice(0, 16)
}

/**
 * 书的内容身份（正文 + 结构 + 规模），进度字段不参与。
 * 渲染层与主进程共用：本地向量库用它判断「正文改了但索引没重建」。
 */
export function bookContentFingerprint(book: BookData): string {
  if (book.structureMeta?.contentHash) {
    return `${book.structureMeta.contentHash}|${book.title}|${book.chapters?.length || 0}|${book.sentences?.length || 0}`
  }
  const n = book.sentences?.length || 0
  const head = n > 0 ? book.sentences[0]?.slice(0, 32) || '' : ''
  const tail = n > 1 ? book.sentences[n - 1]?.slice(0, 32) || '' : ''
  return `${n}|${book.title}|${book.chapters?.length || 0}|${head}|${tail}|${book.editHistory?.length || 0}`
}
