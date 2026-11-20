import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { WikiSyncFile } from '../../../src/global'
import { atomicWriteFile } from '../../utils/atomicWrite'

export interface WikiSyncLoadResult {
  file: WikiSyncFile
  warning?: string
  readOnly?: boolean
}

type WikiLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

function emptySyncFile(projectRoot = ''): WikiSyncFile {
  return { schemaVersion: 1, projectRoot, books: {} }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * wiki-sync.json 读写：原子写 + .bak、损坏隔离、未来版本只读、单文件串行。
 */
export class WikiSyncStore {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private getDataDir: () => string,
    private log: WikiLog
  ) {}

  getPath(): string {
    return join(this.getDataDir(), 'wiki-sync.json')
  }

  load(projectRoot = ''): WikiSyncLoadResult {
    const file = this.getPath()
    if (!existsSync(file)) return { file: emptySyncFile(projectRoot) }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(file, 'utf-8'))
    } catch (error) {
      this.log('warn', '同步账本损坏，已隔离并以空账本继续', String(error))
      try {
        renameSync(file, `${file}.corrupt-${Date.now()}.bak`)
      } catch {
        // 隔离失败不阻塞；下次读取会再次提示
      }
      return { file: emptySyncFile(projectRoot), warning: '同步记录已损坏，已备份并重新开始统计' }
    }
    if (!isPlainObject(parsed)) {
      try {
        renameSync(file, `${file}.corrupt-${Date.now()}.bak`)
      } catch {
        // ignore
      }
      return { file: emptySyncFile(projectRoot), warning: '同步记录格式无效，已备份并重新开始统计' }
    }
    const version = Number(parsed.schemaVersion)
    if (!Number.isFinite(version) || version < 1) {
      return { file: emptySyncFile(projectRoot), warning: '同步记录缺少版本号，已按空账本处理' }
    }
    if (version > 1) {
      return {
        file: emptySyncFile(projectRoot),
        readOnly: true,
        warning: '同步记录来自更高版本，已停止写入（不影响书源导出）'
      }
    }
    const books = isPlainObject(parsed.books) ? (parsed.books as WikiSyncFile['books']) : {}
    return {
      file: {
        schemaVersion: 1,
        projectRoot: typeof parsed.projectRoot === 'string' ? parsed.projectRoot : projectRoot,
        books
      }
    }
  }

  /** 串行更新账本；mutator 直接改传入对象 */
  async update(
    projectRoot: string,
    mutator: (file: WikiSyncFile) => void
  ): Promise<WikiSyncLoadResult> {
    const run = this.queue.then(() => {
      const loaded = this.load(projectRoot)
      if (loaded.readOnly) return loaded
      const file = loaded.file
      file.projectRoot = projectRoot || file.projectRoot
      mutator(file)
      atomicWriteFile(this.getPath(), JSON.stringify(file, null, 2), 'utf-8', {
        backup: true,
        uniqueTmp: true
      })
      return { file }
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}
