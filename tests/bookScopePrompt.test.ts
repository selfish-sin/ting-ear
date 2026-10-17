import assert from 'node:assert/strict'
import { buildPromptMessages } from '../electron/services/ai/ai-service'
import { AI_DEFAULTS } from '../src/aiSettings'
import type { AiChatPayload, AiSourceRef } from '../src/global'

/**
 * 全书模式（scope=book）的 prompt 契约：
 * - 只用整本检索返回的原文证据作答，不再注入「全书大纲层」（2026-10-18 移除）
 * - 不注入当前章正文（即使渲染层误传 injectFullText）
 * 本章模式行为不变：注入本章正文，且从不出现大纲层。
 */

function payload(text: string): AiChatPayload {
  return {
    bookId: 'book-1',
    bookTitle: '测试书',
    currentChapterIndex: 1,
    messages: [{ role: 'user', content: text }]
  }
}

const evidence: AiSourceRef = {
  index: 1,
  memoryId: 'm1',
  content: '原文片段：第二章讲冲突升级。',
  source: 'book',
  score: 0.9,
  bookId: 'book-1',
  chapterIndex: 1,
  chapterTitle: '第二章'
}

console.log('\nBook-scope conversation prompt (全书模式)')

const bookPayload: AiChatPayload = {
  ...payload('整本书的冲突是怎么升级的'),
  scope: 'book',
  injectFullText: true,
  fullText: '当前章正文，不应出现'
}
const bookMessages = buildPromptMessages(AI_DEFAULTS, bookPayload, [evidence])
assert.ok(
  !bookMessages.some((message) => message.content.includes('<book-outline>')),
  '全书模式不再注入大纲层'
)
assert.ok(
  !bookMessages.some((message) => message.content.includes('每章的内容简述')),
  '大纲层文案不再出现'
)
assert.ok(!bookMessages.some((message) => message.content.includes('<chapter-full-text>')))
assert.ok(!bookMessages.some((message) => message.content.includes('不应出现')))
assert.ok(
  bookMessages.some((message) => message.content.includes('原文片段：第二章讲冲突升级。')),
  '整本检索证据照常进 prompt'
)
console.log('  ok book scope: retrieval evidence only, no outline layer, no chapter full text')

const chapterPayload: AiChatPayload = {
  ...payload('请总结这段'),
  injectFullText: true,
  fullText: '本章正文'
}
const chapterMessages = buildPromptMessages(AI_DEFAULTS, chapterPayload)
assert.ok(chapterMessages.some((message) => message.content.includes('<chapter-full-text>')))
assert.ok(chapterMessages.some((message) => message.content.includes('本章正文')))
assert.ok(
  !chapterMessages.some((message) => message.content.includes('<book-outline>')),
  '本章模式从不注入大纲层'
)
console.log('  ok chapter scope keeps full text and never injects outline')

console.log('Book-scope prompt result: 2 passed')
