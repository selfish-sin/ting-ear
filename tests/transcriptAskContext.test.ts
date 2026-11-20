/**
 * 提问材料组装与提示词层测试：预算/优先级/省略计数/[T]/[K] 编号。
 * Run: npx tsx tests/transcriptAskContext.test.ts
 */
import type { AiChatPayload, MemoryClaim, TranscriptSession } from '../src/global'
import { memoryAskPrompt, transcriptAskPrompt } from '../electron/services/ai/chat-prompt'
import {
  buildMemoryAskContext,
  buildTranscriptAskContext,
  summarizeAskContext
} from '../src/utils/transcriptAskContext'
import { withCitationLinks } from '../src/utils/aiCitations'
import { toChatMessage, toHistoryMessages } from '../src/stores/aiMessageMapping'

let passed = 0
let failed = 0

function assert(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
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

function session(): TranscriptSession {
  return {
    id: 's-ask',
    bookId: 'b-1',
    startTime: 1_700_000_000_000,
    startChapterKey: 'ch-1',
    navLog: [],
    segments: [
      { id: 'r1', timeRange: [0, 3000], rawText: '第一段朗读原文', status: 'corrected', intent: 'reading' },
      { id: 'c1', timeRange: [3000, 6000], rawText: '我觉得这里有问题', status: 'corrected', intent: 'comment' },
      { id: 'q1', timeRange: [6000, 9000], rawText: '这句话到底怎么理解', status: 'corrected', intent: 'question' },
      {
        id: 'c2',
        timeRange: [9000, 12000],
        rawText: '识别稿',
        correctedText: '清洗稿',
        editedText: '我自己改过的评论',
        status: 'corrected',
        intent: 'comment'
      },
      { id: 'empty', timeRange: [12000, 13000], rawText: '   ', status: 'failed', intent: 'unknown' }
    ],
    engineId: 'test',
    revision: 1,
    schema: 1
  } as unknown as TranscriptSession
}

function claim(id: string, overrides: Partial<MemoryClaim> = {}): MemoryClaim {
  return {
    id,
    bookId: 'b-1',
    chapterKey: 'ch-1',
    kind: 'stance',
    text: `主张 ${id}`,
    status: 'active',
    origin: 'model_inferred',
    confidence: 0.4,
    evidence: [{ bookId: 'b-1', sessionId: 's-ask', segmentIds: ['c1'], quote: '我觉得这里有问题' }],
    premises: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...overrides
  }
}

console.log('\nTranscript ask context')

const context = buildTranscriptAskContext(session())
assert('keeps voice segments, drops empty text, marks edited segments', () => {
  return (
    !!context &&
    context.segments.length === 4 &&
    !context.segments.some((segment) => segment.id === 'empty') &&
    context.segments.find((segment) => segment.id === 'c2')?.text === '我自己改过的评论' &&
    context.segments.find((segment) => segment.id === 'c2')?.edited === true
  )
})

assert('empty session yields null', () => {
  return (
    buildTranscriptAskContext({
      ...session(),
      segments: []
    } as TranscriptSession) === null
  )
})

assert('budget keeps comment/question before reading and reports omitted', () => {
  const tight = buildTranscriptAskContext(session(), { maxChars: 30 })
  if (!tight) return false
  const ids = tight.segments.map((segment) => segment.id)
  return (
    ids.includes('c2') &&
    !ids.includes('r1') &&
    tight.omitted !== undefined &&
    tight.omitted.segments > 0 &&
    tight.omitted.chars > 0
  )
})

assert('segmentIds option restricts material to the given segments', () => {
  const single = buildTranscriptAskContext(session(), { segmentIds: ['q1'] })
  return !!single && single.segments.length === 1 && single.segments[0].id === 'q1'
})

const memory = buildMemoryAskContext(
  [
    claim('k1'),
    claim('k2', { status: 'needs_review' }),
    claim('k3', { status: 'superseded' }),
    claim('k4', { status: 'retracted' })
  ],
  'book'
)
assert('memory context keeps active/needs_review only', () => {
  return (
    !!memory &&
    memory.scope === 'book' &&
    memory.claims.length === 2 &&
    memory.claims.some((item) => item.id === 'k1') &&
    memory.claims.some((item) => item.id === 'k2')
  )
})

assert('memory context reports omitted when over budget', () => {
  const tight = buildMemoryAskContext(
    [claim('k1', { text: 'x'.repeat(200) }), claim('k2', { text: 'y'.repeat(200) })],
    'global',
    { maxChars: 250 }
  )
  return !!tight && tight.claims.length === 1 && tight.omitted === 1 && tight.scope === 'global'
})

assert('empty memory yields null', () => {
  return buildMemoryAskContext([claim('k1', { status: 'retracted' })], 'book') === null
})

console.log('\nAsk prompt layers')

const transcriptPrompt = transcriptAskPrompt({
  transcriptContext: context
} as unknown as AiChatPayload)
const memoryPrompt = memoryAskPrompt({ memoryContext: memory } as unknown as AiChatPayload)

assert('transcript prompt numbers segments as [T1] and flags edited text', () => {
  const body = transcriptPrompt.map((message) => message.content).join('\n')
  return (
    body.includes('[T1]') &&
    body.includes('[T4]') &&
    body.includes('人工改稿') &&
    body.includes('我自己改过的评论') &&
    body.includes('<oral-transcript>')
  )
})

assert('memory prompt numbers claims as [K1] and marks needs_review', () => {
  const body = memoryPrompt.map((message) => message.content).join('\n')
  return body.includes('[K1]') && body.includes('待复核') && body.includes('<my-memory>')
})

assert('prompts are empty without context', () => {
  const payload = {} as AiChatPayload
  return transcriptAskPrompt(payload).length === 0 && memoryAskPrompt(payload).length === 0
})

console.log('\nAsk context summary & citations')

const summary = summarizeAskContext({
  bookId: 'b-1',
  transcriptContext: context,
  memoryContext: memory
})

assert('summary maps [T1..] / [K1..] to ids and keeps counts', () => {
  return (
    !!summary &&
    summary.bookId === 'b-1' &&
    summary.sessionId === 's-ask' &&
    summary.transcriptRefs?.[0].index === 1 &&
    summary.transcriptRefs?.[0].segmentId === context!.segments[0].id &&
    summary.memoryRefs?.[0].index === 1 &&
    summary.memoryRefs?.[0].claimId === memory!.claims[0].id &&
    summary.memoryScope === 'book' &&
    typeof summary.generatedAt === 'string'
  )
})

assert('summary is null without any material', () => {
  return summarizeAskContext({ bookId: 'b-1' }) === null
})

assert('citation links convert [T]/[K] within range only', () => {
  const marked = withCitationLinks(
    '据 [T1] 与 [T9]，也见 [K1]、[K5] 和 [1]',
    [{ index: 1, bookId: 'b-1', bookTitle: '书', chapterIndex: 0, sentenceIndex: 0, content: '原文' }],
    [],
    0,
    { transcriptCount: 2, memoryCount: 2 }
  )
  return (
    marked.includes('[T1](#ting-ear-oral-T1)') &&
    marked.includes('[K1](#ting-ear-memory-K1)') &&
    marked.includes('[T9]') &&
    marked.includes('[K5]') &&
    marked.includes('[1](#ting-ear-citation-1)')
  )
})

assert('message mapping keeps askContext across reload', () => {
  const chat = toChatMessage({
    role: 'user',
    content: '这次口述怎么理解',
    id: 'u-1',
    askContext: summary || undefined
  } as never)
  const history = toHistoryMessages([
    {
      id: 'u-1',
      role: 'user',
      parts: [{ type: 'text', text: '这次口述怎么理解' }],
      createdAt: '2026-11-20T00:00:00.000Z',
      status: 'complete',
      askContext: summary || undefined
    }
  ])
  return (
    !!chat &&
    chat.askContext?.sessionId === 's-ask' &&
    history[0]?.askContext?.sessionId === 's-ask'
  )
})

console.log(`\nTranscript ask context: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
