/**
 * 数据目录迁移：不覆盖目标已有文件、拒绝目录包含关系、暂存校验后就位。
 * Run: npx tsx tests/dataMigration.test.ts
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  checkMigrationPlan,
  collectMigrationConflicts,
  isInsideDir,
  migrateDataDir
} from '../electron/services/data-migration'

console.log('\nData dir migration')

function seedSource(root: string): string {
  const src = join(root, 'source')
  mkdirSync(join(src, 'library', 'books'), { recursive: true })
  mkdirSync(join(src, 'memory'), { recursive: true })
  mkdirSync(join(src, 'transcripts', 'book-1'), { recursive: true })
  writeFileSync(join(src, 'history.json'), '[{"id":"src-hist"}]', 'utf-8')
  writeFileSync(join(src, 'books.json'), '[]', 'utf-8')
  writeFileSync(join(src, 'library', 'books', 'book-1.json'), '{"id":"book-1"}', 'utf-8')
  writeFileSync(join(src, 'memory', 'profile.json'), '{"claims":[]}', 'utf-8')
  writeFileSync(join(src, 'transcripts', 'book-1', 's1.json'), '{"segments":[]}', 'utf-8')
  return src
}

async function run(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'tingear-migrate-'))
  try {
    // === 路径包含关系 ===
    assert.equal(isInsideDir(join(root, 'a'), join(root, 'a', 'b')), true)
    assert.equal(isInsideDir(join(root, 'a'), join(root, 'a')), true)
    assert.equal(isInsideDir(join(root, 'a'), join(root, 'ab')), false)
    console.log('  ok isInsideDir does not confuse sibling prefixes')

    const src = seedSource(root)
    const insideTarget = join(src, 'nested')
    const insidePlan = checkMigrationPlan(src, insideTarget)
    assert.equal(insidePlan.safe, false)
    assert.match(insidePlan.error ?? '', /之内/)
    assert.equal(migrateDataDir(src, insideTarget).success, false)
    assert.equal(existsSync(insideTarget), false, '被拒绝时不应创建目标目录')
    console.log('  ok a target inside the source dir is rejected before copying')

    const parentTarget = join(root)
    const parentPlan = checkMigrationPlan(src, parentTarget)
    assert.equal(parentPlan.safe, false, '目标是源的父目录同样会自我复制')
    console.log('  ok a target that contains the source dir is rejected')

    // === 新旧相同 ===
    const same = migrateDataDir(src, src)
    assert.equal(same.success, true)
    assert.equal(same.migrated, false)
    console.log('  ok same path is a no-op')

    // === 空目标：成功迁移，源目录保持完整 ===
    const freshTarget = join(root, 'fresh-target')
    mkdirSync(freshTarget, { recursive: true })
    const okResult = migrateDataDir(src, freshTarget)
    assert.equal(okResult.success, true)
    assert.equal(okResult.migrated, true)
    assert.equal(okResult.moved, readdirSync(src).length)
    assert.equal(
      readFileSync(join(freshTarget, 'library', 'books', 'book-1.json'), 'utf-8'),
      '{"id":"book-1"}'
    )
    assert.equal(existsSync(join(freshTarget, 'transcripts', 'book-1', 's1.json')), true)
    assert.equal(existsSync(join(src, 'history.json')), true, '复制不删源，失败可回退')
    assert.equal(
      readdirSync(freshTarget).some((name) => name.startsWith('.tingear-migrating-')),
      false,
      '成功后不残留暂存目录'
    )
    console.log('  ok an empty target receives every item and no staging dir is left behind')

    // === 冲突目标：拒绝覆盖，目标原内容不变 ===
    const conflictTarget = join(root, 'conflict-target')
    mkdirSync(join(conflictTarget, 'library', 'books'), { recursive: true })
    // 目标已有同名目录也算冲突：默认要求空目标，不做隐式合并
    mkdirSync(join(conflictTarget, 'memory'), { recursive: true })
    writeFileSync(join(conflictTarget, 'history.json'), '[{"id":"target-hist"}]', 'utf-8')
    writeFileSync(join(conflictTarget, 'library', 'books', 'book-1.json'), '{"id":"old"}', 'utf-8')

    const conflicts = collectMigrationConflicts(src, conflictTarget)
    assert.equal(conflicts.includes('history.json'), true)
    assert.equal(conflicts.includes(join('library', 'books', 'book-1.json')), true)
    assert.equal(conflicts.includes('memory（目录）'), true)

    const blocked = migrateDataDir(src, conflictTarget)
    assert.equal(blocked.success, false)
    assert.ok((blocked.conflicts ?? []).length >= 3)
    assert.match(blocked.error ?? '', /避免覆盖/)
    assert.equal(
      readFileSync(join(conflictTarget, 'history.json'), 'utf-8'),
      '[{"id":"target-hist"}]',
      '目标的历史文件必须原封不动'
    )
    assert.equal(
      readFileSync(join(conflictTarget, 'library', 'books', 'book-1.json'), 'utf-8'),
      '{"id":"old"}'
    )
    console.log('  ok an existing target file blocks the migration instead of being overwritten')

    // === 只剩暂存残骸时不算冲突（上次中断后可以重试） ===
    const retryTarget = join(root, 'retry-target')
    mkdirSync(join(retryTarget, '.tingear-migrating-123'), { recursive: true })
    const retryPlan = checkMigrationPlan(src, retryTarget)
    assert.equal(retryPlan.safe, true)
    assert.deepEqual(retryPlan.conflicts, [])
    console.log('  ok leftover staging dirs do not block a retry')

    // memory/ 冲突同样被通用预检覆盖
    const memoryTarget = join(root, 'memory-target')
    mkdirSync(join(memoryTarget, 'memory'), { recursive: true })
    writeFileSync(join(memoryTarget, 'memory', 'profile.json'), '{"claims":[1]}', 'utf-8')
    const memoryPlan = checkMigrationPlan(src, memoryTarget)
    assert.equal(memoryPlan.safe, false)
    console.log('  ok memory file conflicts are covered by the generic precheck')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
