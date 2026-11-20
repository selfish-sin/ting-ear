import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { DreamRunRecord } from '../../../src/global'
import { atomicWriteFile } from '../../utils/atomicWrite'

export interface DreamFile {
  schemaVersion: 1
  revision: number
  updatedAt: string
  lastRun?: DreamRunRecord
  runs: DreamRunRecord[]
  /** 最近一次全库维护的本地日期 YYYY-MM-DD */
  lastDailyAt?: string
}

export type DreamLoadResult =
  | { ok: true; file: DreamFile; warning?: string }
  | { ok: false; error: string; code: 'storage_error' | 'future_version' }

type DreamLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

const SCHEMA_VERSION = 1
const RUN_KEEP = 30

function emptyFile(): DreamFile {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    updatedAt: new Date().toISOString(),
    runs: []
  }
}

/** 梦境记录：lastRun + 最近 30 次运行 + 每日维护日期；原子写、损坏隔离、未来版本只读 */
export class MemoryDreamStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly getDataDir: () => string,
    private readonly log: DreamLog = () => undefined
  ) {}

  getFilePath(): string {
    return join(this.getDataDir(), 'memory', 'dreams.json')
  }

  async load(): Promise<DreamLoadResult> {
    return this.read()
  }

  async appendRun(record: DreamRunRecord): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, error: loaded.error }
      const runs = [...loaded.file.runs, record].slice(-RUN_KEEP)
      return this.write({
        ...loaded.file,
        lastRun: record,
        runs,
        updatedAt: new Date().toISOString()
      })
    })
  }

  async markDaily(dateKey: string): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(async () => {
      const loaded = this.read()
      if (!loaded.ok) return { ok: false, error: loaded.error }
      return this.write({
        ...loaded.file,
        lastDailyAt: dateKey,
        updatedAt: new Date().toISOString()
      })
    })
  }

  private read(): DreamLoadResult {
    const filePath = this.getFilePath()
    if (!existsSync(filePath)) return { ok: true, file: emptyFile() }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf-8'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const corruptPath = `${filePath}.corrupt`
      try {
        renameSync(filePath, corruptPath)
      } catch {
        // 隔离失败不阻断，下轮写入覆盖
      }
      this.log('warn', '梦境记录损坏，已隔离并重建', `${message} -> ${corruptPath}`)
      return { ok: true, file: emptyFile(), warning: `梦境记录损坏，已隔离重建：${message}` }
    }
    const record = parsed as Partial<DreamFile> | null
    if (!record || typeof record !== 'object') {
      return { ok: true, file: emptyFile(), warning: '梦境记录结构无效，已重建' }
    }
    if (record.schemaVersion !== SCHEMA_VERSION) {
      return {
        ok: false,
        code: 'future_version',
        error: `梦境记录版本不支持：${String(record.schemaVersion)}`
      }
    }
    return {
      ok: true,
      file: {
        schemaVersion: SCHEMA_VERSION,
        revision: typeof record.revision === 'number' ? record.revision : 0,
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
        lastRun: record.lastRun,
        runs: Array.isArray(record.runs) ? (record.runs as DreamRunRecord[]) : [],
        lastDailyAt: typeof record.lastDailyAt === 'string' ? record.lastDailyAt : undefined
      }
    }
  }

  private write(file: DreamFile): { ok: boolean; error?: string } {
    try {
      atomicWriteFile(
        this.getFilePath(),
        JSON.stringify({ ...file, revision: file.revision + 1 }, null, 2),
        'utf-8',
        { backup: true, uniqueTmp: true }
      )
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log('error', '写入梦境记录失败', message)
      return { ok: false, error: message }
    }
  }

  private exclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }
}
