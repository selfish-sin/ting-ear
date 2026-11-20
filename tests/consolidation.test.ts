/**
 * 伴读记忆整合内核测试：quote 校验 / 五动作 / 冲突互斥 / CASCADE / premises / 幂等。
 * Run: npx tsx tests/consolidation.test.ts
 */
import type {
  MemoryClaim,
  MemoryEvidence,
  MemoryFile,
  TranscriptAnalysis,
  TranscriptSegment,
  TranscriptSession
} from '../src/global'
import {
  applyConsolidationPlan,
  computeConsolidationFingerprint,
  isConsolidationComplete,
  parseConsolidationResponse,
  runConsolidation
} from '../electron/services/ai/consolidation'
import type { ConsolidationRunResult } from '../electron/services/ai/consolidation'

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

function segment(
  id: string,
  rawText: string,
  overrides: Partial<TranscriptSegment> = {}
): TranscriptSegment {
  return {
    id,
    timeRange: [0, 1000],
    rawText,
    status: 'corrected',
    intent: 'comment',
    chapterRef: 'ch-1',
    chapterTitle: '先验演绎',
    ...overrides
  }
}

function makeSession(
  segments: TranscriptSegment[],
  analysis?: Partial<TranscriptAnalysis>
): TranscriptSession {
  return {
    id: 's-1763672400000-a1b2c3d4',
    bookId: 'book-1',
    startTime: 1_763_672_400_000,
    startChapterKey: 'ch-1',
    bookContentHash: 'hash-1',
    navLog: [{ chapterKey: 'ch-1', chapterIndex: 0, title: '先验演绎', startIndex: 0, ts: 0 }],
    segments,
    analysis: {
      summary: '用户质疑先验演绎存在循环论证',
      findings: [{ id: 'f-1', text: '用户认为循环论证', kind: 'confusion' }],
      status: 'done',
      ...analysis
    },
    engineId: 'siliconflow',
    revision: 3,
    schema: 1
  }
}

function evidence(overrides: Partial<MemoryEvidence> = {}): MemoryEvidence {
  return {
    bookId: 'book-1',
    sessionId: 's-1763672400000-a1b2c3d4',
    segmentIds: ['seg-1'],
    chapterKey: 'ch-1',
    ...overrides
  }
}

function claim(id: string, overrides: Partial<MemoryClaim> = {}): MemoryClaim {
  return {
    id,
    bookId: 'book-1',
    chapterKey: 'ch-1',
    kind: 'stance',
    text: `旧主张 ${id}`,
    status: 'active',
    origin: 'model_inferred',
    confidence: 0.4,
    evidence: [evidence()],
    premises: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    userEdited: false,
    ...overrides
  }
}

function memoryFile(
  scope: 'book' | 'global',
  claims: MemoryClaim[],
  bookId: string | null = scope === 'book' ? 'book-1' : null
): MemoryFile {
  return {
    schemaVersion: 1,
    revision: 1,
    scope,
    bookId,
    updatedAt: '2026-11-20T00:00:00.000Z',
    claims
  }
}

const SESSION = makeSession([
  segment('seg-1', '我觉得康德这里就是在循环论证'),
  segment('seg-2', '纯粹理性批判的原文段落', { intent: 'reading' }),
  segment('seg-3', '先验演绎到底在说什么？', { intent: 'question' }),
  segment('seg-4', '这里他把先验统觉作为前提而非结论，我之前的判断不对'),
  segment('seg-5', '这段的校对文本', {
    intent: 'comment',
    correctedText: '这里是校对后的评论文本'
  }),
  segment('seg-6', '另一段评论', { chapterRef: 'ch-2', chapterTitle: '客观演绎' })
])

async function run(
  actions: unknown[],
  options: {
    book?: MemoryFile
    global?: MemoryFile
    session?: TranscriptSession
    raw?: string
  } = {}
): Promise<ConsolidationRunResult> {
  const book = options.book || memoryFile('book', [])
  const global = options.global || memoryFile('global', [])
  return runConsolidation({
    bookId: 'book-1',
    session: options.session || SESSION,
    bookMemory: book,
    globalMemory: global,
    callText: async () => options.raw ?? JSON.stringify({ actions })
  })
}

function applyScope(
  result: ConsolidationRunResult,
  file: MemoryFile,
  session: TranscriptSession = SESSION
) {
  const plan = result.prepared?.plans.find((item) => item.scope === file.scope)
  if (!plan) return null
  return applyConsolidationPlan(plan, session)(file)
}

function expAction(quote: string, segmentIds = ['seg-1'], text = '康德在先验演绎中循环论证') {
  return {
    op: 'EXP',
    claim: {
      bookId: 'book-1',
      kind: 'stance',
      text,
      origin: 'user_stated',
      evidence: [
        {
          sessionId: SESSION.id,
          segmentIds,
          quote
        }
      ]
    }
  }
}

async function main(): Promise<void> {
  console.log('\nConsolidation')

  await check('EXP：user_stated 通过精确 quote 校验，字段由程序重建', async () => {
    const result = await run([expAction('康德这里就是在循环论证')])
    const outcome = applyScope(result, memoryFile('book', []))
    const created = outcome?.file.claims[0]
    return (
      !!outcome &&
      outcome.applied === 1 &&
      !!created &&
      created.origin === 'user_stated' &&
      created.status === 'active' &&
      created.confidence === 0.7 &&
      created.evidence[0].quoteSource === 'raw' &&
      created.evidence[0].bookId === 'book-1' &&
      created.evidence[0].bookContentHash === 'hash-1' &&
      created.evidence[0].chapterTitle === '先验演绎' &&
      !!created.id.startsWith('c-')
    )
  })

  await check('quote 只在 reading 段 → origin 降级 model_inferred 但保留证据', async () => {
    const result = await run([
      {
        op: 'EXP',
        claim: {
          bookId: 'book-1',
          kind: 'understanding',
          text: '原文理解',
          origin: 'user_stated',
          evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-2'], quote: '纯粹理性批判的原文段落' }]
        }
      }
    ])
    const created = applyScope(result, memoryFile('book', []))?.file.claims[0]
    return !!created && created.origin === 'model_inferred' && created.evidence.length === 1 &&
      created.confidence === 0.4 && !created.evidence[0].quoteSource
  })

  await check('quote 在 evidence 之外的段出现 → 降级（不借用别段原文）', async () => {
    const result = await run([expAction('纯粹理性批判的原文段落', ['seg-1'])])
    const created = applyScope(result, memoryFile('book', []))?.file.claims[0]
    return !!created && created.origin === 'model_inferred' && !created.evidence[0].quote
  })

  await check('非连续多段不拼接匹配 → 降级', async () => {
    const result = await run([expAction('这里他把先验统觉作为前提而非结论', ['seg-1', 'seg-4'])])
    const created = applyScope(result, memoryFile('book', []))?.file.claims[0]
    return !!created && created.origin === 'model_inferred' && !created.evidence[0].quote
  })

  await check('仅命中 correctedText → quoteSource=corrected', async () => {
    const result = await run([expAction('这里是校对后的评论文本', ['seg-5'])])
    const created = applyScope(result, memoryFile('book', []))?.file.claims[0]
    return !!created && created.evidence[0].quoteSource === 'corrected'
  })

  await check('quote 命中人工稿 → quoteSource=user_edited，且仍算用户原话', async () => {
    const edited = makeSession([
      segment('seg-1', '康德这里就是在循环论证', { editedText: '我认为这里是天赋而非循环论证' })
    ])
    const result = await run([expAction('我认为这里是天赋而非循环论证', ['seg-1'])], {
      session: edited
    })
    const created = applyScope(result, memoryFile('book', []), edited)?.file.claims[0]
    return !!created && created.origin === 'user_stated' && created.evidence[0].quoteSource === 'user_edited'
  })

  await check('人工稿改变整合幂等指纹，未改稿保持原指纹', async () => {
    const base = makeSession([segment('seg-1', '康德这里就是在循环论证')])
    const edited = makeSession([
      segment('seg-1', '康德这里就是在循环论证', { editedText: '我认为这里是天赋' })
    ])
    const untouched = makeSession([segment('seg-1', '康德这里就是在循环论证')])
    return (
      computeConsolidationFingerprint(base) !== computeConsolidationFingerprint(edited) &&
      computeConsolidationFingerprint(base) === computeConsolidationFingerprint(untouched)
    )
  })

  await check('伪造 session/segment → 证据无效，动作丢弃（不写任何 claim）', async () => {
    const result = await run([
      {
        op: 'EXP',
        claim: {
          bookId: 'book-1',
          kind: 'stance',
          text: '伪造',
          origin: 'user_stated',
          evidence: [{ sessionId: 'other', segmentIds: ['seg-1'], quote: '康德这里就是在循环论证' }]
        }
      }
    ])
    const outcome = applyScope(result, memoryFile('book', []))
    return !!outcome && outcome.applied === 0 && outcome.file.claims.length === 0 && outcome.dropped.length === 1
  })

  await check('模型传 status/confidence/predecessor 一律忽略', async () => {
    const result = await run([
      {
        op: 'EXP',
        claim: {
          bookId: 'book-1',
          kind: 'stance',
          text: '尝试注入字段',
          origin: 'model_inferred',
          status: 'resolved',
          confidence: 0.99,
          predecessor: 'hack',
          evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }]
        }
      }
    ])
    const created = applyScope(result, memoryFile('book', []))?.file.claims[0]
    return (
      !!created &&
      created.status === 'active' &&
      created.confidence === 0.4 &&
      created.predecessor === undefined
    )
  })

  await check('REV：只有朗读原文的出处不能修正用户立场', async () => {
    const old = claim('c-old')
    const file = memoryFile('book', [old])
    const result = await run([{
      op: 'REV',
      targetId: old.id,
      claim: {
        bookId: 'book-1',
        kind: 'understanding',
        text: '把书里的说法归给了用户',
        origin: 'model_inferred',
        evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-2'] }]
      }
    }], { book: file })
    const outcome = applyScope(result, file)
    return outcome?.file.claims.length === 1 && outcome.file.claims[0].status === 'active'
  })

  await check('REV：旧条目 superseded，新条目 predecessor=targetId', async () => {
    const old = claim('c-old', { text: '旧判断：循环论证', evidence: [evidence()] })
    const result = await run(
      [
        {
          op: 'REV',
          targetId: 'c-old',
          claim: {
            bookId: 'book-1',
            kind: 'understanding',
            text: '修正：先验统觉是前提而非结论',
            origin: 'user_stated',
            evidence: [
              {
                sessionId: SESSION.id,
                segmentIds: ['seg-4'],
                quote: '我之前的判断不对'
              }
            ]
          }
        }
      ],
      { book: memoryFile('book', [old]) }
    )
    const outcome = applyScope(result, memoryFile('book', [old]))
    const retired = outcome?.file.claims.find((item) => item.id === 'c-old')
    const created = outcome?.file.claims.find((item) => item.id !== 'c-old')
    return (
      !!outcome &&
      retired?.status === 'superseded' &&
      retired?.text === '旧判断：循环论证' &&
      created?.status === 'active' &&
      created?.predecessor === 'c-old' &&
      created?.origin === 'user_stated'
    )
  })

  await check('userEdited 旧条目：文本不变但状态可迁', async () => {
    const old = claim('c-edited', { text: '用户改过的文本', userEdited: true })
    const result = await run(
      [
        {
          op: 'CON',
          targetId: 'c-edited',
          evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-4'] }]
        }
      ],
      { book: memoryFile('book', [old]) }
    )
    const outcome = applyScope(result, memoryFile('book', [old]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-edited')
    return target?.status === 'retracted' && target?.text === '用户改过的文本'
  })

  await check('CON 无本轮口述段支撑 → 保留原状态', async () => {
    const old = claim('c-nosupport')
    const result = await run([{ op: 'CON', targetId: 'c-nosupport' }], {
      book: memoryFile('book', [old])
    })
    const outcome = applyScope(result, memoryFile('book', [old]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-nosupport')
    return target?.status === 'active' && outcome?.applied === 0
  })

  await check('RES：confusion 被解答并合并解答证据', async () => {
    const confusion = claim('c-confusion', { kind: 'confusion', text: '这里没读懂' })
    const result = await run(
      [
        {
          op: 'RES',
          targetId: 'c-confusion',
          evidence: [
            {
              sessionId: SESSION.id,
              segmentIds: ['seg-4'],
              quote: '我之前的判断不对'
            }
          ]
        }
      ],
      { book: memoryFile('book', [confusion]) }
    )
    const outcome = applyScope(result, memoryFile('book', [confusion]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-confusion')
    return (
      target?.status === 'resolved' &&
      target?.evidence.length === 2 &&
      // 同 session 同章只算一个独立来源组（直接原话组）→ 0.70
      target?.confidence === 0.7
    )
  })

  await check('RES 对 understanding/stance 丢弃', async () => {
    const stance = claim('c-stance', { kind: 'stance' })
    const result = await run(
      [{ op: 'RES', targetId: 'c-stance', evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-4'] }] }],
      { book: memoryFile('book', [stance]) }
    )
    const outcome = applyScope(result, memoryFile('book', [stance]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-stance')
    return target?.status === 'active' && outcome?.dropped[0]?.reason === 'invalid_kind'
  })

  await check('DUP：只刷新 updatedAt，不新增条目', async () => {
    const old = claim('c-dup')
    const result = await run([{ op: 'DUP', targetId: 'c-dup' }], {
      book: memoryFile('book', [old])
    })
    const outcome = applyScope(result, memoryFile('book', [old]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-dup')
    return (
      outcome?.file.claims.length === 1 &&
      target?.updatedAt !== old.updatedAt &&
      target?.confidence === old.confidence
    )
  })

  await check('同目标冲突：REV > CON > RES > DUP，同 op 取第一条', async () => {
    const old = claim('c-conflict', { kind: 'question' })
    const result = await run(
      [
        { op: 'DUP', targetId: 'c-conflict' },
        { op: 'RES', targetId: 'c-conflict', evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-3'] }] },
        { op: 'CON', targetId: 'c-conflict', evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-4'] }] },
        {
          op: 'REV',
          targetId: 'c-conflict',
          claim: {
            bookId: 'book-1',
            kind: 'understanding',
            text: '修正后',
            origin: 'model_inferred',
            evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }]
          }
        }
      ],
      { book: memoryFile('book', [old]) }
    )
    const outcome = applyScope(result, memoryFile('book', [old]))
    const target = outcome?.file.claims.find((item) => item.id === 'c-conflict')
    const created = outcome?.file.claims.find((item) => item.predecessor === 'c-conflict')
    return (
      target?.status === 'superseded' &&
      !!created &&
      outcome?.dropped.filter((item) => item.reason === 'conflict_dropped').length === 3
    )
  })

  await check('目标不在模型所见快照 → not_visible（不越权操作）', async () => {
    const old = claim('c-hidden')
    const result = await run([{ op: 'DUP', targetId: 'c-hidden' }], {
      book: memoryFile('book', [old])
    })
    // 手工构造一个不含该目标快照的计划，模拟模型编造未见过的 id
    const plan = result.prepared?.plans[0]
    if (!plan) return false
    plan.snapshot = {}
    const outcome = applyConsolidationPlan(plan, SESSION)(memoryFile('book', [old]))
    return outcome.applied === 0 && outcome.dropped[0]?.reason === 'not_visible' &&
      outcome.skipWrite === true && !isConsolidationComplete(outcome.file, SESSION.id, plan.receipt.inputFingerprint)
  })

  await check('迟到动作：目标 text 已变 → stale_target', async () => {
    const old = claim('c-stale', { text: '模型看到的文本' })
    const result = await run([{ op: 'DUP', targetId: 'c-stale' }], {
      book: memoryFile('book', [old])
    })
    const plan = result.prepared?.plans[0]
    if (!plan) return false
    const changed = memoryFile('book', [claim('c-stale', { text: '用户已经改过' })])
    const outcome = applyConsolidationPlan(plan, SESSION)(changed)
    return outcome.applied === 0 && outcome.dropped[0]?.reason === 'stale_target'
  })

  await check('CASCADE：A 被 REV 后 premises=[A] 的 B → needs_review（userEdited 也标）', async () => {
    const a = claim('c-a', { text: '前提结论' })
    const b = claim('c-b', { premises: ['c-a'], userEdited: true, text: '依赖 A 的判断' })
    const result = await run(
      [
        {
          op: 'REV',
          targetId: 'c-a',
          claim: {
            bookId: 'book-1',
            kind: 'understanding',
            text: '新结论',
            origin: 'model_inferred',
            evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }],
            premises: []
          }
        }
      ],
      { book: memoryFile('book', [a, b]) }
    )
    const outcome = applyScope(result, memoryFile('book', [a, b]))
    const dependent = outcome?.file.claims.find((item) => item.id === 'c-b')
    return dependent?.status === 'needs_review' && dependent?.text === '依赖 A 的判断'
  })

  await check('RES 不触发 CASCADE，needs_review 不产生第二轮', async () => {
    const confusion = claim('c-res', { kind: 'confusion' })
    const dependent = claim('c-dep', { premises: ['c-res'] })
    const result = await run(
      [{ op: 'RES', targetId: 'c-res', evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-3'] }] }],
      { book: memoryFile('book', [confusion, dependent]) }
    )
    const outcome = applyScope(result, memoryFile('book', [confusion, dependent]))
    const dep = outcome?.file.claims.find((item) => item.id === 'c-dep')
    return outcome?.file.claims.find((item) => item.id === 'c-res')?.status === 'resolved' && dep?.status === 'active'
  })

  await check('premises：幻觉/重复/自依赖剔除，合法前提保留', async () => {
    const valid = claim('c-p1')
    const result = await run(
      [
        {
          op: 'EXP',
          claim: {
            bookId: 'book-1',
            kind: 'understanding',
            text: '依赖某条旧认知',
            origin: 'model_inferred',
            evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }],
            premises: ['c-p1', 'c-p1', 'ghost', 'c-p1']
          }
        }
      ],
      { book: memoryFile('book', [valid]) }
    )
    const created = applyScope(result, memoryFile('book', [valid]))?.file.claims.find(
      (item) => item.id !== 'c-p1'
    )
    return !!created && created.premises.length === 1 && created.premises[0] === 'c-p1'
  })

  await check('全局 CON/DUP 不被跨文件误杀', async () => {
    const globalClaim = claim('g-1', { bookId: null, chapterKey: undefined })
    const result = await run(
      [{ op: 'DUP', targetId: 'g-1' }],
      { global: memoryFile('global', [globalClaim]) }
    )
    const plan = result.prepared?.plans.find((item) => item.scope === 'global')
    if (!plan) return false
    const outcome = applyConsolidationPlan(plan, SESSION)(memoryFile('global', [globalClaim]))
    return outcome.applied === 1 && outcome.file.claims[0].bookId === null
  })

  await check('REV scope 不一致（书级 target + 全局新 claim）→ 丢弃', async () => {
    const old = claim('c-scope')
    const result = await run(
      [
        {
          op: 'REV',
          targetId: 'c-scope',
          claim: {
            bookId: null,
            kind: 'understanding',
            text: '跨 scope',
            origin: 'model_inferred',
            evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }]
          }
        }
      ],
      { book: memoryFile('book', [old]) }
    )
    return (
      result.ok &&
      (result.prepared?.plans.length || 0) === 0 &&
      result.prepared?.dropped.some((item) => item.reason === 'scope_violation') === true
    )
  })

  await check('根 JSON 无效 → parse_error，整轮不写', async () => {
    const result = await run([], { raw: 'not json at all' })
    return !result.ok && result.code === 'parse_error' && !result.prepared
  })

  await check('actions=[] 合法（无变化）', async () => {
    const result = await run([])
    return result.ok && !!result.prepared && result.prepared.plans.length === 0
  })

  await check('超过 12 个动作截断并记 action_budget_exceeded', async () => {
    const actions = Array.from({ length: 14 }, (_, index) => ({
      op: 'EXP',
      claim: {
        bookId: 'book-1',
        kind: 'stance',
        text: `主张 ${index}`,
        origin: 'model_inferred',
        evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-1'] }]
      }
    }))
    const result = await run(actions)
    const parsed = parseConsolidationResponse(JSON.stringify({ actions }))
    return (
      parsed.ok &&
      parsed.actions.length === 12 &&
      parsed.dropped.filter((item) => item.reason === 'action_budget_exceeded').length === 2 &&
      !!result.prepared
    )
  })

  await check('幂等：指纹排除 finding id，A→B→A 各自独立', async () => {
    const base = makeSession([segment('seg-1', '评论一')])
    const otherFindings = makeSession([segment('seg-1', '评论一')], {
      findings: [{ id: 'f-different', text: '用户认为循环论证', kind: 'confusion' }]
    })
    const fingerprintA = computeConsolidationFingerprint(base)
    const fingerprintSame = computeConsolidationFingerprint(otherFindings)
    const changed = makeSession([segment('seg-1', '评论二')])
    const fingerprintB = computeConsolidationFingerprint(changed)
    return (
      fingerprintA === fingerprintSame &&
      fingerprintA !== fingerprintB &&
      fingerprintA.length === 16
    )
  })

  await check('isConsolidationComplete 只认同 session + 同指纹', async () => {
    const result = await run([{ op: 'DUP', targetId: 'c-done' }], {
      book: memoryFile('book', [claim('c-done')])
    })
    const outcome = applyScope(result, memoryFile('book', [claim('c-done')]))
    if (!outcome) return false
    const fingerprint = result.prepared?.inputFingerprint as string
    return (
      isConsolidationComplete(outcome.file, SESSION.id, fingerprint) &&
      !isConsolidationComplete(outcome.file, SESSION.id, 'other')
    )
  })

  await check('全局 EXP 不接受 chapterKey（程序清空）', async () => {
    const result = await run([
      {
        op: 'EXP',
        claim: {
          bookId: null,
          chapterKey: 'ch-1',
          kind: 'understanding',
          text: '跨书阅读倾向',
          origin: 'model_inferred',
          evidence: [{ sessionId: SESSION.id, segmentIds: ['seg-6'] }]
        }
      }
    ])
    const plan = result.prepared?.plans.find((item) => item.scope === 'global')
    if (!plan) return false
    const outcome = applyConsolidationPlan(plan, SESSION)(memoryFile('global', []))
    const created = outcome.file.claims[0]
    return !!created && created.bookId === null && created.chapterKey === undefined
  })

  await check('无小结/无发现/无评论提问 → skipped，不调用模型', async () => {
    let called = false
    const empty = makeSession([segment('seg-2', '朗读原文', { intent: 'reading', chapterRef: 'ch-1' })], {
      summary: '',
      findings: []
    })
    const result = await runConsolidation({
      bookId: 'book-1',
      session: empty,
      bookMemory: memoryFile('book', []),
      globalMemory: memoryFile('global', []),
      callText: async () => {
        called = true
        return '{"actions":[]}'
      }
    })
    return result.ok === true && result.skipped === true && called === false
  })

  console.log(`\nConsolidation: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

void main()
