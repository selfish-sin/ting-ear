/**
 * TTS 合成结果 → 音频字节。
 * 内置引擎（Edge / HTTP）返回 `audioBytes`，只有旧路径才回 base64 `audio`；
 * 导出等消费方必须走这个出口，否则「合成成功但 audio 为空」会被当成失败。
 */
export interface TtsAudioLike {
  audioBytes?: Uint8Array | ArrayBuffer | null
  /** 旧版 base64 编码的 mp3/wav */
  audio?: string | null
}

export function audioResultToBuffer(result: TtsAudioLike | null | undefined): Buffer | null {
  if (!result) return null
  const bytes = result.audioBytes
  if (bytes) {
    if (bytes instanceof ArrayBuffer) return Buffer.from(new Uint8Array(bytes))
    if (bytes.byteLength > 0) return Buffer.from(bytes)
  }
  if (typeof result.audio === 'string' && result.audio.trim()) {
    const buf = Buffer.from(result.audio, 'base64')
    return buf.length > 0 ? buf : null
  }
  return null
}
