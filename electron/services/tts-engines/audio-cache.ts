import { readFile, mkdir, writeFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { detectAudioBytes } from '../../../src/utils/ttsAudio'

let logWarning = (message: string, error: unknown) => console.warn('[TTS cache]', message, error)
export function setAudioCacheLogger(logger: typeof logWarning): void { logWarning = logger }

export async function readCachedAudio(path: string): Promise<Uint8Array | null> {
  try {
    const bytes = await readFile(path)
    detectAudioBytes(bytes)
    return Uint8Array.from(bytes)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logWarning('音频缓存读取失败，将重新合成', error)
    return null
  }
}

/** Cache is optional; write failures must not discard successful synthesis. */
export async function writeCachedAudio(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temporary, bytes)
    await rename(temporary, path)
  } catch (error) {
    logWarning('音频缓存写入失败，本次音频仍可播放', error)
    try { await unlink(temporary) } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') logWarning('音频缓存临时文件清理失败', cleanupError)
    }
  }
}
