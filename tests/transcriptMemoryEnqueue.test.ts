/**
 * 停录记忆入队测试：auto 只入队、不调用整合；force 仍即时整合。
 * Run: npm run test:one -- tests/transcriptMemoryEnqueue.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { BookData, TranscriptSegment } from '../src/global'
import { TranscriptService } from '../electron/services/transcript-service'
import { TranscriptAnalysisService } from '../electron/services/transcript-analysis'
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

async function waitUntil(fn: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true
    await sleep(25)
  }
  return false
}

const root = mkdtempSync(join(tmpdir(), 'tingear-memory-enqueue-'))
mkdirSync(join(root, 'memory'), { recursive: true })
const transcript = new TranscriptService(() => root)
const store = new MemoryStore(() => root)
const book = {
  id: 'book-enqueue',
  title: '测试书',
  sentences: ['第一句正文。'],
  chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 1 }],
  structureMeta: { contentHash: 'hash-enqueue' }
} as unknown as BookData

function buildService(options: {
  enqueueMemory?: (bookId: string, session: { id: string }) => Promise<void>
  memoryEnabled?: boolean
  onConsolidation?: () => void
}): TranscriptAnalysisService {
  return new TranscriptAnalysisService({
    transcript,
    memoryStore: store,
    loadBook: async () => book,
    isMemoryEnabled: () => options.memoryEnabled !== false,
    enqueueMemory: options.enqueueMemory,
    callText: async (messages) => {
      const prompt = messages.map((message) => message.content).join('\n')
      if (prompt.includes('整合助教')) {
        options.onConsolidation?.()
        return JSON.stringify({ actions: [] })
      }
      if (prompt.includes('逐段判断意图')) {
        return JSON.stringify({
          segments: [{ id: 'seg-enqueue', intent: 'comment', cleanedText: '这里我有一个想法' }]
        })
      }
      return JSON.stringify({ summary: '小结', findings: [] })
    },
    emit: () => undefined,
    log: () => undefined
  })
}

async function runAuto(service: TranscriptAnalysisService, sessionId: string): Promise<void> {
  const started = await service.run(book.id, sessionId, { memoryConsolidation: 'auto' })
  if (started.status !== 'started') throw new Error(started.error || '分析未启动')
  const done = await waitUntil(
    () => transcript.getSession(book.id, sessionId)?.analysis?.status === 'done'
  )
  if (!done) throw new Error('分析未在超时内完成')
  await sleep(100)
}

async function main(): Promise<void> {
  const session = transcript.createSession(book.id, '0:0:1', 'test-engine', {
    chapterIndex: 0,
    chapterTitle: '第一章',
    startIndex: 0,
    bookContentHash: 'hash-enqueue'
  })
  await transcript.appendSegment(book.id, session.id, {
    id: 'seg-enqueue',
    timeRange: [0, 1000],
    chapterIndex: 0,
    chapterRef: '0:0:1',
    chapterTitle: '第一章',
    rawText: '这里我有一个想法',
    status: 'transcribed',
    intent: 'comment'
  } as Partial<TranscriptSegment>)

  const queued: string[] = []
  let consolidationCalls = 0
  const autoService = buildService({
    enqueueMemory: async (_bookId, target) => {
      queued.push(target.id)
    },
    onConsolidation: () => {
      consolidationCalls += 1
    }
  })

  await runAuto(autoService, session.id)
  await check('auto 模式写入待整理队列', () => queued.length === 1 && queued[0] === session.id)
  await check('auto 模式不调用整合模型', () => consolidationCalls === 0)

  queued.length = 0
  await runAuto(
    buildService({
      enqueueMemory: async (_bookId, target) => {
        queued.push(target.id)
      },
      memoryEnabled: false
    }),
    session.id
  )
  await check('记忆关闭时不入队', () => queued.length === 0)

  queued.length = 0
  consolidationCalls = 0
  await runAuto(
    buildService({
      enqueueMemory: async (_bookId, target) => {
        queued.push(target.id)
      },
      onConsolidation: () => {
        consolidationCalls += 1
      }
    }),
    session.id
  )
  await check('再次 auto 仍只入队', () => queued.length === 1 && consolidationCalls === 0)

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} passed, ${failed} failed`)
  rmSync(root, { recursive: true, force: true })
  if (failed > 0) process.exit(1)
}

void main()
