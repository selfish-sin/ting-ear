/**
 * 做梦执行测试：调度触发、Light/REM/Deep、提升门槛、全库维护。
 * Run: npm run test:one -- tests/memoryDreamRun.test.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type {
  AppSettings,
  DreamRunRecord,
  DreamTrigger,
  MemoryClaim,
  MemoryEvidence,
  MemoryFile,
  TranscriptSession,
  TranscriptSessionSummary
} from '../src/global'
import { MemoryDreamQueue } from '../electron/services/ai/memory-dream-queue'
import { MemoryDreamStore } from '../electron/services/ai/memory-dream-store'
import {
  MemoryDreamRunner,
  passesPromotionGate
} from '../electron/services/ai/memory-dream-runner'
import { MemoryDreamScheduler } from '../electron/services/ai/memory-dream-scheduler'
import { runDreamMaintenance } from '../electron/services/ai/memory-dream-maintenance'
import {
  applyCrossBookInsights,
  buildCrossBookMaterials,
  parseCrossBookInsights,
  type CrossBookSource
} from '../electron/services/ai/memory-dream-cross-book'
import { MemoryStore } from '../electron/services/ai/memory-store'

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

const root = mkdtempSync(join(tmpdir(), 'tingear-dream-run-'))
mkdirSync(join(root, 'memory'), { recursive: true })
const queue = new MemoryDreamQueue(() => root)
const dreamStore = new MemoryDreamStore(() => root)
const memoryStore = new MemoryStore(() => root)

function settings(enabled: boolean): AppSettings {
  return {
    transcript: { audioRetention: 'keep', recentSessions: 10, memoryEnabled: enabled }
  } as AppSettings
}

function record(trigger: DreamTrigger, phase: DreamRunRecord['phase'] = 'done'): DreamRunRecord {
  return {
    runId: `run-${trigger}`,
    trigger,
    phase,
    startedAt: new Date().toISOString(),
    scanned: 0,
    staged: 0,
    consolidated: 0,
    applied: 0,
    skipped: 0,
    failed: 0,
    modelCalls: 0,
    promptChars: 0
  }
}

const session = {
  id: 's-1',
  segments: [],
  analysis: { summary: '用户认为这里是循环论证', findings: [], status: 'done' }
} as unknown as TranscriptSession

async function main(): Promise<void> {
  console.log('\nDream run')

  await check('提升门槛：user_stated 直通，model_inferred 需两条证据', () => {
    const base = { op: 'EXP' as const, index: 0 }
    return (
      passesPromotionGate({
        ...base,
        claim: { origin: 'user_stated', evidence: [{}] }
      }) &&
      !passesPromotionGate({
        ...base,
        claim: { origin: 'model_inferred', evidence: [{}] }
      }) &&
      passesPromotionGate({
        ...base,
        claim: { origin: 'model_inferred', evidence: [{}, {}] }
      })
    )
  })

  const runner = new MemoryDreamRunner({
    queue,
    dreamStore,
    memoryStore,
    transcript: { getSession: () => session, listSessions: () => [] },
    loadBookMeta: async () => null,
    consolidateSession: async () => ({ status: 'done', applied: 1, dropped: 0, gated: 1 }),
    callText: async () => JSON.stringify({ themes: ['循环论证'], contradictions: [], recurring: [] }),
    getLimits: () => ({ minChars: 1000, minSegments: 3, maxSessionsPerRun: 5 }),
    log: () => undefined
  })

  await queue.enqueue({
    bookId: 'book-1',
    sessionId: 's-1',
    inputFingerprint: 'fp-1',
    chars: 1200,
    segments: 4,
    chapterKeys: ['ch-1']
  })
  await queue.enqueue({
    bookId: 'book-1',
    sessionId: 's-2',
    inputFingerprint: 'fp-2',
    chars: 400,
    segments: 2,
    chapterKeys: ['ch-2']
  })

  const run = await runner.run('threshold', new AbortController().signal)
  await check('Light/REM/Deep 汇总与预算', () =>
    run.phase === 'done' && run.scanned === 2 && run.consolidated === 2 &&
    run.applied === 2 && run.skipped >= 1 && run.modelCalls === 1 &&
    (run.themes || []).includes('循环论证')
  )
  await check('Deep 完成后队列清空', async () => {
    const loaded = await queue.load()
    return loaded.ok && loaded.file.items.every((item) => item.status === 'done')
  })

  await queue.enqueue({
    bookId: 'book-capped',
    sessionId: 's-capped',
    inputFingerprint: 'fp-capped',
    chars: 2000,
    segments: 4,
    chapterKeys: []
  })
  await queue.updateStatus('book-capped', 's-capped', 'fp-capped', {
    status: 'failed',
    attempts: 3
  })
  const cappedRun = await runner.run('manual', new AbortController().signal)
  await check('attempts 达到上限后不再进入 Deep', async () => {
    const loaded = await queue.load()
    const item = loaded.ok
      ? loaded.file.items.find((entry) => entry.sessionId === 's-capped')
      : undefined
    return cappedRun.consolidated === 0 && item?.status === 'failed'
  })

  let triggers: DreamTrigger[] = []
  const fakeRunner = {
    run: async (trigger: DreamTrigger) => {
      triggers.push(trigger)
      return record(trigger)
    }
  } as unknown as MemoryDreamRunner

  const scheduler = new MemoryDreamScheduler({
    queue,
    dreamStore,
    runner: fakeRunner,
    getSettings: () => settings(true),
    isBusy: () => false,
    idleSeconds: () => 0,
    uptimeSeconds: () => 10,
    log: () => undefined,
    now: () => new Date('2026-11-21T02:00:00')
  })

  await check('队列清空且未到每日时间时不触发', async () => {
    triggers = []
    await scheduler.tick()
    return triggers.length === 0
  })

  await queue.enqueue({
    bookId: 'book-2',
    sessionId: 's-3',
    inputFingerprint: 'fp-3',
    chars: 1000,
    segments: 3,
    chapterKeys: []
  })
  await check('累计字数达 1000 触发 threshold', async () => {
    triggers = []
    await scheduler.tick()
    return triggers.length === 1 && triggers[0] === 'threshold'
  })

  await check('只有 failed 项时不因阈值重跑', async () => {
    await queue.updateStatus('book-2', 's-3', 'fp-3', { status: 'failed', attempts: 1 })
    triggers = []
    await scheduler.tick()
    return triggers.length === 0
  })

  const idleScheduler = new MemoryDreamScheduler({
    queue,
    dreamStore,
    runner: fakeRunner,
    getSettings: () => settings(true),
    isBusy: () => false,
    idleSeconds: () => 9999,
    uptimeSeconds: () => 9999,
    log: () => undefined,
    now: () => new Date('2026-11-21T02:00:00')
  })
  await check('尝试次数达上限的 failed 项不再被空闲触发', async () => {
    await queue.updateStatus('book-2', 's-3', 'fp-3', { status: 'failed', attempts: 3 })
    triggers = []
    await idleScheduler.tick()
    return triggers.length === 0
  })

  await check('手动重试失败项后重新参与阈值判定', async () => {
    const retried = await queue.retryFailed()
    triggers = []
    await idleScheduler.tick()
    return retried.ok && retried.reset >= 1 && triggers.length === 1 && triggers[0] === 'threshold'
  })

  const disabled = new MemoryDreamScheduler({
    queue,
    dreamStore,
    runner: fakeRunner,
    getSettings: () => settings(false),
    isBusy: () => false,
    idleSeconds: () => 9999,
    uptimeSeconds: () => 9999,
    log: () => undefined
  })
  await check('总开关关闭时不触发', async () => {
    triggers = []
    await disabled.tick()
    return triggers.length === 0
  })

  const busy = new MemoryDreamScheduler({
    queue,
    dreamStore,
    runner: fakeRunner,
    getSettings: () => settings(true),
    isBusy: () => true,
    idleSeconds: () => 9999,
    uptimeSeconds: () => 9999,
    log: () => undefined
  })
  await check('录音/分析中不触发', async () => {
    triggers = []
    await busy.tick()
    return triggers.length === 0
  })

  const dailyScheduler = new MemoryDreamScheduler({
    queue,
    dreamStore,
    runner: fakeRunner,
    getSettings: () => settings(true),
    isBusy: () => false,
    idleSeconds: () => 0,
    uptimeSeconds: () => 0,
    log: () => undefined,
    now: () => new Date('2026-11-21T04:00:00')
  })
  await check('到点且当天未维护时触发 daily', async () => {
    triggers = []
    await dailyScheduler.tick()
    return triggers.length === 1 && triggers[0] === 'daily'
  })

  const nowIso = new Date('2026-09-01T00:00:00.000Z').toISOString()
  const claims = [
    { id: 'c-1', text: '重复判断', kind: 'stance', status: 'active', origin: 'user_stated', confidence: 0.8 },
    { id: 'c-2', text: '重复判断 ', kind: 'stance', status: 'active', origin: 'user_stated', confidence: 0.8 },
    { id: 'c-3', text: '低置信旧判断', kind: 'stance', status: 'active', origin: 'model_inferred', confidence: 0.2 },
    { id: 'c-4', text: '人工修改', kind: 'stance', status: 'active', origin: 'user_stated', confidence: 0.2, userEdited: true },
    { id: 'c-5', text: '重复判断', kind: 'stance', status: 'active', origin: 'user_stated', confidence: 0.8, createdAt: '2026-01-01T00:00:00.000Z' }
  ].map((claim) => ({
    ...claim,
    bookId: 'book-m',
    premises: [],
    evidence: [],
    createdAt: claim.createdAt || nowIso,
    updatedAt: nowIso,
    userEdited: claim.userEdited || false
  }))
  const memoryFile: MemoryFile = {
    schemaVersion: 1,
    revision: 1,
    scope: 'book',
    bookId: 'book-m',
    updatedAt: nowIso,
    claims: claims as MemoryFile['claims'],
    consolidationReceipts: []
  }
  writeFileSync(join(root, 'memory', 'book-m.json'), JSON.stringify(memoryFile), 'utf8')

  const maintenance = await runDreamMaintenance({
    getDataDir: () => root,
    memoryStore,
    log: () => undefined,
    now: () => new Date('2026-11-21T03:00:00.000Z')
  })
  const after = await memoryStore.load('book-m')
  await check('维护标记重复与低置信，不删不改人工稿', () => {
    if (!after.ok) return false
    const byId = new Map(after.file.claims.map((claim) => [claim.id, claim]))
    return (
      maintenance.changed === 3 &&
      byId.get('c-1')?.status === 'needs_review' &&
      byId.get('c-2')?.status === 'needs_review' &&
      byId.get('c-3')?.status === 'needs_review' &&
      byId.get('c-4')?.status === 'active' &&
      byId.get('c-5')?.status === 'active' &&
      byId.get('c-2')?.text === '重复判断' &&
      byId.get('c-4')?.text === '人工修改'
    )
  })

  // === 跨书阶段：单本只给总览，多本整合为可引用的 global 洞见 ===

  const evidenceFor = (bookId: string): MemoryEvidence => ({
    bookId,
    sessionId: `sess-${bookId}`,
    segmentIds: [`seg-${bookId}`],
    quote: `${bookId} 的原文引用`
  })
  const claimFor = (id: string, bookId: string, text: string): MemoryClaim => ({
    id,
    bookId,
    kind: 'understanding',
    text,
    status: 'active',
    origin: 'user_stated',
    confidence: 0.8,
    evidence: [evidenceFor(bookId)],
    premises: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    userEdited: false
  })
  const sourceA: CrossBookSource = {
    claimId: 'c-a',
    bookId: 'book-c1',
    kind: 'understanding',
    text: '书一认为注意力是稀缺资源',
    evidence: [evidenceFor('book-c1')]
  }
  const sourceB: CrossBookSource = {
    claimId: 'c-b',
    bookId: 'book-c2',
    kind: 'understanding',
    text: '书二认为习惯决定注意力去向',
    evidence: [evidenceFor('book-c2')]
  }
  const sourcesById = new Map<string, CrossBookSource>([
    [sourceA.claimId, sourceA],
    [sourceB.claimId, sourceB]
  ])

  await check('跨书输入每本只给书名/章节/综述/记忆，不塞正文', () => {
    const text = buildCrossBookMaterials([
      {
        bookId: 'book-c1',
        title: '书一',
        chapterTitles: ['第一章'],
        summaries: ['用户讨论了注意力'],
        claims: [sourceA]
      },
      { bookId: 'book-c2', title: '书二', chapterTitles: [], summaries: [], claims: [sourceB] }
    ])
    return (
      text.includes('【书一】') &&
      text.includes('【书二】') &&
      text.includes(sourceA.claimId) &&
      text.includes('用户讨论了注意力')
    )
  })

  await check('跨书洞见必须引用至少两本书的真实记忆', () => {
    const raw = JSON.stringify({
      insights: [
        { text: '只引用一本书的洞见', kind: 'understanding', sourceClaimIds: ['c-a'] },
        { text: '引用不存在记忆的洞见', kind: 'understanding', sourceClaimIds: ['nope'] },
        {
          text: '两本书都在回答注意力该放哪里',
          kind: 'stance',
          sourceClaimIds: ['c-a', 'c-b']
        }
      ]
    })
    const drafts = parseCrossBookInsights(raw, sourcesById)
    return (
      drafts.length === 1 &&
      drafts[0].bookIds.length === 2 &&
      drafts[0].kind === 'stance' &&
      drafts[0].sources.length === 2
    )
  })

  await check('跨书洞见写入 global.json 并复制来源证据，重复运行去重', async () => {
    const drafts = parseCrossBookInsights(
      JSON.stringify({
        insights: [
          {
            text: '两本书共同指向注意力管理',
            kind: 'understanding',
            sourceClaimIds: ['c-a', 'c-b']
          }
        ]
      }),
      sourcesById
    )
    const first = await applyCrossBookInsights(memoryStore, drafts)
    const second = await applyCrossBookInsights(memoryStore, drafts)
    const global = await memoryStore.load(null)
    if (!global.ok) return false
    const claim = global.file.claims.find((item) => item.text === '两本书共同指向注意力管理')
    return (
      first.applied === 1 &&
      first.duplicates === 0 &&
      second.applied === 0 &&
      second.duplicates === 1 &&
      global.file.claims.length === 1 &&
      claim?.bookId === null &&
      claim.origin === 'model_inferred' &&
      new Set(claim.evidence.map((item) => item.bookId)).size === 2
    )
  })

  await check('近义跨书洞见回收旧条目，不无限堆积', async () => {
    const drafts = parseCrossBookInsights(
      JSON.stringify({
        insights: [
          {
            text: '两本书共同指向注意力管理问题',
            kind: 'understanding',
            sourceClaimIds: ['c-a', 'c-b']
          }
        ]
      }),
      sourcesById
    )
    const result = await applyCrossBookInsights(memoryStore, drafts)
    const global = await memoryStore.load(null)
    if (!global.ok) return false
    const old = global.file.claims.find((item) => item.text === '两本书共同指向注意力管理')
    const next = global.file.claims.find((item) => item.text === '两本书共同指向注意力管理问题')
    return (
      result.applied === 1 &&
      result.superseded === 1 &&
      old?.status === 'superseded' &&
      next?.status === 'active'
    )
  })

  // 独立数据目录，避免与上面的队列残留互相影响
  const crossRoot = mkdtempSync(join(tmpdir(), 'tingear-dream-cross-'))
  mkdirSync(join(crossRoot, 'memory'), { recursive: true })
  const crossQueue = new MemoryDreamQueue(() => crossRoot)
  const crossDreamStore = new MemoryDreamStore(() => crossRoot)
  const crossMemory = new MemoryStore(() => crossRoot)
  await crossMemory.mutate('book-c1', (file) => ({
    file: { ...file, claims: [claimFor('c-c1', 'book-c1', sourceA.text)] },
    applied: 1
  }))
  await crossMemory.mutate('book-c2', (file) => ({
    file: { ...file, claims: [claimFor('c-c2', 'book-c2', sourceB.text)] },
    applied: 1
  }))
  // 只把 book-c1 放进队列；book-c2 靠已有书的记忆参与跨书，验证不是只看本轮批次
  await crossQueue.enqueue({
    bookId: 'book-c1',
    sessionId: 'sess-book-c1',
    inputFingerprint: 'fp-book-c1',
    chars: 1200,
    segments: 4,
    chapterKeys: []
  })
  const crossRunner = new MemoryDreamRunner({
    queue: crossQueue,
    dreamStore: crossDreamStore,
    memoryStore: crossMemory,
    transcript: {
      getSession: () => session,
      listSessions: (bookId): TranscriptSessionSummary[] => [
        {
          id: `sess-${bookId}`,
          startTime: Date.now(),
          summary: `${bookId} 的会话综述`,
          segmentCount: 1
        }
      ]
    },
    loadBookMeta: async (bookId) => ({
      title: bookId === 'book-c1' ? '书一' : '书二',
      chapterTitles: ['第一章'],
      chapterCount: 1
    }),
    consolidateSession: async () => ({ status: 'done', applied: 1, dropped: 0 }),
    callText: async (messages) => {
      const system = messages[0]?.content || ''
      if (system.includes('跨书')) {
        return JSON.stringify({
          insights: [
            {
              text: '两本书的阅读路径互相印证',
              kind: 'understanding',
              sourceClaimIds: ['c-c1', 'c-c2']
            }
          ]
        })
      }
      return JSON.stringify({ themes: [], contradictions: [], recurring: [] })
    },
    getLimits: () => ({ minChars: 1000, minSegments: 3, maxSessionsPerRun: 5 }),
    log: () => undefined
  })
  const crossRun = await crossRunner.run('manual', new AbortController().signal)
  const crossGlobal = await crossMemory.load(null)
  await check('本轮只新增一本，也会带上已有记忆的书做跨书整合', () => {
    if (!crossGlobal.ok) return false
    const insight = crossGlobal.file.claims.find(
      (item) => item.text === '两本书的阅读路径互相印证'
    )
    return (
      crossRun.phase === 'done' &&
      crossRun.crossBook === 1 &&
      crossRun.modelCalls === 2 &&
      insight?.bookId === null &&
      insight.origin === 'model_inferred' &&
      new Set(insight.evidence.map((item) => item.bookId)).size === 2
    )
  })

  const manualEmpty = await crossRunner.run('manual', new AbortController().signal)
  await check('手动整理在空队列时仍执行跨书阶段', () =>
    manualEmpty.phase === 'done' &&
    manualEmpty.scanned === 0 &&
    manualEmpty.modelCalls === 1 &&
    manualEmpty.crossBook === 0
  )

  const disabledRunner = new MemoryDreamRunner({
    queue: crossQueue,
    dreamStore: crossDreamStore,
    memoryStore: crossMemory,
    transcript: { getSession: () => session, listSessions: () => [] },
    loadBookMeta: async () => null,
    consolidateSession: async () => ({ status: 'done', applied: 0, dropped: 0 }),
    callText: async () => {
      throw new Error('关闭跨书后不应调用模型')
    },
    getLimits: () => ({ minChars: 1000, minSegments: 3, maxSessionsPerRun: 5 }),
    isCrossBookEnabled: () => false,
    log: () => undefined
  })
  const disabledRun = await disabledRunner.run('manual', new AbortController().signal)
  await check('关闭跨书整合后手动整理不再调用模型', () =>
    disabledRun.phase === 'done' && disabledRun.modelCalls === 0 && disabledRun.crossBook === 0
  )

  const dedupeRoot = mkdtempSync(join(tmpdir(), 'tingear-dream-dedupe-'))
  mkdirSync(join(dedupeRoot, 'memory'), { recursive: true })
  const dedupeQueue = new MemoryDreamQueue(() => dedupeRoot)
  const dedupeDreamStore = new MemoryDreamStore(() => dedupeRoot)
  const dedupeMemory = new MemoryStore(() => dedupeRoot)
  for (const sessionId of ['s-dup-1', 's-dup-2']) {
    await dedupeQueue.enqueue({
      bookId: 'book-dup',
      sessionId,
      inputFingerprint: 'fp-same',
      chars: 1200,
      segments: 4,
      chapterKeys: []
    })
  }
  let consolidationCalls = 0
  const dedupeRunner = new MemoryDreamRunner({
    queue: dedupeQueue,
    dreamStore: dedupeDreamStore,
    memoryStore: dedupeMemory,
    transcript: { getSession: () => session, listSessions: () => [] },
    loadBookMeta: async () => null,
    consolidateSession: async () => {
      consolidationCalls += 1
      return { status: 'done', applied: 1, dropped: 0 }
    },
    callText: async () => JSON.stringify({ themes: [], contradictions: [], recurring: [] }),
    getLimits: () => ({ minChars: 1000, minSegments: 3, maxSessionsPerRun: 5 }),
    log: () => undefined
  })
  const dedupeRun = await dedupeRunner.run('threshold', new AbortController().signal)
  const dedupeLoaded = await dedupeQueue.load()
  const dedupeItems = dedupeLoaded.ok ? dedupeLoaded.file.items : []
  await check('相同指纹只整理一次，重复项直接标完成', () =>
    dedupeRun.consolidated === 1 &&
    consolidationCalls === 1 &&
    dedupeItems.length === 2 &&
    dedupeItems.every((item) => item.status === 'done') &&
    dedupeItems.some((item) => (item.lastError || '').includes('重复内容'))
  )

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
