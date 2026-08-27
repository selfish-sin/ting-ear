import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildPromptMessages,
  isBookOutlineDegraded,
  type BookOutlineContext
} from '../electron/services/ai/ai-service'
import {
  ChapterOutlineRepository,
  OUTLINE_SCHEMA_SUMMARY
} from '../electron/services/ai/outline-repository'
import { AI_DEFAULTS } from '../src/aiSettings'
import type { AiChatPayload } from '../src/global'

function payload(text: string): AiChatPayload {
  return {
    bookId: 'book-1',
    bookTitle: '测试书',
    currentChapterIndex: 1,
    messages: [{ role: 'user', content: text }]
  }
}

const fullOutline: BookOutlineContext = {
  summaries: [
    { chapterIndex: 0, summary: '第一章内容简述：开场与人物。' },
    { chapterIndex: 1, summary: '第二章内容简述：冲突升级。' },
    { chapterIndex: 2, summary: '第三章内容简述：转折。' }
  ],
  totalChapters: 3
}

console.log('\nBook-scope conversation prompt (全书模式)')

// 缺口判定：有摘要的章不足总章数一半 → 退化
assert.equal(isBookOutlineDegraded({ summaries: [], totalChapters: 3 }), true)
assert.equal(isBookOutlineDegraded({ summaries: [{ chapterIndex: 0, summary: 'x' }], totalChapters: 3 }), true)
assert.equal(isBookOutlineDegraded({ summaries: [{ chapterIndex: 0, summary: 'x' }], totalChapters: 2 }), false)
assert.equal(isBookOutlineDegraded(fullOutline), false)
console.log('  ok >50% missing summaries → degraded, else normal')

// 全书模式：注入大纲层、不注入当前章全文（即使渲染层误传 injectFullText）
const bookPayload: AiChatPayload = {
  ...payload('梳理整本书的主题'),
  scope: 'book',
  injectFullText: true,
  fullText: '当前章正文，不应出现'
}
const bookMessages = buildPromptMessages(AI_DEFAULTS, bookPayload, [], [], undefined, fullOutline)
assert.ok(bookMessages.some((m) => m.content.includes('<book-outline>')))
assert.ok(bookMessages.some((m) => m.content.includes('第一章内容简述')))
assert.ok(bookMessages.some((m) => m.content.includes('第三章内容简述')))
assert.ok(!bookMessages.some((m) => m.content.includes('<chapter-full-text>')))
assert.ok(!bookMessages.some((m) => m.content.includes('不应出现')))
// 章序：第三章在大纲里排在第二章之后
const outlineUser = bookMessages.find((m) => m.content.includes('<book-outline>'))!
assert.ok(outlineUser.content.indexOf('第三章内容简述') > outlineUser.content.indexOf('第一章内容简述'))
console.log('  ok book scope injects outline layer; double-guard prevents chapter full text')

// 退化：缺口过半 → 不发大纲层（仅检索作答）
const degradedBook = buildPromptMessages(
  AI_DEFAULTS,
  bookPayload,
  [],
  [],
  undefined,
  { summaries: [{ chapterIndex: 2, summary: '只有这一章有概要' }], totalChapters: 10 }
)
assert.ok(!degradedBook.some((m) => m.content.includes('<book-outline>')))
console.log('  ok degraded book scope drops outline layer (检索兜底)')

// 本章模式：不注入大纲层；原注入行为不变
const chapterPayload: AiChatPayload = {
  ...payload('请总结这段'),
  injectFullText: true,
  fullText: '本章正文'
}
const chapterMessages = buildPromptMessages(AI_DEFAULTS, chapterPayload, [], [], undefined, fullOutline)
assert.ok(chapterMessages.some((m) => m.content.includes('<chapter-full-text>')))
assert.ok(!chapterMessages.some((m) => m.content.includes('<book-outline>')))
assert.ok(!chapterMessages.some((m) => m.content.includes('第一章内容简述')))
console.log('  ok chapter scope keeps full text, no outline layer')

// 预算：大纲总长超过 12000 字时按章序截断（前面的完整，后面的丢弃，不超过预算）
const hugeSummaries: BookOutlineContext = {
  summaries: Array.from({ length: 120 }, (_, i) => ({
    chapterIndex: i,
    summary: `第${i + 1}章：` + '长'.repeat(120)
  })),
  totalChapters: 120
}
const budgeted = buildPromptMessages(AI_DEFAULTS, bookPayload, [], [], undefined, hugeSummaries)
const outlineUser2 = budgeted.find((m) => m.content.includes('<book-outline>'))
assert.ok(outlineUser2, '预算内至少有一章大纲')
assert.ok(outlineUser2.content.includes('第1章：'), '保留最前面的章')
assert.equal(outlineUser2.content.length <= 12000 + 200, true, '大纲层不超预算（含标签头）')
console.log('  ok outline layer respects char budget, keeps earlier chapters')

// 大纲缓存读取：只收 schema=3 generated/short_chapter 且有 summary，按章序排序
const dataDir = mkdtempSync(join(tmpdir(), 'ting-book-outline-'))
try {
  const repo = new ChapterOutlineRepository(dataDir)
  const base = { bookId: 'book-1', contentHash: 'h', generatedAt: new Date().toISOString() }
  repo.save({
    ...base,
    chapterKey: '2:100:50',
    chapterIndex: 2,
    status: 'generated',
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '第三章概要'
  })
  repo.save({
    ...base,
    chapterKey: '0:0:40',
    chapterIndex: 0,
    status: 'short_chapter',
    schemaVersion: OUTLINE_SCHEMA_SUMMARY,
    summary: '第一章概要（短章）'
  })
  // 旧 schema（1/2）与 failed、无 summary 一律不收
  repo.save({ ...base, chapterKey: '9:999:10', chapterIndex: 9, status: 'failed', schemaVersion: OUTLINE_SCHEMA_SUMMARY, summary: '失败的概要' })
  repo.save({ ...base, chapterKey: '1:40:60', chapterIndex: 1, status: 'generated', schemaVersion: 1, summary: '旧格式概要' })
  repo.save({ ...base, chapterKey: '3:150:30', chapterIndex: 3, status: 'generated', schemaVersion: OUTLINE_SCHEMA_SUMMARY })
  const loaded = repo.loadBookSummaries('book-1')
  assert.deepEqual(
    loaded.map((r) => r.chapterIndex),
    [0, 2]
  )
  assert.equal(loaded[0].summary, '第一章概要（短章）')
  console.log('  ok loadBookSummaries filters schema=3 + generated/short_chapter, orders by chapterIndex')
} finally {
  rmSync(dataDir, { recursive: true, force: true })
}

console.log('Book-scope prompt result: 6 passed')