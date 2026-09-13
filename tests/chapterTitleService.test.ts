import assert from 'node:assert/strict'
import type { AiLlmSettings, AiPromptMessage } from '../src/global'
import {
  generateChapterTitles,
  normalizeChapterTitleItems,
  parseChapterTitleOutput,
  type CallText,
  type ChapterTitleRequestItem
} from '../electron/services/ai/chapter-title'

const fakeEngine = { baseUrl: 'http://localhost', model: 'test-model' } as AiLlmSettings

function makeItem(index: number, sampleText = 'x'.repeat(60)): ChapterTitleRequestItem {
  return { index, title: '未命名', sampleText, sentenceCount: 100 }
}

async function run(): Promise<void> {
  console.log('\nAI chapter title service')
  let passed = 0
  const test = (name: string, runCase: () => void): void => {
    runCase()
    passed++
    console.log(`  ok ${name}`)
  }
  const testAsync = async (name: string, runCase: () => Promise<void>): Promise<void> => {
    await runCase()
    passed++
    console.log(`  ok ${name}`)
  }

  // ── normalizeChapterTitleItems ────────────────────────────

  test('normalize: valid items pass and sampleText is clamped', () => {
    const items = normalizeChapterTitleItems([
      { index: 0, title: '未命名', sampleText: 'x'.repeat(500), sentenceCount: 120 },
      { index: 3, title: '巨章（第二部分）', sampleText: '内容', sentenceCount: 0 }
    ])
    assert.ok(items)
    assert.equal(items.length, 2)
    assert.equal(items[0].sampleText.length, 400, 'sampleText clamped to 400')
    assert.equal(items[1].index, 3)
  })

  test('normalize: rejects invalid payloads', () => {
    assert.equal(normalizeChapterTitleItems(null), null)
    assert.equal(normalizeChapterTitleItems('x'), null)
    assert.equal(normalizeChapterTitleItems([]), null)
    assert.equal(
      normalizeChapterTitleItems([{ index: -1, title: 't', sampleText: 's', sentenceCount: 1 }]),
      null
    )
    assert.equal(
      normalizeChapterTitleItems([{ index: 1.5, title: 't', sampleText: 's', sentenceCount: 1 }]),
      null
    )
    assert.equal(normalizeChapterTitleItems([{ index: 0, title: 't', sampleText: 's' }]), null)
    assert.equal(
      normalizeChapterTitleItems([{ index: 0, title: 't', sampleText: 's', sentenceCount: -1 }]),
      null
    )
    assert.equal(normalizeChapterTitleItems([null]), null)
    assert.equal(
      normalizeChapterTitleItems(
        Array.from({ length: 501 }, (_, i) => ({ index: i, title: 't', sampleText: 's', sentenceCount: 1 }))
      ),
      null
    )
  })

  // ── parseChapterTitleOutput ───────────────────────────────

  test('parse: clean titles pass through', () => {
    assert.equal(parseChapterTitleOutput('离别'), '离别')
    assert.equal(parseChapterTitleOutput('  风起云涌  '), '风起云涌')
    assert.equal(parseChapterTitleOutput('"少年与海"'), '少年与海')
    assert.equal(parseChapterTitleOutput('「告别」'), '告别')
    assert.equal(parseChapterTitleOutput('《归途》'), '归途')
  })

  test('parse: strips numbering prefixes', () => {
    assert.equal(parseChapterTitleOutput('第一章 离别'), '离别')
    assert.equal(parseChapterTitleOutput('第十二章：风起'), '风起')
    assert.equal(parseChapterTitleOutput('1. 离别'), '离别')
    assert.equal(parseChapterTitleOutput('一、告别'), '告别')
  })

  test('parse: rejects non-original shapes (idempotency guard)', () => {
    assert.equal(parseChapterTitleOutput('未命名'), null, 'placeholder output rejected')
    assert.equal(parseChapterTitleOutput('第一部分'), null, 'pseudo number rejected')
    assert.equal(parseChapterTitleOutput('离别（第二部分）'), null, 'part-suffix shape rejected')
    assert.equal(parseChapterTitleOutput('第一章 · 第二章'), null, 'merged-join shape rejected')
    assert.equal(parseChapterTitleOutput('好'), null, 'too short rejected')
    assert.equal(parseChapterTitleOutput(''), null)
    assert.equal(
      parseChapterTitleOutput('这是一个非常非常非常非常长的章节标题输出'),
      '这是一个非常非常非常非常长的章节',
      'clamped to 16 chars'
    )
  })

  // ── generateChapterTitles（注入 mock LLM）──────────────────

  await testAsync('batch: all succeed, results aligned by index', async () => {
    let n = 0
    const callText: CallText = async (_engine, _messages: AiPromptMessage[]) => {
      n++
      return `标题${n}`
    }
    const results = await generateChapterTitles(
      fakeEngine,
      '测试书',
      [makeItem(0), makeItem(1), makeItem(2)],
      new AbortController().signal,
      callText
    )
    assert.equal(results.length, 3)
    assert.deepEqual(
      results.map((r) => r.title),
      ['标题1', '标题2', '标题3']
    )
    assert.equal(n, 3)
  })

  await testAsync('batch: single failure does not affect others', async () => {
    let call = 0
    const callText: CallText = async () => {
      call++
      if (call === 2) throw new Error('boom')
      return '好标题'
    }
    const results = await generateChapterTitles(
      fakeEngine,
      '测试书',
      [makeItem(0), makeItem(1), makeItem(2)],
      new AbortController().signal,
      callText
    )
    assert.equal(results.length, 3)
    assert.equal(results[0].title, '好标题')
    assert.equal(results[1].title, undefined)
    assert.match(results[1].error || '', /boom/)
    assert.equal(results[2].title, '好标题')
  })

  await testAsync('batch: short sample fails fast without LLM call', async () => {
    let called = 0
    const callText: CallText = async () => {
      called++
      return '不应被调用'
    }
    const results = await generateChapterTitles(
      fakeEngine,
      '测试书',
      [makeItem(0, '太短')],
      new AbortController().signal,
      callText
    )
    assert.equal(called, 0)
    assert.match(results[0].error || '', /样本过短/)
  })

  await testAsync('batch: aborted signal stops dispatch and fills cancelled errors', async () => {
    const ac = new AbortController()
    ac.abort()
    const callText: CallText = async () => '好标题'
    const results = await generateChapterTitles(
      fakeEngine,
      '测试书',
      [makeItem(0), makeItem(1)],
      ac.signal,
      callText
    )
    assert.equal(results.length, 2)
    assert.ok(results.every((r) => !r.title && /取消/.test(r.error || '')))
  })

  console.log(`\n${passed} tests passed`)
}

void run()
