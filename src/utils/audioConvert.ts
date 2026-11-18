/**
 * 渲染层音频格式兜底：webm/opus → 16k 单声道 WAV。
 * 用于 ASR 引擎不接受 webm 时重试一次；不引入 ffmpeg / 编码依赖。
 */

export const ASR_SAMPLE_RATE = 16_000

/** Float32 单声道 [-1,1] → 16-bit PCM WAV */
export function encodeWavMonoPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataSize = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let index = 0; index < samples.length; index++) {
    const clamped = Math.max(-1, Math.min(1, samples[index]))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }
  return buffer
}

/**
 * 把 webm/opus Blob 解码并重采样为 16k 单声道 WAV。
 * 失败时抛错，由调用方转为用户可见错误。
 */
export async function blobToWav16k(blob: Blob): Promise<ArrayBuffer> {
  const raw = await blob.arrayBuffer()
  const decodeContext = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await decodeContext.decodeAudioData(raw.slice(0))
  } finally {
    void decodeContext.close().catch(() => undefined)
  }
  const length = Math.max(1, Math.ceil(decoded.duration * ASR_SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, length, ASR_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  return encodeWavMonoPcm16(rendered.getChannelData(0), ASR_SAMPLE_RATE)
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index++) {
    view.setUint8(offset + index, text.charCodeAt(index))
  }
}
