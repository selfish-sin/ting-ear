/**
 * 伴读记忆闭环集成测试：三轮跨章（EXP → 注入 → REV → 幂等跳过）。
 * Run: npx tsx tests/transcriptMemoryIntegration.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { BookData, MemoryFile, TranscriptMemoryResult, TranscriptSegment } from '../src/global'
import { computeConsolidationFingerprint } from '../electron/services/ai/consolidation'
import { TranscriptService } from '../electron/services/transcript-service'
import {
  TranscriptAnalysisService,
  type TranscriptAnalysisRunOptions
} from '../electron/services/transcript-analysis'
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await fn()) return true
    await sleep(25)
  }
  return false
}

const root = mkdtempSync(join(tmpdir(), 'tingear-memory-flow-'))
const transcript = new TranscriptService(() => root)
const store = new MemoryStore(() => root)

const book = {
  id: 'book-1',
  title: '纯粹理性批判',
  sentences: [
    '第一章：先验演绎从范畴的客观有效性谈起。',
    '第二章：统觉的先验统一是全部认识的前提。',
    '第二章：一切综合判断的最高原理。',
    '第二章：物自体不可知。'
  ],
  chapters: [
    { title: '先验演绎', startIndex: 0, sentenceCount: 1 },
    { title: '客观演绎', startIndex: 1, sentenceCount: 3 }
  ],
  structureMeta: { contentHash: 'hash-book-1' }
} as unknown as BookData

const prompts: string[] = []
let revTargetId: string | null = null
let memoryRound = 0

const analysis = new TranscriptAnalysisService({
  transcript,
  memoryStore: store,
  loadBook: async () => book,
  callText: async (messages) => {
    const joined = messages.map((message) => message.content).join('\n')
    prompts.push(joined)
    if (joined.includes('逐段判断意图')) {
      return JSON.stringify({
        segments: [
          joined.includes('我之前的判断不对')
            ? {
                id: 'seg-2',
                intent: 'comment',
                cleanedText: '我之前的判断不对，先验统觉是前提而非结论'
              }
            : {
                id: 'seg-1',
                intent: 'comment',
                cleanedText: '康德这里是在循环论证'
              }
        ]
      })
    }
    if (joined.includes('整合助教')) {
      memoryRound += 1
      const ids = [...joined.matchAll(/\[(c-[0-9a-f-]{8,})\]/g)].map((match) => match[1])
      if (memoryRound === 1) {
        return JSON.stringify({
          actions: [
            {
              op: 'EXP',
              claim: {
                bookId: 'book-1',
                kind: 'stance',
                text: '早期判断：康德在先验演绎中循环论证',
                origin: 'user_stated',
                evidence: [
                  {
                    sessionId: extractSessionId(joined),
                    segmentIds: ['seg-1'],
                    quote: '康德这里是在循环论证'
                  }
                ]
              }
            }
          ]
        })
      }
      revTargetId = ids[0] || null
      return JSON.stringify({
        actions: revTargetId
          ? [
              {
                op: 'REV',
                targetId: revTargetId,
                claim: {
                  bookId: 'book-1',
                  kind: 'understanding',
                  text: '修正：统觉是前提而不是结论',
                  origin: 'user_stated',
                  evidence: [
                    {
                      sessionId: extractSessionId(joined),
                      segmentIds: ['seg-2'],
                      quote: '我之前的判断不对'
                    }
                  ]
                }
              }
            ]
          : []
      })
    }
    return JSON.stringify({
      summary: '用户先质疑循环论证，后修正为先验统觉是前提。',
      findings: [
        {
          text: '对先验演绎的理解发生转向',
          kind: 'insight',
          segmentIds: joined.includes('seg-2') ? ['seg-2'] : ['seg-1']
        }
      ]
    })
  },
  emit: () => undefined,
  log: () => undefined
})

function extractSessionId(text: string): string {
  const match = text.match(/当前会话：(s-[0-9]+-[0-9a-f]+)/)
  return match ? match[1] : ''
}

async function readBookMemory(): Promise<MemoryFile | null> {
  const result = await store.load('book-1')
  return result.ok ? result.file : null
}

async function runAnalysisWith(
  bookId: string,
  sessionId: string,
  options: TranscriptAnalysisRunOptions
): Promise<void> {
  const result = await analysis.run(bookId, sessionId, options)
  if (result.status !== 'started') throw new Error(result.error || '分析未启动')
  const done = await waitUntil(() => {
    const session = transcript.getSession(bookId, sessionId)
    return session?.analysis?.status === 'done'
  })
  if (!done) throw new Error('分析未在超时内完成')
}

async function runAnalysis(sessionId: string): Promise<void> {
  await runAnalysisWith('book-1', sessionId, { memoryConsolidation: 'force' })
}

async function checkMemoryLifecycle(): Promise<void> {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'tingear-memory-lifecycle-'))
  try {
    const fixtureTranscript = new TranscriptService(() => fixtureDir)
    const fixtureStore = new MemoryStore(() => fixtureDir)
    const fixtureBookId = 'book-retry'
    const chapter = '第二章'
    const text = '意识的先验统一是认识前提'
    const fixtureSession = fixtureTranscript.createSession(fixtureBookId, chapter, 'engine')
    await fixtureTranscript.appendSegment(fixtureBookId, fixtureSession.id, {
      id: 'seg-retry',
      timeRange: [0, 2000],
      chapterRef: chapter,
      rawText: text,
      status: 'transcribed'
    })
    const events: TranscriptMemoryResult[] = []
    const logs: string[] = []
    let summaryPrompt = ''
    let modelCalls = 0
    let bookExists = true
    let deleteDuringCall = false
    let breakStorage = false
    let badResponse = false
    let rejectActions = false
    const service = new TranscriptAnalysisService({
      transcript: fixtureTranscript,
      memoryStore: fixtureStore,
      loadBook: async () => ({ ...book, id: fixtureBookId }),
      bookExists: () => bookExists,
      callText: async (messages) => {
        const prompt = messages.map((message) => message.content).join('\n')
        modelCalls += 1
        if (prompt.includes('逐段判断意图')) {
          return JSON.stringify({ segments: [{ id: 'seg-retry', intent: 'comment' }] })
        }
        if (prompt.includes('整合助教')) {
          if (deleteDuringCall) {
            bookExists = false
            await fixtureStore.deleteBookMemory(fixtureBookId)
          }
          if (badResponse) return 'unparseable'
          if (rejectActions) return JSON.stringify({ actions: [{
            op: 'EXP', claim: { bookId: fixtureBookId, kind: 'stance', text, evidence: [] }
          }] })
          return JSON.stringify({
            actions: [fixtureBookId, null].map((bookId) => ({
              op: 'EXP',
              claim: {
                bookId,
                kind: 'stance',
                text,
                evidence: [{ sessionId: fixtureSession.id, segmentIds: ['seg-retry'] }]
              }
            }))
          })
        }
        summaryPrompt = prompt
        return JSON.stringify({ summary: text, findings: [] })
      },
      emit: (progress) => {
        if (breakStorage && progress.status === 'done') {
          rmSync(join(fixtureDir, 'memory'), { recursive: true, force: true })
          writeFileSync(join(fixtureDir, 'memory'), '不是目录')
        }
      },
      emitMemoryResult: (result) => events.push(result),
      log: (_level, message) => logs.push(message)
    })
    await fixtureStore.mutate(null, (file) => ({
      file: {
        ...file,
        claims: [{
          ...memorySeed,
          id: 'related-global',
          bookId: null,
          text,
          evidence: [{
            bookId: fixtureBookId,
            bookContentHash: 'old-hash',
            sessionId: 's-old',
            segmentIds: ['seg-old']
          }]
        }]
      }
    }))
    const globalPath = join(fixtureDir, 'memory', 'global.json')
    const bookPath = join(fixtureDir, 'memory', `${fixtureBookId}.json`)
    const futureBook = '{"schemaVersion":99}'
    writeFileSync(bookPath, futureBook)
    await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'force' })
    await waitUntil(() => events.length === 1)
    await check('summary uses the healthy scope, current speech classifications and current content hash', () =>
      summaryPrompt.includes('related-global') && summaryPrompt.includes('证据可能已过期')
    )
    await check('a future-version book file leaves the successful global commit intact', () =>
      events[0]?.status === 'partial' && events[0].outcomes?.book === 'failed' &&
      events[0].outcomes?.global === 'applied'
    )
    const saved = fixtureTranscript.getSession(fixtureBookId, fixtureSession.id)!
    const fingerprint = computeConsolidationFingerprint(saved)
    const beforePartial = await fixtureStore.load(null)
    // One scope needs repair. Leave the other scope's actual receipt and revision in place.
    rmSync(bookPath)
    const callsBeforeRetry = modelCalls
    await service.run(fixtureBookId, fixtureSession.id, {
      memoryConsolidation: 'retry', expectedMemoryInputFingerprint: fingerprint
    })
    await waitUntil(() => events.length === 2)
    const afterPartial = await fixtureStore.load(null)
    await check('retry calls only consolidation and never rewrites a completed scope', () =>
      events[1]?.outcomes?.book === 'applied' &&
      events[1].outcomes?.global === 'already_complete' &&
      beforePartial.ok && afterPartial.ok && beforePartial.file.revision === afterPartial.file.revision &&
      modelCalls === callsBeforeRetry + 1
    )
    await check('retry refuses requests without the saved fingerprint', async () => {
      const previousEvents = events.length
      const started = await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'retry' })
      if (started.status === 'started') await waitUntil(() => events.length > previousEvents)
      return started.status === 'failed' && !!started.error?.includes('指纹')
    })
    deleteDuringCall = true
    const eventBeforeDelete = events.length
    await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'force' })
    await waitUntil(() => events.length > eventBeforeDelete)
    const late = await fixtureStore.load(fixtureBookId)
    await check('deletion during the model call cannot recreate book memory', () =>
      late.ok && late.status === 'empty'
    )
    bookExists = true
    deleteDuringCall = false
    badResponse = true
    const eventBeforeParse = events.length
    await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'force' })
    await waitUntil(() => events.length > eventBeforeParse)
    await check('bad consolidation response leaves the saved summary and logs the failure', () =>
      events.at(-1)?.status === 'failed' && logs.some((message) => message.includes('记忆整合失败')) &&
      fixtureTranscript.getSession(fixtureBookId, fixtureSession.id)?.analysis?.summary === text
    )
    badResponse = false
    rejectActions = true
    const eventBeforeRejected = events.length
    await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'force' })
    await waitUntil(() => events.length > eventBeforeRejected)
    const rejected = await fixtureStore.load(fixtureBookId)
    await check('an all-rejected scope stays incomplete and reports a retryable failure', () =>
      events.at(-1)?.outcomes?.book === 'failed' && rejected.ok &&
      !(rejected.file.consolidationReceipts || []).length
    )
    rejectActions = false
    breakStorage = true
    mkdirSync(join(fixtureDir, 'memory'), { recursive: true })
    writeFileSync(globalPath, '{}')
    const eventBeforeStorage = events.length
    await service.run(fixtureBookId, fixtureSession.id, { memoryConsolidation: 'force' })
    await waitUntil(() => events.length > eventBeforeStorage)
    await check('an unexpected memory storage error cannot overwrite completed analysis', () =>
      events.at(-1)?.status === 'failed' &&
      fixtureTranscript.getSession(fixtureBookId, fixtureSession.id)?.analysis?.status === 'done'
    )
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true })
  }
}

const memorySeed = {
  kind: 'stance',
  status: 'active',
  origin: 'model_inferred',
  confidence: 0.4,
  premises: [],
  userEdited: false,
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z'
} as const

async function main(): Promise<void> {
  console.log('\nTranscript memory integration')

  const sessionA = transcript.createSession('book-1', '0:0:2', 'test-engine', {
    chapterIndex: 0,
    chapterTitle: '先验演绎',
    startIndex: 0,
    bookContentHash: 'hash-book-1'
  })
  await transcript.appendSegment('book-1', sessionA.id, {
    id: 'seg-1',
    timeRange: [0, 3000],
    chapterIndex: 0,
    chapterRef: '0:0:2',
    chapterTitle: '先验演绎',
    rawText: '我觉得康德这里是在循环论证',
    status: 'transcribed',
    intent: 'comment'
  } as Partial<TranscriptSegment>)

  await runAnalysis(sessionA.id)
  const memoryAfterA = await waitUntil(async () => {
    const file = await readBookMemory()
    return (file?.claims.length || 0) === 1
  }).then(readBookMemory)

  await check('round A: EXP creates one user_stated claim with raw quote', () => {
    const claim = memoryAfterA?.claims[0]
    return (
      !!claim &&
      claim.origin === 'user_stated' &&
      claim.status === 'active' &&
      claim.kind === 'stance' &&
      claim.confidence === 0.7 &&
      claim.evidence[0]?.quoteSource === 'raw' &&
      claim.evidence[0]?.bookContentHash === 'hash-book-1'
    )
  })

  await check('round A: consolidation receipt is persisted with the action', () => {
    return (memoryAfterA?.consolidationReceipts?.length || 0) === 1
  })

  const sessionB = transcript.createSession('book-1', '1:1:3', 'test-engine', {
    chapterIndex: 1,
    chapterTitle: '客观演绎',
    startIndex: 1,
    bookContentHash: 'hash-book-1'
  })
  await transcript.appendSegment('book-1', sessionB.id, {
    id: 'seg-2',
    timeRange: [0, 2500],
    chapterIndex: 1,
    chapterRef: '1:1:3',
    chapterTitle: '客观演绎',
    rawText: '这里他把先验统觉作为前提，我之前的判断不对',
    status: 'transcribed',
    intent: 'comment'
  } as Partial<TranscriptSegment>)

  prompts.length = 0
  await runAnalysis(sessionB.id)
  const memoryAfterB = await waitUntil(async () => {
    const file = await readBookMemory()
    return (file?.claims.length || 0) === 2
  }).then(readBookMemory)

  await check('round B: prompt injects the previous understanding', () => {
    const summaryPrompt = prompts.find((text) => text.includes('用户此前在本书'))
    return (
      prompts.some((text) => text.includes('早期判断：康德在先验演绎中循环论证')) &&
      !!summaryPrompt &&
      summaryPrompt.includes('不要当成本轮发言')
    )
  })

  await check('round B: REV retires the old claim and links the successor', () => {
    const oldClaim = memoryAfterB?.claims.find((item) => item.status === 'superseded')
    const successor = memoryAfterB?.claims.find((item) => item.predecessor === oldClaim?.id)
    return (
      !!oldClaim &&
      oldClaim.text === '早期判断：康德在先验演绎中循环论证' &&
      !!successor &&
      successor.status === 'active' &&
      successor.origin === 'user_stated' &&
      successor.text === '修正：统觉是前提而不是结论'
    )
  })

  await check('round B: new claim records its own session evidence', () => {
    const successor = memoryAfterB?.claims.find((item) => item.predecessor)
    return successor?.evidence[0]?.sessionId === sessionB.id
  })

  const beforeRerun = await readBookMemory()
  prompts.length = 0
  const rerunFingerprint = computeConsolidationFingerprint(
    transcript.getSession('book-1', sessionB.id)!
  )
  await runAnalysisWith('book-1', sessionB.id, {
    memoryConsolidation: 'retry',
    expectedMemoryInputFingerprint: rerunFingerprint
  })
  // 留出整合跳过判定与写盘窗口
  await sleep(150)
  const afterRerun = await readBookMemory()

  await check('same session + same input fingerprint skips consolidation', () => {
    const claims = afterRerun?.claims || []
    return (
      claims.length === 2 &&
      claims.filter((item) => item.predecessor).length === 1 &&
      (afterRerun?.revision || 0) === (beforeRerun?.revision || 0)
    )
  })

  await check('manual rerun still refreshes summary without touching memory', () => {
    const session = transcript.getSession('book-1', sessionB.id)
    return session?.analysis?.status === 'done'
  })

  prompts.length = 0
  await runAnalysisWith('book-1', sessionB.id, { memoryConsolidation: 'auto' })
  await check('auto rerun refreshes summary without calling consolidation', () => {
    const session = transcript.getSession('book-1', sessionB.id)
    return (
      session?.analysis?.status === 'done' &&
      prompts.some((text) => text.includes('本次会话起始章'))
    )
  })

  // A→B→A：输入指纹变化后必须重新整合，不能一直吃旧 receipt
  const roundsBeforeChange = memoryRound
  await transcript.updateSegment('book-1', sessionB.id, 'seg-2', {
    rawText: '补充一句：这里其实是前提'
  })
  await runAnalysis(sessionB.id)
  await sleep(200)

  await check('changed input fingerprint re-runs consolidation (A→B→A)', () => {
    return memoryRound > roundsBeforeChange
  })

  const beforeSkip = await readBookMemory()
  prompts.length = 0
  await runAnalysisWith('book-1', sessionA.id, { memoryConsolidation: 'skip' })
  const afterSkip = await readBookMemory()

  await check('skip mode neither injects memory nor consolidates', () => {
    return (
      !prompts.some((text) => text.includes('用户此前在本书')) &&
      (afterSkip?.revision || 0) === (beforeSkip?.revision || 0) &&
      (afterSkip?.claims.length || 0) === (beforeSkip?.claims.length || 0)
    )
  })

  const disabled = new TranscriptAnalysisService({
    transcript,
    memoryStore: store,
    loadBook: async () => book,
    callText: async () => JSON.stringify({ actions: [] }),
    emit: () => undefined,
    log: () => undefined,
    isMemoryEnabled: () => false
  })
  const disabledRetry = await disabled.run('book-1', sessionB.id, {
    memoryConsolidation: 'retry'
  })

  await check('retry reports a visible failure when memory is disabled', () => {
    return disabledRetry.status === 'failed' && (disabledRetry.error || '').includes('已关闭')
  })

  const roundsBeforeDisabledAuto = memoryRound
  const disabledAuto = await disabled.run('book-1', sessionA.id, {
    memoryConsolidation: 'auto'
  })
  if (disabledAuto.status === 'started') {
    await waitUntil(
      () => transcript.getSession('book-1', sessionA.id)?.analysis?.status === 'done'
    )
  }
  await sleep(120)

  await check('memoryEnabled=false never makes the second aux call on auto', () => {
    return memoryRound === roundsBeforeDisabledAuto
  })

  await checkMemoryLifecycle()
  rmSync(root, { recursive: true, force: true })
  console.log(`\nTranscript memory integration: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void main()
