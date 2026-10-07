import type { TTSResult } from '../global'

export function detectAudioBytes(bytes: Uint8Array): 'wav' | 'mp3' {
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
      bytes[8] === 87 && bytes[9] === 65 && bytes[10] === 86 && bytes[11] === 69) return 'wav'
  if (bytes.length >= 3 && ((bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) ||
      (bytes[0] === 255 && (bytes[1] & 224) === 224))) return 'mp3'
  throw new Error('音频数据为空或不是有效的 MP3/WAV')
}

/** Byte IPC avoids base64. Legacy results decode exactly once. */
export function decodeTtsAudio(result: Pick<TTSResult, 'audio' | 'audioBytes' | 'audioFormat'>) {
  let bytes: Uint8Array
  if (result.audioBytes) bytes = result.audioBytes
  else {
    if (!result.audio) throw new Error('音频数据为空')
    try {
      const binary = atob(result.audio.replace(/^data:audio\/[^;]+;base64,/i, ''))
      bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    } catch (error) { throw new Error('音频 base64 数据无效', { cause: error }) }
  }
  return { bytes, kind: detectAudioBytes(bytes) }
}

export function createTtsAudioBlob(result: Pick<TTSResult, 'audio' | 'audioBytes' | 'audioFormat'>): Blob {
  const { bytes, kind } = decodeTtsAudio(result)
  // Electron structured clone returns ArrayBuffer-backed views. Preserve byteOffset.
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: kind === 'wav' ? 'audio/wav' : 'audio/mp3' })
}

export function detectAudioKind(base64: string): 'wav' | 'mp3' {
  return decodeTtsAudio({ audio: base64 }).kind
}
