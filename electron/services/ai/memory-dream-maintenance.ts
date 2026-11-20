import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { MemoryClaim } from '../../../src/global'
import type { MemoryStore } from './memory-store'

type DreamLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

export interface DreamMaintenanceDeps {
  getDataDir: () => string
  memoryStore: MemoryStore
  log: DreamLog
  now?: () => Date
}

const LOW_CONFIDENCE = 0.35
const STALE_DAYS = 60
const DAY_MS = 24 * 60 * 60 * 1000

function normalize(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase()
}

/**
 * 每日全库维护（确定性、无模型）：
 * - 同 kind + 同文本的 active 重复项保留最早，其余标 needs_review；
 * - 低置信且 60 天未更新的 active 项标 needs_review；
 * - 永不物理删除、不改 userEdited 文本。
 */
export async function runDreamMaintenance(
  deps: DreamMaintenanceDeps
): Promise<{ changed: number; failed: number }> {
  const dir = join(deps.getDataDir(), 'memory')
  if (!existsSync(dir)) return { changed: 0, failed: 0 }
  const now = deps.now ? deps.now() : new Date()
  const files = readdirSync(dir).filter(
    (name) => name.endsWith('.json') && name !== 'pending.json' && name !== 'dreams.json'
  )
  let changed = 0
  let failed = 0
  for (const name of files) {
    const bookId = name === 'global.json' ? null : name.slice(0, -'.json'.length)
    const result = await deps.memoryStore.mutate(bookId, (file) => {
      const claims = file.claims.map((claim) => ({ ...claim }))
      let touched = 0
      const groups = new Map<string, MemoryClaim[]>()
      for (const claim of claims) {
        if (claim.status !== 'active' || claim.userEdited) continue
        const key = `${claim.kind}:${normalize(claim.text)}`
        const group = groups.get(key)
        if (group) group.push(claim)
        else groups.set(key, [claim])
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue
        const ordered = [...group].sort((a, b) => {
          const left = Date.parse(a.createdAt)
          const right = Date.parse(b.createdAt)
          if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right
          return group.indexOf(a) - group.indexOf(b)
        })
        for (const duplicate of ordered.slice(1)) {
          duplicate.status = 'needs_review'
          duplicate.updatedAt = now.toISOString()
          touched += 1
        }
      }
      for (const claim of claims) {
        if (claim.status !== 'active' || claim.userEdited) continue
        const updated = Date.parse(claim.updatedAt)
        const stale = Number.isFinite(updated) && now.getTime() - updated > STALE_DAYS * DAY_MS
        if (claim.confidence < LOW_CONFIDENCE && stale) {
          claim.status = 'needs_review'
          claim.updatedAt = now.toISOString()
          touched += 1
        }
      }
      if (touched === 0) return { file, applied: 0, skipWrite: true }
      return { file: { ...file, claims }, applied: touched }
    })
    if (result.ok) {
      changed += result.applied
    } else {
      failed += 1
      deps.log('warn', '全库记忆维护失败', `${name}: ${result.error}`)
    }
  }
  return { changed, failed }
}
