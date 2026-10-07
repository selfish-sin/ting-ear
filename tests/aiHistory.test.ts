import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonAiHistoryRepository, polishTitleText } from '../electron/services/ai/ai-history'

console.log('\nAI history')

const testDir = mkdtempSync(join(tmpdir(), 'ting-ear-ai-history-'))
const repositories: JsonAiHistoryRepository[] = []
function historyRepository(): JsonAiHistoryRepository {
  const history = new JsonAiHistoryRepository(testDir)
  repositories.push(history)
  return history
}

function flush(history: JsonAiHistoryRepository): void {
  history.flushSync()
}

try {
  const history = historyRepository()
  history.save('book-a', [
    { role: 'user', content: '问题 A' },
    {
      role: 'assistant',
      content: '回答 A [1]',
      sources: [
        {
          index: 1,
          memoryId: 'memory-1',
          content: '可核对的原文',
          source: '[bookId=book-a][ch=0] 第一章',
          score: 0.9,
          bookId: 'book-a',
          chapterIndex: 0,
          chapterTitle: '第一章'
        }
      ],
      retrievalStatus: 'done'
    } as never
  ])
  history.save('book-b', [{ role: 'user', content: '问题 B' }])
  flush(history)

  const reloaded = historyRepository()
  const reloadedAnswer = reloaded.load('book-a').at(-1) as unknown as {
    content: string
    sources?: unknown[]
    retrievalStatus?: string
  }
  assert.equal(reloadedAnswer.content, '回答 A [1]')
  assert.equal(reloadedAnswer.sources?.length, 1)
  assert.equal(reloadedAnswer.retrievalStatus, 'done')
  assert.equal(reloaded.load('book-b').at(-1)?.content, '问题 B')
  console.log('  ok persists histories independently per book')

  reloaded.clear('book-a')
  flush(reloaded)
  assert.deepEqual(reloaded.load('book-a'), [])
  assert.equal(reloaded.load('book-b').length, 1)
  console.log('  ok clears only the requested book')

  // 多会话：写入会话 B 不应覆盖会话 A
  const multi = historyRepository()
  const convA = multi.createConversation('book-multi', '会话A')
  multi.saveConversation('book-multi', convA.id, [
    { id: 'u1', role: 'user', content: 'A-问' },
    { id: 'a1', role: 'assistant', content: 'A-答' }
  ])
  const convB = multi.createConversation('book-multi', '会话B')
  multi.saveConversation('book-multi', convB.id, [
    { id: 'u2', role: 'user', content: 'B-问' },
    { id: 'a2', role: 'assistant', content: 'B-答' }
  ])
  assert.equal(multi.loadConversation('book-multi', convA.id).at(-1)?.content, 'A-答')
  assert.equal(multi.loadConversation('book-multi', convB.id).at(-1)?.content, 'B-答')
  // save 带 conversationId 写到指定会话
  multi.save(
    'book-multi',
    [
      { id: 'u2', role: 'user', content: 'B-问' },
      { id: 'a2', role: 'assistant', content: 'B-答' },
      { id: 'u3', role: 'user', content: 'B-追问' },
      { id: 'a3', role: 'assistant', content: 'B-追答' }
    ],
    convB.id
  )
  assert.equal(multi.loadConversation('book-multi', convA.id).length, 2)
  assert.equal(multi.loadConversation('book-multi', convB.id).at(-1)?.content, 'B-追答')
  assert.equal(multi.renameConversation('book-multi', convA.id, '重命名A'), true)
  assert.equal(
    multi.listConversations('book-multi').conversations.find((c) => c.id === convA.id)?.title,
    '重命名A'
  )
  multi.setActiveConversation('book-multi', convA.id)
  assert.equal(multi.listConversations('book-multi').activeId, convA.id)
  assert.equal(multi.load('book-multi').at(-1)?.content, 'A-答')
  flush(multi)
  console.log('  ok multi-conversation save/load/rename/active without cross-talk')

  const historyPath = join(testDir, 'ai-history.json')
  const raw = JSON.parse(readFileSync(historyPath, 'utf8')) as Record<string, unknown>
  assert.equal('book-a' in raw, false)
  writeFileSync(historyPath, '{broken', 'utf8')
  assert.throws(
    () => historyRepository().load('book-b'),
    /AI 对话历史文件损坏/
  )
  console.log('  ok reports a corrupted history file without overwriting it as empty history')

  writeFileSync(historyPath, JSON.stringify({ 'book-b': { role: 'user', content: '错误结构' } }), 'utf8')
  assert.throws(
    () => historyRepository().load('book-b'),
    /AI 对话历史文件损坏/
  )
  writeFileSync(historyPath, JSON.stringify({ 'book-b': [{ role: 'user' }] }), 'utf8')
  assert.throws(
    () => historyRepository().load('book-b'),
    /AI 对话历史文件损坏/
  )
  console.log('  ok rejects invalid book entries and malformed messages')

  const validSource = {
    index: 1,
    memoryId: 'memory-1',
    content: 'Source text',
    source: '[bookId=book-b][ch=0] Chapter 1',
    score: 0.8,
    bookId: 'book-b',
    chapterIndex: 0,
    chapterTitle: 'Chapter 1'
  }
  const invalidOptionalFields = [
    { role: 'assistant', content: 'answer', sources: {} },
    {
      role: 'assistant',
      content: 'answer',
      sources: [{ ...validSource, chapterIndex: '0' }]
    },
    { role: 'assistant', content: 'answer', retrievalStatus: 'searching' },
    { role: 'assistant', content: 'answer', retrievalError: 42 }
  ]
  for (const message of invalidOptionalFields) {
    writeFileSync(historyPath, JSON.stringify({ 'book-b': [message] }), 'utf8')
    assert.throws(
      () => historyRepository().load('book-b'),
      /AI 对话历史文件损坏/
    )
  }
  console.log('  ok rejects malformed optional history fields and nested sources')

  // V2 数组格式迁移
  writeFileSync(
    historyPath,
    JSON.stringify({
      'book-v2': [
        {
          id: 'c1',
          title: '旧会话',
          createdAt: '2020-01-01T00:00:00.000Z',
          messages: [{ role: 'user', content: '旧问题' }]
        }
      ]
    }),
    'utf8'
  )
  const migrated = historyRepository()
  assert.equal(migrated.load('book-v2')[0]?.content, '旧问题')
  assert.equal(migrated.listConversations('book-v2').activeId, 'c1')
  console.log('  ok migrates V2 conversation arrays to V3 book state')

  const scoped = historyRepository()
  const ch3 = scoped.ensureActiveConversation('book-scope', {
    chapterKey: '2:10:20',
    chapterTitle: '第三章'
  })
  assert.equal(ch3.scope, 'chapter')
  assert.equal(ch3.chapterKey, '2:10:20')
  assert.equal(ch3.title, '第三章')
  const ch3Again = scoped.ensureActiveConversation('book-scope', {
    chapterKey: '2:10:20',
    chapterTitle: '第三章'
  })
  assert.equal(ch3Again.id, ch3.id)
  const ch8 = scoped.ensureActiveConversation('book-scope', {
    chapterKey: '7:80:20',
    chapterTitle: '第八章'
  })
  assert.notEqual(ch8.id, ch3.id)
  const bookWide = scoped.ensureActiveConversation('book-scope', { scope: 'book' })
  assert.equal(bookWide.scope, 'book')
  assert.equal(bookWide.title, '全书问答')
  const listedScope = scoped.listConversations('book-scope')
  assert.ok(listedScope.conversations.some((c) => c.scope === 'book'))
  assert.ok(listedScope.conversations.some((c) => c.chapterKey === '7:80:20'))
  console.log('  ok chapter-scoped ensure does not share conversation across chapters')

  // 按章记忆：章 A 写入再 ensure 章 B 再 ensure 章 A，消息还在
  const mem = historyRepository()
  const memConvA = mem.ensureActiveConversation('book-mem', {
    chapterKey: '3:30:5',
    chapterTitle: '章A'
  })
  mem.saveConversation('book-mem', memConvA.id, [
    { id: 'ua', role: 'user', content: '章A问题' },
    { id: 'aa', role: 'assistant', content: '章A回答' }
  ])
  mem.ensureActiveConversation('book-mem', { chapterKey: '4:40:5', chapterTitle: '章B' })
  // 回到章 A：消息还在
  const memConvAReloaded = mem.ensureActiveConversation('book-mem', {
    chapterKey: '3:30:5',
    chapterTitle: '章A'
  })
  assert.equal(memConvAReloaded.id, memConvA.id, 'chapter A conversation id is stable across switches')
  assert.equal(
    mem.loadConversation('book-mem', memConvA.id).at(-1)?.content,
    '章A回答',
    'chapter A messages survive switching to B and back'
  )
  console.log('  ok per-chapter memory survives switching chapters and back')

  // save 不丢 chapterKey：章会话更新消息后 scope/chapterKey 仍在
  const beforeScope = mem.listConversations('book-mem').conversations.find((c) => c.id === memConvA.id)
  assert.equal(beforeScope?.scope, 'chapter')
  assert.equal(beforeScope?.chapterKey, '3:30:5')
  mem.save('book-mem', [
    { id: 'ua', role: 'user', content: '章A问题' },
    { id: 'aa', role: 'assistant', content: '章A回答改' }
  ], memConvA.id)
  const afterScope = mem.listConversations('book-mem').conversations.find((c) => c.id === memConvA.id)
  assert.equal(afterScope?.scope, 'chapter', 'save preserves chapter scope')
  assert.equal(afterScope?.chapterKey, '3:30:5', 'save preserves chapterKey')
  console.log('  ok save preserves scope/chapterKey on existing chapter conversation')

  // 全书会话首等：该书某章无会话时，全书会话不被自动迁移成章会话——
// 新建本章会话，全书会话保持 scope=book 留在列表（可手动切换）
  const mig = historyRepository()
  const bookConv = mig.createConversation('book-migrate', '全书问答', { scope: 'book' })
  mig.saveConversation('book-migrate', bookConv.id, [
    { id: 'um', role: 'user', content: '旧全书问题' },
    { id: 'am', role: 'assistant', content: '旧全书回答' }
  ])
  const attached = mig.ensureActiveConversation('book-migrate', {
    chapterKey: '5:50:5',
    chapterTitle: '第五章'
  })
  assert.notEqual(attached.id, bookConv.id, 'book conversation is not pulled into the chapter')
  assert.equal(attached.scope, 'chapter')
  assert.equal(attached.chapterKey, '5:50:5')
  const bookStill = mig.listConversations('book-migrate').conversations.find((c) => c.id === bookConv.id)
  assert.equal(bookStill?.scope, 'book', 'book conversation keeps its scope')
  assert.equal(bookStill?.messageCount, 2, 'book conversation keeps its messages')
  assert.equal(
    mig.loadConversation('book-migrate', bookConv.id).at(-1)?.content,
    '旧全书回答',
    'book conversation messages untouched'
  )
  console.log('  ok first-class book conversation stays book-scoped when a chapter first opens')

  // 有消息的章会话不被 prune（ensure 别的章不删它）
  const keepList = mig.listConversations('book-migrate')
  assert.ok(
    keepList.conversations.some((c) => c.id === bookConv.id && c.messageCount > 0),
    'chapter conversation with messages is not pruned'
  )
  console.log('  ok chapter conversation with messages is not pruned by ensure')

  // suggestions 落盘 round-trip：保存带建议的助手消息，重载后仍在（刷新不丢）
  const sugRepo = historyRepository()
  const sugConv = sugRepo.ensureActiveConversation('book-sug', {
    chapterKey: '1:1:1',
    chapterTitle: '章S'
  })
  sugRepo.saveConversation('book-sug', sugConv.id, [
    { id: 'us', role: 'user', content: '问题' },
    {
      id: 'as',
      role: 'assistant',
      content: '回答',
      suggestions: ['追问一：这段依据是什么？', '追问二：能举例吗？']
    }
  ] as never)
  flush(sugRepo)
  const sugReload = historyRepository()
  const reloadedSug = sugReload
    .loadConversation('book-sug', sugConv.id)
    .at(-1) as unknown as { suggestions?: string[] }
  assert.deepEqual(reloadedSug.suggestions, [
    '追问一：这段依据是什么？',
    '追问二：能举例吗？'
  ])
  console.log('  ok suggestions persist through save/reload round-trip')

  // 标题规则精修：去掉打招呼/祈使前缀、按句子边界截断、超长截 30 字
  assert.equal(polishTitleText('请问这本书主要讲了什么？'), '这本书主要讲了什么？')
  assert.equal(polishTitleText('你好，你能帮我解释一下什么是量子纠缠吗？'), '什么是量子纠缠吗？')
  assert.equal(
    polishTitleText('第一个问题，请你讲讲书里的人物设定。第二个问题有点长……'),
    '第一个问题，请你讲讲书里的人物设定。'
  )
  assert.equal(polishTitleText('字'.repeat(35)).length, 30)
  assert.equal(polishTitleText('请问'), '请问', '全被剥离时回退原文')
  console.log('  ok polishTitleText strips greetings and truncates at sentence/30 chars')

  // 全库对话（scope='global'，侧栏「对话」页）：__global__ 独立桶，ensure 建/复用/删除隔离书桶
  const globalRepo = historyRepository()
  const g1 = globalRepo.ensureActiveConversation('__global__', { scope: 'global' })
  assert.equal(g1.scope, 'global')
  assert.equal(g1.title, '全库问答')
  globalRepo.saveConversation('__global__', g1.id, [
    { id: 'gu1', role: 'user', content: '跨书问题' },
    { id: 'ga1', role: 'assistant', content: '跨书回答' }
  ] as never)
  // ensure 再次调用复用同一会话，不新建
  const g2 = globalRepo.ensureActiveConversation('__global__', { scope: 'global' })
  assert.equal(g2.id, g1.id)
  assert.equal(globalRepo.loadConversation('__global__', g1.id).at(-1)?.content, '跨书回答')
  // 不污染书桶：书桶 ensure 走书级行为，与会话 id 不同
  const bookCmp = globalRepo.ensureActiveConversation('book-cmp')
  assert.notEqual(bookCmp.id, g1.id)
  assert.equal(globalRepo.load('book-cmp').length, 0, 'global 桶写入不进书桶')
  // 删除全局会话后 ensure 重建（独立键清理不影响书）
  globalRepo.deleteConversation('__global__', g1.id)
  const g3 = globalRepo.ensureActiveConversation('__global__', { scope: 'global' })
  assert.notEqual(g3.id, g1.id, '删除后 ensure 重建新会话')
  assert.equal(globalRepo.load('book-cmp').length, 0)
  console.log('  ok global bucket: __global__ ensure/create/save/load/delete isolated from book buckets')

  // 指定书（focusedBookIds）：仅 global 会话可设；去重；null/[] 清除；列表摘要带出
  {
    const fr = historyRepository()
    const conv = fr.ensureActiveConversation('__global__', { scope: 'global' })
    const set1 = fr.focusBooks('__global__', conv.id, ['b1', 'b2', 'b1'])
    assert.equal(set1.success, true)
    assert.deepEqual(fr.listConversations('__global__').conversations[0].focusedBookIds, [
      'b1',
      'b2'
    ], 'dedup on set')
    const cleared = fr.focusBooks('__global__', conv.id, null)
    assert.equal(cleared.success, true)
    assert.equal(
      fr.listConversations('__global__').conversations[0].focusedBookIds,
      undefined,
      'null clears'
    )
    // 书内会话拒绝
    const bookConv = fr.ensureActiveConversation('book-fb', { scope: 'book' })
    const rejected = fr.focusBooks('book-fb', bookConv.id, ['b1'])
    assert.equal(rejected.success, false)
    console.log('  ok focusBooks: global-only, dedup, clear; book conversation rejected')
  }

  console.log('AI history result: 17 passed')
} finally {
  // 先结束真实防抖任务，再移除临时目录；避免测试结束后的 ENOENT 噪声。
  for (const history of repositories) history.flushSync()
  rmSync(testDir, { recursive: true, force: true })
}
