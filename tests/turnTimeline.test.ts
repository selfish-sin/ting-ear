import assert from 'node:assert/strict'
import { TurnTimeline } from '../electron/services/ai/turn-timeline'
import { assignWebCiteKeys, withCitationLinks } from '../src/utils/aiCitations'
import {
  applyChunkToSteps,
  applyToolTracesToSteps,
  hydrateTurnSteps
} from '../src/utils/aiTurnSteps'
import { toolsSystemPrompt } from '../electron/services/ai/tool-registry'
import { toWebSourceRefs } from '../electron/services/ai/source-utils'

console.log('\nTurn timeline + citations')

{
  const timeline = new TurnTimeline()
  timeline.pushReasoning('先想')
  timeline.pushReasoning('一步')
  timeline.startTool({
    id: 'call_1',
    name: 'web_search',
    ok: true,
    summary: '调用中…',
    phase: 'running'
  })
  timeline.finishTool('call_1', {
    id: 'call_1',
    name: 'web_search',
    ok: true,
    summary: '命中 2 条',
    phase: 'done'
  })
  timeline.pushText('结论')
  timeline.pushText('在此')
  assert.deepEqual(
    timeline.steps.map((s) => s.type),
    ['reasoning', 'tool', 'text']
  )
  assert.equal(timeline.reasoningContent(), '先想一步')
  assert.equal(timeline.textContent(), '结论在此')
  assert.equal(timeline.steps[1].type === 'tool' && timeline.steps[1].trace.phase, 'done')
  console.log('  ok timeline keeps think → tool → text order')
}

{
  const steps = applyChunkToSteps([], { reasoning: '想' })
  const next = applyChunkToSteps(steps, { text: '答' })
  const withTool = applyToolTracesToSteps(next, [
    { id: 't1', name: 'web_search', ok: true, phase: 'running', summary: '调用中…' }
  ])
  const done = applyToolTracesToSteps(withTool, [
    { id: 't1', name: 'web_search', ok: true, phase: 'done', summary: '命中 1 条' }
  ])
  assert.equal(done.filter((s) => s.type === 'tool').length, 1)
  assert.equal(done.find((s) => s.type === 'tool')?.trace.phase, 'done')
  console.log('  ok renderer merges running tool into the same step')
}

{
  const hydrated = hydrateTurnSteps({
    reasoning: '旧思考',
    toolTraces: [{ name: 'search_book', ok: true, summary: '命中 1 条' }],
    content: '旧回答 [1]'
  })
  assert.deepEqual(
    hydrated.map((s) => s.type),
    ['reasoning', 'tool', 'text']
  )
  console.log('  ok hydrates legacy messages into a timeline')
}

{
  const web = assignWebCiteKeys([
    {
      index: 1,
      title: '网页',
      url: 'https://a.example',
      snippet: 's',
      provider: 'ddg',
      sourceType: '网页',
      fetchedAt: '2026-01-01T00:00:00.000Z'
    },
    {
      index: 2,
      title: '论文',
      url: 'https://b.example',
      snippet: 's',
      provider: 'semantic-scholar',
      sourceType: '学术',
      fetchedAt: '2026-01-01T00:00:00.000Z'
    }
  ])
  assert.equal(web[0].citeKey, 'W1')
  assert.equal(web[1].citeKey, 'A1')
  const linked = withCitationLinks('见 [1] 与 [W1] 和 [A1]', [{
    index: 1,
    memoryId: 'm',
    content: '原文',
    source: 's',
    score: 1,
    bookId: 'b',
    chapterIndex: 0,
    chapterTitle: '一'
  }], web)
  assert.match(linked, /#ting-ear-citation-1/)
  assert.match(linked, /#ting-ear-web-W1/)
  assert.match(linked, /#ting-ear-web-A1/)
  console.log('  ok citation rewriter handles [N]/[W]/[A]')
}

{
  const refs = toWebSourceRefs([
    {
      title: '网页',
      url: 'https://a.example',
      snippet: 's',
      provider: 'ddg',
      sourceType: '网页',
      fetchedAt: '2026-01-01T00:00:00.000Z'
    }
  ])
  assert.equal(refs[0].citeKey, 'W1')
  const hint = toolsSystemPrompt(['web_search', 'academic_search'])
  assert.match(hint?.content || '', /\[W1\]/)
  assert.match(hint?.content || '', /\[A1\]/)
  console.log('  ok tool prompt asks for [W1]/[A1] cites')
}

console.log('Turn timeline result: passed')
