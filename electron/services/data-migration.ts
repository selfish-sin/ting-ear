import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'fs'
import { isAbsolute, join, relative, resolve } from 'path'

/**
 * 数据目录迁移：先预检，再复制到暂存目录，校验后逐项就位。
 * 原则：不覆盖目标已有文件、不让自己成为自己的子目录、失败时源目录保持完整。
 */

/** child 是否位于 parent 之内（含相等） */
export function isInsideDir(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export interface MigrationPlan {
  safe: boolean
  /** 目标目录里已存在、会被本次迁移覆盖的相对路径 */
  conflicts: string[]
  error?: string
}

/** 递归收集「源里存在、目标里也存在」的相对路径 */
export function collectMigrationConflicts(sourceDir: string, targetDir: string): string[] {
  const conflicts: string[] = []
  const walk = (rel: string): void => {
    const srcDir = rel ? join(sourceDir, rel) : sourceDir
    for (const name of readdirSync(srcDir)) {
      // 上一次迁移中断留下的暂存目录不算用户数据
      if (rel === '' && name.startsWith('.tingear-migrating-')) continue
      const childRel = rel ? join(rel, name) : name
      const srcPath = join(sourceDir, childRel)
      const targetPath = join(targetDir, childRel)
      const stat = statSync(srcPath)
      if (stat.isDirectory()) {
        if (existsSync(targetPath)) conflicts.push(`${childRel}（目录）`)
        walk(childRel)
      } else if (existsSync(targetPath)) {
        conflicts.push(childRel)
      }
    }
  }
  if (existsSync(sourceDir) && existsSync(targetDir)) walk('')
  return conflicts
}

/** 迁移预检：路径包含关系 + 全部数据冲突，任一不满足即拒绝 */
export function checkMigrationPlan(sourceDir: string, targetDir: string): MigrationPlan {
  const source = resolve(sourceDir)
  const target = resolve(targetDir)
  if (source === target) {
    return { safe: false, conflicts: [], error: '新旧路径相同，无需迁移' }
  }
  if (isInsideDir(source, target)) {
    return {
      safe: false,
      conflicts: [],
      error: '目标目录位于当前数据目录之内，迁移会边复制边生成新文件，已拒绝'
    }
  }
  if (isInsideDir(target, source)) {
    return {
      safe: false,
      conflicts: [],
      error: '目标目录包含当前数据目录，会把数据复制到自身，已拒绝'
    }
  }
  const conflicts = collectMigrationConflicts(source, target)
  if (conflicts.length > 0) {
    return {
      safe: false,
      conflicts,
      error: `目标目录已有同名数据，为避免覆盖已拒绝迁移：${conflicts.slice(0, 3).join('、')}${
        conflicts.length > 3 ? ` 等 ${conflicts.length} 项` : ''
      }`
    }
  }
  return { safe: true, conflicts: [] }
}

export interface MigrationResult {
  success: boolean
  migrated: boolean
  /** 已经落到目标目录的条目数（失败时用于说明部分迁移） */
  moved?: number
  conflicts?: string[]
  error?: string
}

function copyDirRecursive(src: string, dest: string): void {
  if (!existsSync(dest)) mkdirSync(dest, { recursive: true })
  for (const name of readdirSync(src)) {
    const srcPath = join(src, name)
    const destPath = join(dest, name)
    if (statSync(srcPath).isDirectory()) copyDirRecursive(srcPath, destPath)
    else copyFileSync(srcPath, destPath)
  }
}

/**
 * 执行迁移。复制不删源，所以失败后源目录始终可用；
 * 只有全部条目都复制并校验通过，才逐项挪到目标目录。
 */
export function migrateDataDir(sourceDir: string, targetDir: string): MigrationResult {
  const source = resolve(sourceDir)
  const target = resolve(targetDir)
  const plan = checkMigrationPlan(source, target)
  if (!plan.safe) {
    if (source === target) return { success: true, migrated: false, error: plan.error }
    return { success: false, migrated: false, conflicts: plan.conflicts, error: plan.error }
  }

  // 首次安装还没建数据目录：目标建好即算完成，不必报错
  if (!existsSync(source)) {
    mkdirSync(target, { recursive: true })
    return { success: true, migrated: false, moved: 0 }
  }

  const items = readdirSync(source)
  if (items.length === 0) {
    mkdirSync(target, { recursive: true })
    return { success: true, migrated: false, moved: 0 }
  }

  const staging = join(target, `.tingear-migrating-${Date.now()}`)
  let moved = 0
  try {
    mkdirSync(staging, { recursive: true })
    for (const name of items) {
      const srcPath = join(source, name)
      const stagedPath = join(staging, name)
      if (statSync(srcPath).isDirectory()) copyDirRecursive(srcPath, stagedPath)
      else {
        copyFileSync(srcPath, stagedPath)
      }
      // 校验：暂存区必须出现这一项，否则整批不落地
      if (!existsSync(stagedPath)) throw new Error(`迁移校验失败：缺少 ${name}`)
    }
    for (const name of items) {
      renameSync(join(staging, name), join(target, name))
      moved += 1
    }
    rmSync(staging, { recursive: true, force: true })
    return { success: true, migrated: true, moved }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    return {
      success: false,
      migrated: false,
      moved,
      error: moved > 0
        ? `迁移中断：${moved}/${items.length} 项已复制到目标目录，其余未迁移，原目录数据未改动。${String(error)}`
        : `迁移失败，原目录数据未改动：${String(error)}`
    }
  }
}
