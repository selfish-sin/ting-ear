/**
 * 分析遍纯函数测试：JSON 容错 / 原文锚定 / 模糊兜底。
 * Run: npx tsx tests/transcriptAnalysis.test.ts
 */
import {
  TranscriptAnalysisService,
  parseJson,
  resolveAnchor
} from '../electron/services/transcript-analysis'
import { computeTranscriptInputSignature } from '../src/utils/transcriptText'
import type { BookData, TranscriptSegment, TranscriptSession } from '../src/global'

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

const book = {
  id: 'b1',
  sentences: [
    '黄帝内经素问第一篇上古天真论。',
    '昔在黄帝，生而神灵，弱而能言。',
    '乃问于天师曰：余闻上古之人，春秋皆度百岁。',
    '今时之人不然也，以酒为浆，以妄为常。'
  ],
  chapters: [
    { title: '上古天真论', startIndex: 0, sentenceCount: 4 }
  ]
} as unknown as BookData

const ranges = [{ chapterIndex: 0, start: 0, end: 4 }]

console.log('\nTranscript analysis')

assert('parseJson tolerates code fences and prose around JSON', () => {
  const parsed = parseJson('好的，结果如下：\n```json\n{"segments":[{"id":"s1","intent":"comment"}],"summary":"ok"}\n```\n以上。')
  return parsed.segments?.length === 1 && parsed.summary === 'ok'
})

assert('parseJson returns empty object for invalid input', () => {
  const parsed = parseJson('not json')
  return !parsed.segments && !parsed.summary && !parsed.findings
})

assert('resolveAnchor finds exact sentence', () => {
  const anchor = resolveAnchor(book, ranges, '生而神灵，弱而能言')
  return (
    anchor?.sentenceIndex === 1 &&
    anchor.chapterIndex === 0 &&
    anchor.content.includes('生而神灵') &&
    anchor.chapterKey.startsWith('0:0:4')
  )
})

assert('resolveAnchor survives small ASR differences via fuzzy match', () => {
  const anchor = resolveAnchor(book, ranges, '今时之人不然矣 以酒为浆以妄为常')
  return anchor?.sentenceIndex === 3
})

assert('resolveAnchor returns undefined when quote is unrelated', () => {
  return resolveAnchor(book, ranges, '量子力学与广义相对论') === undefined
})

assert('resolveAnchor handles empty quote', () => {
  return resolveAnchor(book, ranges, '') === undefined
})

async function waitForDone(getSession: () => { analysis?: { status?: string } }): Promise<boolean> {
  for (let index = 0; index < 40; index++) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    const status = getSession().analysis?.status
    if (status && status !== 'running') return true
  }
  return false
}

async function runServiceTests(): Promise<void> {
  // 两章含同一句：验证锚定优先录音所在章，而不是全书第一处
  const twoChapterBook = {
    id: 'b-two',
    sentences: ['第一章开头。', '昔在黄帝，生而神灵。', '第二章开头。', '昔在黄帝，生而神灵。'],
    chapters: [
      { title: '第一章', startIndex: 0, sentenceCount: 2 },
      { title: '第二章', startIndex: 2, sentenceCount: 2 }
    ],
    structureMeta: { contentHash: 'hash-two' }
  } as unknown as BookData

  const baseSession = {
    id: 's-two',
    bookId: 'b-two',
    startTime: Date.now() - 60_000,
    startChapterKey: '1:2:2',
    bookContentHash: 'hash-two',
    navLog: [{ chapterKey: '1:2:2', chapterIndex: 1, title: '第二章', startIndex: 0, ts: 0 }],
    segments: [
      {
        id: 'seg-1',
        timeRange: [1000, 5000],
        chapterIndex: 1,
        chapterRef: '1:2:2',
        chapterTitle: '第二章',
        rawText: '这里讲的是天赋',
        status: 'transcribed',
        intent: 'comment'
      },
      {
        id: 'seg-2',
        timeRange: [0, 900],
        chapterIndex: 1,
        chapterRef: '1:2:2',
        chapterTitle: '第二章',
        rawText: '昔在黄帝生而神灵',
        status: 'transcribed',
        intent: 'reading'
      },
      {
        id: 'seg-3',
        timeRange: [6000, 8000],
        chapterIndex: 1,
        chapterRef: '1:2:2',
        chapterTitle: '第二章',
        rawText: '这句话到底怎么理解',
        status: 'transcribed',
        intent: 'question'
      }
    ],
    analysis: { summary: '', findings: [], status: 'idle' },
    engineId: 'test',
    revision: 1,
    schema: 1
  }

  let current = baseSession as unknown as TranscriptSession
  const transcript = {
    getSession: () => current,
    applyAnalysis: async (
      _bookId: string,
      _sessionId: string,
      analysis: unknown,
      patches: Array<{ id: string; patch: Record<string, unknown> }>
    ) => {
      current = {
        ...current,
        analysis: analysis as TranscriptSession['analysis'],
        segments: current.segments.map((segment) => {
          const patch = patches.find((item) => item.id === segment.id)
          return patch ? ({ ...segment, ...patch.patch } as TranscriptSegment) : segment
        })
      } as TranscriptSession
      return current
    }
  }

  let callCount = 0
  const service = new TranscriptAnalysisService({
    transcript: transcript as never,
    loadBook: async () => twoChapterBook,
    callText: async () => {
      callCount += 1
      if (callCount === 1) {
        return JSON.stringify({
          segments: [
            { id: 'seg-1', intent: 'comment', cleanedText: '这里讲的是天赋' },
            {
              id: 'seg-2',
              intent: 'reading',
              cleanedText: '昔在黄帝，生而神灵',
              anchorQuote: '生而神灵'
            },
            { id: 'seg-3', intent: 'question', cleanedText: '这句话到底怎么理解' }
          ]
        })
      }
      return JSON.stringify({
        summary: '关注天赋与提问',
        findings: [
          {
            text: '把生而神灵理解为天赋',
            kind: 'insight',
            anchorQuote: '生而神灵',
            segmentIds: ['seg-1', 'seg-2', 'ghost']
          },
          {
            text: '这句话到底怎么理解',
            kind: 'question',
            segmentIds: ['seg-3', 'seg-1']
          },
          {
            text: '没有口述出处的发现',
            kind: 'confusion',
            anchorQuote: '不存在的原文'
          }
        ]
      })
    },
    emit: () => undefined,
    log: () => undefined
  })

  const started = await service.run('b-two', 's-two')
  const done = await waitForDone(() => current)
  const findings = current.analysis?.findings || []
  const first = findings.find((item) => item.text === '把生而神灵理解为天赋')
  const second = findings.find((item) => item.text === '这句话到底怎么理解')
  const third = findings.find((item) => item.text === '没有口述出处的发现')

  assert('service: run starts and writes done analysis', () => started.status === 'started' && done)
  assert('oral source only keeps same-session comment/question segments', () => {
    return (
      first?.oralSource?.segmentIds.length === 1 &&
      first?.oralSource?.segmentIds[0] === 'seg-1' &&
      first?.oralSource?.sessionId === 's-two'
    )
  })
  assert('oral time range spans the referenced segments', () => {
    return second?.oralSource?.timeRange[0] === 1000 && second?.oralSource?.timeRange[1] === 8000
  })
  assert('text source prefers the recording chapter over the first duplicate sentence', () => {
    return (
      first?.textSource?.sentenceIndex === 3 &&
      first?.textSource?.chapterKey.startsWith('1:') === true &&
      first?.textSource?.bookContentHash === 'hash-two'
    )
  })
  assert('finding without oral source still gets a degraded text source', () => {
    return (
      third !== undefined &&
      third.oralSource === undefined &&
      third.textSource?.bookId === 'b-two' &&
      third.textSource?.sentenceIndex === undefined
    )
  })
  assert('legacy anchor field stays populated for compatibility', () => {
    return first?.anchor?.sentenceIndex === 3
  })

  console.log(`\nTranscript analysis: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

/** 生命周期：稳定 finding id / 墓碑不复活 / 失败保留上次成功 / 输入签名随改稿变化 */
async function runLifecycleTests(): Promise<void> {
  const chapterBook = {
    id: 'b-life',
    sentences: ['第一句原文。', '昔在黄帝，生而神灵。'],
    chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 2 }],
    structureMeta: { contentHash: 'hash-life' }
  } as unknown as BookData
  let current = {
    id: 's-life',
    bookId: 'b-life',
    startTime: Date.now() - 60_000,
    startChapterKey: '0:0:2',
    bookContentHash: 'hash-life',
    navLog: [{ chapterKey: '0:0:2', chapterIndex: 0, title: '第一章', startIndex: 0, ts: 0 }],
    segments: [
      {
        id: 'seg-a',
        timeRange: [0, 3000],
        chapterIndex: 0,
        chapterRef: '0:0:2',
        rawText: '我觉得这里是在讲天赋',
        status: 'transcribed',
        intent: 'comment'
      },
      {
        id: 'seg-b',
        timeRange: [3000, 6000],
        chapterIndex: 0,
        chapterRef: '0:0:2',
        rawText: '昔在黄帝生而神灵',
        status: 'transcribed',
        intent: 'reading'
      }
    ],
    analysis: undefined,
    engineId: 'test',
    revision: 1,
    schema: 1
  } as unknown as TranscriptSession
  const transcript = {
    getSession: () => current,
    applyAnalysis: async (
      _bookId: string,
      _sessionId: string,
      analysis: unknown,
      patches: Array<{ id: string; patch: Record<string, unknown> }>
    ) => {
      current = {
        ...current,
        analysis: analysis as TranscriptSession['analysis'],
        segments: current.segments.map((segment) => {
          const patch = patches.find((item) => item.id === segment.id)
          return patch ? ({ ...segment, ...patch.patch } as TranscriptSegment) : segment
        })
      } as TranscriptSession
      return current
    }
  }
  let failLoad = false
  const service = new TranscriptAnalysisService({
    transcript: transcript as never,
    loadBook: async () => (failLoad ? null : chapterBook),
    callText: async (messages) => {
      const prompt = messages[messages.length - 1].content
      if (prompt.includes('待判断的转写段')) {
        return JSON.stringify({
          segments: [
            { id: 'seg-a', intent: 'comment', cleanedText: '我觉得这里是在讲天赋' },
            { id: 'seg-b', intent: 'reading', cleanedText: '昔在黄帝，生而神灵', anchorQuote: '生而神灵' }
          ]
        })
      }
      return JSON.stringify({
        summary: '这次的小结',
        findings: [
          {
            text: '把生而神灵理解为天赋',
            kind: 'insight',
            anchorQuote: '生而神灵',
            segmentIds: ['seg-a']
          },
          { text: '第二个发现', kind: 'confusion', segmentIds: ['seg-a'] }
        ]
      })
    },
    emit: () => undefined,
    log: () => undefined
  })

  await service.run('b-life', 's-life')
  await waitForDone(() => current)
  const firstIds = (current.analysis?.findings || []).map((item) => item.id)
  const firstFingerprint = current.analysis?.inputFingerprint

  assert('success writes generatedAt and inputFingerprint', () => {
    return (
      current.analysis?.status === 'done' &&
      Boolean(current.analysis?.generatedAt) &&
      Boolean(firstFingerprint) &&
      firstIds.length === 2
    )
  })

  await check('finding ids stay stable across re-analysis', async () => {
    await service.run('b-life', 's-life')
    await waitForDone(() => current)
    const again = (current.analysis?.findings || []).map((item) => item.id)
    return again.join(',') === firstIds.join(',')
  })

  await check('removed findings stay removed after re-analysis (tombstone)', async () => {
    current = {
      ...current,
      analysis: { ...current.analysis!, removedFindingIds: [firstIds[0]] }
    }
    await service.run('b-life', 's-life')
    await waitForDone(() => current)
    const ids = (current.analysis?.findings || []).map((item) => item.id)
    return !ids.includes(firstIds[0]) && ids.includes(firstIds[1]) && current.analysis?.removedFindingIds?.includes(firstIds[0]) === true
  })

  assert('failed run keeps the previous successful result in lastSuccess', async () => {
    failLoad = true
    await service.run('b-life', 's-life')
    await waitForDone(() => current)
    return (
      current.analysis?.status === 'failed' &&
      current.analysis?.summary === '' &&
      current.analysis?.lastSuccess?.summary === '这次的小结' &&
      (current.analysis?.lastSuccess?.findings.length || 0) === 1
    )
  })

  assert('editing a segment changes the input signature, stored fingerprint stays', async () => {
    failLoad = false
    const before = computeTranscriptInputSignature({ segments: current.segments })
    current = {
      ...current,
      segments: current.segments.map((segment) =>
        segment.id === 'seg-a' ? { ...segment, editedText: '我认为这里讲的是天赋' } : segment
      )
    }
    const after = computeTranscriptInputSignature({ segments: current.segments })
    return before !== after && current.analysis?.inputFingerprint === firstFingerprint && before === firstFingerprint
  })

  console.log(`\nTranscript analysis lifecycle: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void runServiceTests().then(runLifecycleTests)
