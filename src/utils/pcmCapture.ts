/**
 * PCM 采集工具（纯函数/纯数据结构，便于单测）：
 * - `PcmRingBuffer`：保留最近 N 个采样，供「起录前 pre-roll」取回被 VAD 漏掉的首音节；
 * - `downsampleTo16k`：48k→16k 块平均降采样（ASR 侧统一 16k 单声道）；
 * - `encodeWav16k`：把 Float32 采样编码成 16-bit 单声道 WAV。
 *
 * 为什么不继续用 MediaRecorder：它只能在 stop/start 之间成段，阈值触发才起录
 * （阈值前的音频不在任何缓冲里），30s 强制切段还要重启编码器（边界丢音）。
 * PCM 连续采集 + 自编码 WAV 才能同时解决 pre-roll 与无缝分片。
 */

/** 环形采样缓冲：按"最近 N 个样本"语义工作，超容量丢最旧 */
export class PcmRingBuffer {
  private chunks: Float32Array[] = []
  private length = 0
  private readonly capacity: number

  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.floor(capacity))
  }

  get size(): number {
    return this.length
  }

  push(samples: Float32Array): void {
    if (!samples || samples.length === 0) return
    // 复制：调用方（AudioProcess 回调）会复用同一个 Float32Array
    this.chunks.push(new Float32Array(samples))
    this.length += samples.length
    this.trim()
  }

  /** 只看最近 count 个样本（不消费） */
  peekLast(count: number): Float32Array {
    const take = Math.min(this.length, Math.max(0, Math.floor(count)))
    const out = new Float32Array(take)
    let offset = take
    for (let index = this.chunks.length - 1; index >= 0 && offset > 0; index--) {
      const chunk = this.chunks[index]
      const used = Math.min(chunk.length, offset)
      out.set(chunk.subarray(chunk.length - used), offset - used)
      offset -= used
    }
    return out
  }

  /** 取走最近 count 个样本（消费掉，避免重复并入下一段） */
  takeLast(count: number): Float32Array {
    const take = Math.min(this.length, Math.max(0, Math.floor(count)))
    if (take === 0) return new Float32Array(0)
    const out = this.peekLast(take)
    let remove = take
    while (remove > 0 && this.chunks.length > 0) {
      const chunk = this.chunks[this.chunks.length - 1]
      if (chunk.length <= remove) {
        remove -= chunk.length
        this.chunks.pop()
      } else {
        this.chunks[this.chunks.length - 1] = chunk.subarray(0, chunk.length - remove)
        remove = 0
      }
    }
    this.length -= take
    return out
  }

  clear(): void {
    this.chunks = []
    this.length = 0
  }

  private trim(): void {
    let overflow = this.length - this.capacity
    while (overflow > 0 && this.chunks.length > 0) {
      const chunk = this.chunks[0]
      if (chunk.length <= overflow) {
        overflow -= chunk.length
        this.length -= chunk.length
        this.chunks.shift()
      } else {
        this.chunks[0] = chunk.subarray(overflow)
        this.length -= overflow
        overflow = 0
      }
    }
  }
}

/** 多段 Float32 顺序拼接 */
export function concatSamples(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * 块平均降采样到 16k。不做高阶滤波（ASR 前端本身有带限），
 * 但必须按块平均而不是直接抽取，否则高频混叠会明显伤识别率。
 */
export function downsampleTo16k(samples: Float32Array, sampleRate: number): Float32Array {
  const target = 16_000
  if (!samples.length) return new Float32Array(0)
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return new Float32Array(0)
  const ratio = sampleRate / target
  if (ratio <= 1) return new Float32Array(samples)
  const outLength = Math.floor(samples.length / ratio)
  const out = new Float32Array(outLength)
  for (let index = 0; index < outLength; index++) {
    const start = Math.floor(index * ratio)
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio))
    let sum = 0
    const count = Math.max(1, end - start)
    for (let cursor = start; cursor < end; cursor++) sum += samples[cursor]
    out[index] = sum / count
  }
  return out
}

/** Float32(-1..1) → 16-bit 单声道 WAV（ArrayBuffer） */
export function encodeWav16k(samples: Float32Array, sampleRate = 16_000): ArrayBuffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index++) {
      view.setUint8(offset + index, text.charCodeAt(index))
    }
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let index = 0; index < samples.length; index++) {
    const clamped = Math.max(-1, Math.min(1, samples[index]))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += bytesPerSample
  }
  return buffer
}
