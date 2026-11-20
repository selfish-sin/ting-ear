/**
 * 对话 prompt 预算：60000 字符必须是硬上限（长历史/超长提问都不能顶破）。
 * Run: npx tsx tests/promptBudget.test.ts
 */
import assert from 'node:assert/strict'
import type { AiChatPayload, AiSettings } from '../src/global'
import { mergeAiSettings } from '../src/aiSettings'
import {
  buildPromptMessages,
  enforcePromptBudget,
  MAX_PROMPT_CHARS,
  type PromptBudgetReport
} from '../electron/services/ai/chat-prompt'

console.log('\nPrompt budget')

const settings: AiSettings = mergeAiSettings()

function totalChars(messages: Array<{ content: string }>): number {
  return messages.reduce((sum, m) => sum + m.content.length, 0)
}

function firstQuestion(): AiChatPayload {
  return {
    bookId: 'probe-book',
    bookTitle: '评审样书',
    messages: [{ role: 'user', content: '我想知道这本书讲了什么？' }]
  } as unknown as AiChatPayload
}

void (async () => {
  // === 1. 长历史不再顶破预算 ===
  const longHistory = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: `${i}-${'字'.repeat(9997)}`
  }))
  const payload = {
    bookId: 'probe-book',
    bookTitle: '评审样书',
    messages: [...longHistory, { role: 'user', content: '最后一个问题：总结一下' }]
  } as unknown as AiChatPayload
  const budgetInfo: { historyDropped?: number; historyClipped?: number } = {}
  const built = buildPromptMessages(settings, payload, [], [], budgetInfo)
  assert.ok(
    totalChars(built) <= MAX_PROMPT_CHARS,
    `prompt 必须 ≤ ${MAX_PROMPT_CHARS}，实际 ${totalChars(built)}`
  )
  // 当前提问必须完整保留
  assert.equal(built[built.length - 1].content, '最后一个问题：总结一下')
  // 被省略的内容要有可见说明，不能静默缩水
  assert.ok(
    built.some((m) => m.content.includes('已省略更早的')),
    '省略历史时必须留下说明'
  )
  assert.ok((budgetInfo.historyDropped ?? 0) > 0)
  console.log(`  ok long history trimmed: ${totalChars(built)} chars, dropped ${budgetInfo.historyDropped}`)

  // === 2. 单条超长提问也要压到预算内，且保留头尾 ===
  const head = '开头：请分析以下内容。'
  const tail = '结尾：请给出结论。'
  const giant = {
    bookId: 'probe-book',
    bookTitle: '评审样书',
    messages: [{ role: 'user', content: `${head}${'中'.repeat(70000)}${tail}` }]
  } as unknown as AiPromptPayloadLike
  const builtGiant = buildPromptMessages(settings, giant as unknown as AiChatPayload)
  assert.ok(totalChars(builtGiant) <= MAX_PROMPT_CHARS, `超长提问必须被压缩，实际 ${totalChars(builtGiant)}`)
  const question = builtGiant[builtGiant.length - 1].content
  assert.ok(question.startsWith(head.slice(0, 4)), '头段要保留')
  assert.ok(question.endsWith(tail.slice(-4)), '尾段要保留')
  console.log(`  ok oversized question clipped to ${question.length} chars`)

  // === 3. 正常长度请求不被改动 ===
  const short = buildPromptMessages(settings, firstQuestion())
  assert.ok(totalChars(short) <= MAX_PROMPT_CHARS)
  assert.equal(short[short.length - 1].content, '我想知道这本书讲了什么？')
  console.log('  ok short prompt passes through untouched')

  // === 4. enforcePromptBudget 直接契约：保留系统消息与最近历史 ===
  const messages = [
    { role: 'system' as const, content: 'system-policy' },
    { role: 'user' as const, content: 'old-' + 'a'.repeat(3000) },
    { role: 'assistant' as const, content: 'recent-answer' },
    { role: 'user' as const, content: 'current-question' }
  ]
  const report: PromptBudgetReport = { droppedMessages: 0, clippedMessages: 0 }
  const squeezed = enforcePromptBudget(messages, 2800, report)
  assert.ok(totalChars(squeezed) <= 2800, `实际 ${totalChars(squeezed)}`)
  assert.equal(squeezed[0].content, 'system-policy')
  assert.equal(squeezed[squeezed.length - 1].content, 'current-question')
  assert.equal(squeezed[squeezed.length - 2].content, 'recent-answer', '最近一轮优先保留')
  assert.ok(report.clippedMessages >= 1, '放不下的旧消息被压缩而不是原样顶破')
  console.log('  ok enforcePromptBudget keeps system + latest turn and compresses the oldest')

  // 多条旧消息：装不下的整条省略（不是全压缩）
  const manyOld = [
    { role: 'system' as const, content: 'sys' },
    ...Array.from({ length: 4 }, (_, i) => ({
      role: 'user' as const,
      content: `old${i}-` + 'b'.repeat(1200)
    })),
    { role: 'user' as const, content: 'current' }
  ]
  const report2: PromptBudgetReport = { droppedMessages: 0, clippedMessages: 0 }
  const squeezed2 = enforcePromptBudget(manyOld, 3200, report2)
  assert.ok(totalChars(squeezed2) <= 3200, `实际 ${totalChars(squeezed2)}`)
  assert.ok(report2.droppedMessages >= 1, '较早的消息应被整条省略')
  assert.equal(squeezed2[squeezed2.length - 1].content, 'current')
  console.log('  ok older history messages are dropped whole when they cannot fit')

  // === 5. 未超预算时原样返回（不无谓改写） ===
  const identity = enforcePromptBudget([{ role: 'user', content: 'hi' }], 100)
  assert.equal(identity.length, 1)
  assert.equal(identity[0].content, 'hi')

  console.log('Prompt budget result: 5 passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})

type AiPromptPayloadLike = { bookId: string; bookTitle: string; messages: Array<{ role: 'user'; content: string }> }
