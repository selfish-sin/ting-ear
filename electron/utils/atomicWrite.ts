import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname } from 'path'

export interface AtomicWriteOptions {
  /** 替换目标前把现有文件复制为 `<file>.bak`；复制失败则不替换目标 */
  backup?: boolean
  /** 使用同目录唯一临时文件名（并发写同一目标时避免互相踩 tmp） */
  uniqueTmp?: boolean
}

/**
 * 原子写盘：先写同目录 .tmp 再 rename，避免断电截断目标文件。
 * 默认行为与旧实现一致（固定 `<file>.tmp`、无备份）；传 options 时启用增强能力。
 */
export function atomicWriteFile(
  filePath: string,
  payload: string,
  encoding: BufferEncoding = 'utf-8',
  options?: AtomicWriteOptions
): void {
  const dir = dirname(filePath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  const tmpPath = options?.uniqueTmp ? `${filePath}.${randomUUID()}.tmp` : `${filePath}.tmp`
  writeFileSync(tmpPath, payload, encoding)
  try {
    if (options?.backup && existsSync(filePath)) {
      copyFileSync(filePath, `${filePath}.bak`)
    }
    renameSync(tmpPath, filePath)
  } finally {
    if (existsSync(tmpPath)) rmSync(tmpPath, { force: true })
  }
}
