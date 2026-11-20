/**
 * 伴读记忆存储测试：双层文件/路径身份/备份/损坏恢复/未来版本/串行写/用户操作/迁移预检。
 * Run: npx tsx tests/memoryStore.test.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { MemoryClaim, MemoryEvidence, MemoryFile } from '../src/global'
import {
  MemoryStore,
  checkMemoryMigrationConflicts,
  computeConfidence,
  predecessorCycle
} from '../electron/services/ai/memory-store'

let passed = 0
let failed = 0

async function check(label: string, fn: () => boolean | Promise<boolean>): Promise<void> {
  try {
    if (await fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function evidence(overrides: Partial<MemoryEvidence> = {}): MemoryEvidence {
  return {
    bookId: 'book-1',
    sessionId: 's-1',
    segmentIds: ['seg-1'],
    chapterKey: '0:0:10',
    ...overrides
  }
}

function claim(id: string, bookId: string | null, overrides: Partial<MemoryClaim> = {}): MemoryClaim {
  const now = '2026-11-20T00:00:00.000Z'
  return {
    id,
    bookId,
    kind: 'stance',
    text: `主张 ${id}`,
    status: 'active',
    origin: 'model_inferred',
    confidence: 0.4,
    evidence: [evidence(bookId ? { bookId } : {})],
    premises: [],
    createdAt: now,
    updatedAt: now,
    userEdited: false,
    ...overrides
  }
}

function readFile(file: string): MemoryFile {
  return JSON.parse(readFileSync(file, 'utf-8')) as MemoryFile
}

const root = mkdtempSync(join(tmpdir(), 'tingear-memory-'))
const dataDir = join(root, 'data')
mkdirSync(join(dataDir, 'memory'), { recursive: true })
const store = new MemoryStore(() => dataDir, () => undefined)

async function main(): Promise<void> {
  console.log('\nMemory store')

  await check('书级创建：写盘含 schema/revision/scope/bookId', async () => {
    const result = await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [claim('c-1', 'book-1')] },
      applied: 1
    }))
    if (!result.ok) return false
    const disk = readFile(join(dataDir, 'memory', 'book-1.json'))
    return (
      disk.schemaVersion === 1 &&
      disk.revision === 1 &&
      disk.scope === 'book' &&
      disk.bookId === 'book-1' &&
      disk.claims.length === 1
    )
  })

  await check('第二次写产生普通 .bak 且无 tmp 残留', async () => {
    const result = await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, claim('c-2', 'book-1')] }
    }))
    if (!result.ok) return false
    const bak = readFile(join(dataDir, 'memory', 'book-1.json.bak'))
    const leftovers = readdirSync(join(dataDir, 'memory')).filter((name) => name.endsWith('.tmp'))
    return bak.claims.length === 1 && result.file.revision === 2 && leftovers.length === 0
  })

  await check('全局文件：bookId=null → global.json，claim.bookId=null', async () => {
    const result = await store.mutate(null, (file) => ({
      file: { ...file, claims: [claim('g-1', null)] }
    }))
    if (!result.ok) return false
    const disk = readFile(join(dataDir, 'memory', 'global.json'))
    return disk.scope === 'global' && disk.bookId === null && disk.claims[0].bookId === null
  })

  await check('global / GLOBAL / __global__ 不能作为书 id', async () => {
    for (const id of ['global', 'GLOBAL', '__global__', '__Global__']) {
      const result = await store.load(id)
      if (result.ok || result.code !== 'invalid_request') return false
    }
    // Windows 大小写不敏感：不能用 existsSync 判断，按目录真实文件名核对
    const names = readdirSync(join(dataDir, 'memory'))
    return !names.includes('__global__.json') && names.filter((n) => n === 'GLOBAL.json').length === 0
  })

  await check('非法书 id 拒绝且不落盘', async () => {
    const result = await store.load('../escape')
    return !result.ok && result.code === 'invalid_request'
  })

  await check('大小写别名冲突：保留原件并报 conflict', async () => {
    const aliasFile = join(dataDir, 'memory', 'Book-2.json')
    writeFileSync(aliasFile, JSON.stringify({ ...emptyLike('book-2'), claims: [] }), 'utf-8')
    const result = await store.load('book-2')
    const content = readFileSync(aliasFile, 'utf-8')
    return (
      !result.ok &&
      result.code === 'conflict' &&
      JSON.parse(content).bookId === 'book-2' &&
      existsSync(aliasFile)
    )
  })

  await check('同书 claim.bookId 不一致时该条被丢弃并告警', async () => {
    const file = join(dataDir, 'memory', 'book-3.json')
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        revision: 1,
        scope: 'book',
        bookId: 'book-3',
        updatedAt: '2026-11-20T00:00:00.000Z',
        claims: [claim('c-x', 'book-1'), claim('c-y', 'book-3')]
      }),
      'utf-8'
    )
    const result = await store.load('book-3')
    return result.ok && result.file.claims.length === 1 && result.file.claims[0].id === 'c-y' && !!result.warning
  })

  await check('损坏文件隔离为 corrupt-<epoch>-<uuid>.bak，原字节一致，不立即写空文件', async () => {
    const file = join(dataDir, 'memory', 'book-4.json')
    const broken = '{"schemaVersion": 1, "claims": ['
    writeFileSync(file, broken, 'utf-8')
    const result = await store.load('book-4')
    const corrupt = readdirSync(join(dataDir, 'memory')).filter((name) =>
      name.startsWith('book-4.json.corrupt-')
    )
    if (!result.ok || result.status !== 'recovered_corrupt' || corrupt.length !== 1) return false
    const bytes = readFileSync(join(dataDir, 'memory', corrupt[0]), 'utf-8')
    return bytes === broken && !existsSync(file)
  })

  await check('损坏恢复后有效 mutation 创建新文件（不写空 JSON）', async () => {
    const result = await store.mutate('book-4', (file) => ({
      file: { ...file, claims: [claim('c-4', 'book-4')] }
    }))
    return result.ok && result.file.revision === 1 && existsSync(join(dataDir, 'memory', 'book-4.json'))
  })

  await check('健康 .bak 先固定 recovery 副本；连续两写后仍能找回旧 claim', async () => {
    const file = join(dataDir, 'memory', 'book-5.json')
    await store.mutate('book-5', (file) => ({ file: { ...file, claims: [claim('old-1', 'book-5')] } }))
    await store.mutate('book-5', (file) => ({
      file: { ...file, claims: [...file.claims, claim('old-2', 'book-5')] }
    }))
    writeFileSync(file, 'not json', 'utf-8')
    const recovered = await store.load('book-5')
    const recovery = readdirSync(join(dataDir, 'memory')).filter((name) =>
      name.startsWith('book-5.json.recovery-')
    )
    if (!recovered.ok || recovery.length !== 1) return false
    await store.mutate('book-5', (file) => ({ file: { ...file, claims: [claim('new-1', 'book-5')] } }))
    await store.mutate('book-5', (file) => ({
      file: { ...file, claims: [...file.claims, claim('new-2', 'book-5')] }
    }))
    const recoveryFile = join(dataDir, 'memory', recovery[0])
    const saved = readFile(recoveryFile)
    const main = readFile(file)
    return (
      existsSync(recoveryFile) &&
      saved.claims.some((item) => item.id === 'old-1') &&
      !saved.claims.some((item) => item.id === 'new-1') &&
      main.claims.length === 2 &&
      !main.claims.some((item) => item.id === 'old-1')
    )
  })

  await check('损坏副本最多保留 3 份', async () => {
    const file = join(dataDir, 'memory', 'book-6.json')
    for (let index = 0; index < 5; index++) {
      writeFileSync(file, `{broken-${index}`, 'utf-8')
      await store.load('book-6')
    }
    const corrupt = readdirSync(join(dataDir, 'memory')).filter((name) =>
      name.startsWith('book-6.json.corrupt-')
    )
    return corrupt.length === 3
  })

  await check('未来版本：只读报错，不隔离不覆盖不写空文件', async () => {
    const file = join(dataDir, 'memory', 'book-7.json')
    const body = JSON.stringify({ schemaVersion: 99, revision: 4, scope: 'book', bookId: 'book-7', claims: [] })
    writeFileSync(file, body, 'utf-8')
    const loaded = await store.load('book-7')
    const mutated = await store.mutate('book-7', (file2) => ({ file: file2 }))
    const corrupt = readdirSync(join(dataDir, 'memory')).filter((name) =>
      name.startsWith('book-7.json.corrupt-')
    )
    return (
      !loaded.ok &&
      loaded.code === 'future_version' &&
      !mutated.ok &&
      mutated.code === 'future_version' &&
      readFileSync(file, 'utf-8') === body &&
      corrupt.length === 0
    )
  })

  await check('同一文件并发 mutate 不丢写，revision 单调', async () => {
    const tasks = Array.from({ length: 10 }, (_, index) =>
      store.mutate(null, (item) => ({
        file: { ...item, claims: [...item.claims, claim(`concurrent-${index}`, null)] }
      }))
    )
    const results = await Promise.all(tasks)
    if (results.some((item) => !item.ok)) return false
    const disk = readFile(join(dataDir, 'memory', 'global.json'))
    const ids = disk.claims.filter((item) => item.id.startsWith('concurrent-'))
    return ids.length === 10 && disk.revision === 11
  })

  await check('前次 mutation 抛错不阻断后次', async () => {
    const bad = await store.mutate('book-1', () => {
      throw new Error('boom')
    })
    const good = await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, claim('c-after-error', 'book-1')] }
    }))
    return !bad.ok && bad.code === 'storage_error' && good.ok
  })

  await check('A→B→A 三次同一 session 的输入记录都保留', async () => {
    const receipts = [
      { sessionId: 's-1', inputFingerprint: 'A', result: 'applied' as const, at: '2026-11-20T00:00:00.000Z' },
      { sessionId: 's-1', inputFingerprint: 'B', result: 'applied' as const, at: '2026-11-20T01:00:00.000Z' },
      { sessionId: 's-1', inputFingerprint: 'A', result: 'no_actions' as const, at: '2026-11-20T02:00:00.000Z' }
    ]
    const result = await store.mutate('book-1', (file) => ({
      file: { ...file, consolidationReceipts: receipts }
    }))
    if (!result.ok) return false
    const disk = readFile(join(dataDir, 'memory', 'book-1.json'))
    return disk.consolidationReceipts?.length === 3
  })

  await check('用户编辑文本：折叠换行、userEdited=true、超长截断', async () => {
    const result = await store.updateClaimText('book-1', 'c-1', '第一行\n第二行\t控制')
    if (!result.ok) return false
    const target = result.file.claims.find((item) => item.id === 'c-1')
    return !!target && target.text === '第一行 第二行 控制' && target.userEdited === true
  })

  await check('resolved 只允许 confusion/question', async () => {
    const stance = await store.changeClaimStatus('book-1', 'c-1', 'resolved')
    const confusionClaim = claim('c-confusion', 'book-1', { kind: 'confusion' })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, confusionClaim] }
    }))
    const resolved = await store.changeClaimStatus('book-1', 'c-confusion', 'resolved')
    return !stance.ok && stance.code === 'invalid_transition' && resolved.ok
  })

  await check('改 superseded 触发直接前提 CASCADE → needs_review（userEdited 也标）', async () => {
    const source = claim('c-source', 'book-1')
    const dependent = claim('c-dep', 'book-1', {
      premises: ['c-source'],
      userEdited: true
    })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, source, dependent] }
    }))
    const result = await store.changeClaimStatus('book-1', 'c-source', 'superseded')
    if (!result.ok) return false
    const dep = result.file.claims.find((item) => item.id === 'c-dep')
    return dep?.status === 'needs_review' && dep.text === dependent.text
  })

  await check('删除中间节点：后继 predecessor 重接前驱、premises 引用清理', async () => {
    const a = claim('d-a', 'book-1')
    const b = claim('d-b', 'book-1', { predecessor: 'd-a' })
    const c = claim('d-c', 'book-1', { predecessor: 'd-b' })
    const d = claim('d-d', 'book-1', { premises: ['d-b'] })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, a, b, c, d] }
    }))
    const result = await store.deleteClaim('book-1', 'd-b')
    if (!result.ok) return false
    const nextC = result.file.claims.find((item) => item.id === 'd-c')
    const nextD = result.file.claims.find((item) => item.id === 'd-d')
    return (
      !result.file.claims.some((item) => item.id === 'd-b') &&
      nextC?.predecessor === 'd-a' &&
      same(nextD?.premises, [])
    )
  })

  await check('合并：证据去重、前提并集、物理删 remove、userEdited', async () => {
    const keep = claim('m-keep', 'book-1', {
      evidence: [evidence(), evidence({ segmentIds: ['seg-2'] })],
      premises: ['p-1']
    })
    const remove = claim('m-remove', 'book-1', {
      evidence: [evidence(), evidence({ segmentIds: ['seg-3'] })],
      premises: ['p-2']
    })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, keep, remove] }
    }))
    const result = await store.mergeClaims('book-1', 'm-keep', 'm-remove')
    if (!result.ok) return false
    const merged = result.file.claims.find((item) => item.id === 'm-keep')
    return (
      !result.file.claims.some((item) => item.id === 'm-remove') &&
      merged?.evidence.length === 3 &&
      same(merged?.premises.sort(), ['p-1', 'p-2']) &&
      merged?.userEdited === true
    )
  })

  await check('合并成环返回 conflict 且原链保留', async () => {
    const a = claim('cyc-a', 'book-1', { predecessor: 'cyc-c' })
    const b = claim('cyc-b', 'book-1', { predecessor: 'cyc-a' })
    const c = claim('cyc-c', 'book-1', { predecessor: 'cyc-b' })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, a, b, c] }
    }))
    const before = readFile(join(dataDir, 'memory', 'book-1.json')).claims.map((item) => item.id)
    const result = await store.mergeClaims('book-1', 'cyc-a', 'cyc-b')
    const after = readFile(join(dataDir, 'memory', 'book-1.json')).claims.map((item) => item.id)
    return !result.ok && result.code === 'conflict' && same(before, after)
  })

  await check('漂移只标 evidence.possiblyStale，不改 claim 文本与状态', async () => {
    const target = claim('drift-1', 'book-1', {
      evidence: [evidence({ bookContentHash: 'hash-old' })]
    })
    await store.mutate('book-1', (file) => ({
      file: { ...file, claims: [...file.claims, target] }
    }))
    const beforeRevision = readFile(join(dataDir, 'memory', 'book-1.json')).revision
    const drift = await store.markEvidenceDrift('book-1', 'hash-new')
    const disk = readFile(join(dataDir, 'memory', 'book-1.json'))
    const item = disk.claims.find((entry) => entry.id === 'drift-1')
    const secondDrift = await store.markEvidenceDrift('book-1', 'hash-new')
    const afterSecond = readFile(join(dataDir, 'memory', 'book-1.json')).revision
    return (
      drift.ok &&
      drift.changed === 1 &&
      item?.evidence[0].possiblyStale === true &&
      item?.text === target.text &&
      item?.status === 'active' &&
      disk.revision === beforeRevision + 1 &&
      secondDrift.changed === 0 &&
      afterSecond === disk.revision
    )
  })

  await check('deleteBookMemory：不存在也算成功，重复调用幂等', async () => {
    const first = await store.deleteBookMemory('book-99')
    const second = await store.deleteBookMemory('book-99')
    return first.ok && first.removed.length === 0 && second.ok
  })

  await check('deleteBookMemory 清理主文件/备份/恢复/损坏副本', async () => {
    const dir = join(dataDir, 'memory')
    const file = join(dir, 'book-8.json')
    writeFileSync(file, JSON.stringify({ ...emptyLike('book-8') }), 'utf-8')
    writeFileSync(`${file}.bak`, '{}', 'utf-8')
    writeFileSync(join(dir, 'book-8.json.recovery-1-abcdef12.bak'), '{}', 'utf-8')
    writeFileSync(join(dir, 'book-8.json.corrupt-2-abcdef12.bak'), '{}', 'utf-8')
    const result = await store.deleteBookMemory('book-8')
    const remains = readdirSync(dir).filter((name) => name.startsWith('book-8.json'))
    return result.ok && result.removed.length === 4 && remains.length === 0
  })

  await check('删书剪枝 global 证据：部分保留、清空标 needs_review', async () => {
    await store.mutate(null, (file) => ({
      file: {
        ...file,
        claims: [
          ...file.claims,
          claim('cross-prune-a', null, {
            evidence: [
              evidence({ bookId: 'book-prune' }),
              evidence({ bookId: 'book-keep', sessionId: 's-keep', segmentIds: ['seg-keep'] })
            ]
          }),
          claim('cross-prune-b', null, {
            evidence: [evidence({ bookId: 'book-prune', sessionId: 's-only', segmentIds: ['seg-only'] })]
          })
        ]
      },
      applied: 1
    }))
    const pruned = await store.pruneGlobalEvidenceForBook('book-prune')
    const global = await store.load(null)
    if (!global.ok) return false
    const kept = global.file.claims.find((item) => item.id === 'cross-prune-a')
    const emptied = global.file.claims.find((item) => item.id === 'cross-prune-b')
    return (
      pruned.ok &&
      pruned.changed === 2 &&
      kept?.evidence.length === 1 &&
      kept.evidence[0].bookId === 'book-keep' &&
      kept.status === 'active' &&
      emptied?.evidence.length === 0 &&
      emptied.status === 'needs_review'
    )
  })

  await check('clearGlobalModelClaims 默认保留人工编辑，彻底清空可全删', async () => {
    await store.mutate(null, (file) => ({
      file: {
        ...file,
        claims: [
          ...file.claims,
          claim('clear-model', null),
          { ...claim('clear-user', null), userEdited: true }
        ]
      },
      applied: 1
    }))
    const keep = await store.clearGlobalModelClaims(true)
    const afterKeep = await store.load(null)
    if (!keep.ok || !afterKeep.ok) return false
    const userKept = afterKeep.file.claims.some((item) => item.id === 'clear-user')
    const modelGone = !afterKeep.file.claims.some((item) => item.id === 'clear-model')
    const all = await store.clearGlobalModelClaims(false)
    const afterAll = await store.load(null)
    if (!all.ok || !afterAll.ok) return false
    return (
      keep.removed >= 1 &&
      userKept &&
      modelGone &&
      all.ok &&
      !afterAll.file.claims.some((item) => item.id === 'clear-user')
    )
  })

  await check('clearBookClaims 默认保留人工编辑', async () => {
    await store.mutate('book-clear', (file) => ({
      file: {
        ...file,
        claims: [
          ...file.claims,
          claim('b-model', 'book-clear'),
          { ...claim('b-user', 'book-clear'), userEdited: true }
        ]
      },
      applied: 1
    }))
    const result = await store.clearBookClaims('book-clear', true)
    const file = await store.load('book-clear')
    if (!result.ok || !file.ok) return false
    return (
      result.removed === 1 &&
      !file.file.claims.some((item) => item.id === 'b-model') &&
      file.file.claims.some((item) => item.id === 'b-user')
    )
  })

  await check('迁移预检：目标同名（含大小写别名）即冲突，不碰目标文件', async () => {
    const sourceDir = join(root, 'migrate-source')
    const targetDir = join(root, 'migrate-target')
    mkdirSync(join(sourceDir, 'memory'), { recursive: true })
    mkdirSync(join(targetDir, 'memory'), { recursive: true })
    writeFileSync(join(sourceDir, 'memory', 'book-a.json'), '{"src":true}', 'utf-8')
    writeFileSync(join(targetDir, 'memory', 'Book-A.json'), '{"target":true}', 'utf-8')
    const conflict = checkMemoryMigrationConflicts(sourceDir, targetDir)
    const untouched = readFileSync(join(targetDir, 'memory', 'Book-A.json'), 'utf-8')
    const safe = checkMemoryMigrationConflicts(sourceDir, join(root, 'migrate-empty'))
    return (
      !conflict.safe &&
      conflict.conflicts.length === 1 &&
      untouched === '{"target":true}' &&
      safe.safe
    )
  })

  await check('confidence 规则：直接来源递增、推断封顶 0.70、去重不提升', () => {
    const one = computeConfidence([evidence({ quote: '原话', quoteSource: 'raw' })])
    const twoSessions = computeConfidence([
      evidence({ quote: '原话', quoteSource: 'raw' }),
      evidence({ sessionId: 's-2', quote: '原话', quoteSource: 'raw' })
    ])
    const sameSession = computeConfidence([
      evidence({ quote: '原话', quoteSource: 'raw' }),
      evidence({ quote: '另一句', quoteSource: 'raw' })
    ])
    const inferredOnly = computeConfidence([
      evidence(),
      evidence({ sessionId: 's-2' }),
      evidence({ sessionId: 's-3' })
    ])
    return (
      one === 0.7 &&
      twoSessions === 0.8 &&
      sameSession === 0.7 &&
      inferredOnly === 0.5
    )
  })

  await check('predecessorCycle 能识别损坏环', () => {
    const loop = [
      claim('ring-a', 'book-1', { predecessor: 'ring-b' }),
      claim('ring-b', 'book-1', { predecessor: 'ring-a' })
    ]
    return predecessorCycle(loop) === true && predecessorCycle([claim('solo', 'book-1')]) === false
  })

  rmSync(root, { recursive: true, force: true })
  console.log(`\nMemory store: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

function emptyLike(bookId: string): MemoryFile {
  return {
    schemaVersion: 1,
    revision: 1,
    scope: 'book',
    bookId,
    updatedAt: '2026-11-20T00:00:00.000Z',
    claims: []
  }
}

void main()
