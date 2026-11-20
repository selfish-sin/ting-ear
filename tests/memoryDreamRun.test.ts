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
  MemoryFile,
  TranscriptSession
} from '../src/global'
import { MemoryDreamQueue } from '../electron/services/ai/memory-dream-queue'
import { MemoryDreamStore } from '../electron/services/ai/memory-dream-store'
import {
  MemoryDreamRunner,
  passesPromotionGate
} from '../electron/services/ai/memory-dream-runner'
import { MemoryDreamScheduler } from '../electron/services/ai/memory-dream-scheduler'
import { runDreamMaintenance } from '../electron/services/ai/memory-dream-maintenance'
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
    transcript: { getSession: () => session },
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

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
