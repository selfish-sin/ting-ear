import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ATLAS_CACHE_VERSION, normalizeAtlasFile } from './atlas-types'
import type { AtlasFile } from './atlas-types'

/** 与 outlines/ 同级；bookId 文件名白名单与 outline-repository 保持一致 */
function safeBookPath(dataDir: string, bookId: string): string {
  const safeId = bookId.replace(/[^a-zA-Z0-9._-]/g, '_')
  return join(dataDir, 'atlas', `${safeId}.json`)
}

/**
 * `atlas/<bookId>.json` 读写。
 * - 读：任何异常都当作「没有索引」，不覆盖原文件（避免一次 JSON 坏了把用户数据清空）；
 * - 写：tmp → rename 原子写；
 * - 不做 .bak：索引可从正文重建，不值得每次写都复制一份。
 */
export class AtlasRepository {
  constructor(private readonly getDataDir: () => string) {}

  load(bookId: string): AtlasFile | null {
    const path = safeBookPath(this.getDataDir(), bookId)
    if (!existsSync(path)) return null
    try {
      const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'))
      return normalizeAtlasFile(raw, bookId)
    } catch {
      return null
    }
  }

  save(atlas: AtlasFile): void {
    const dir = join(this.getDataDir(), 'atlas')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const path = safeBookPath(this.getDataDir(), atlas.bookId)
    const tmp = `${path}.${randomUUID()}.tmp`
    try {
      writeFileSync(
        tmp,
        JSON.stringify({ ...atlas, version: ATLAS_CACHE_VERSION }, null, 2),
        'utf-8'
      )
      renameSync(tmp, path)
    } finally {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    }
  }

  deleteBook(bookId: string): void {
    const path = safeBookPath(this.getDataDir(), bookId)
    if (existsSync(path)) rmSync(path, { force: true })
  }
}
