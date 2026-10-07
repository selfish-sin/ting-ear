import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useAiStore } from '../src/stores/aiStore'
import type { Api, AiChatChunkEvent, AiChatDoneEvent, AiChatErrorEvent, AiChatSourcesEvent } from '../src/global'

test('500 chunks batch updates and all completion paths retain ordered text without leaking requests', async () => {
  const originalWindow = globalThis.window
  let chunk!: (event: AiChatChunkEvent) => void
  let done!: (event: AiChatDoneEvent) => void
  let error!: (event: AiChatErrorEvent) => void
  let sources!: (event: AiChatSourcesEvent) => void
  const api: Partial<Api> = {
    onAiChatChunk: cb => { chunk = cb; return () => {} },
    onAiChatDone: cb => { done = cb; return () => {} },
    onAiChatError: cb => { error = cb; return () => {} },
    onAiChatSources: cb => { sources = cb; return () => {} },
    onAiChatSuggestions: () => () => {},
    aiConvEnsure: async () => ({ id: 'batch-conv', title: '测试', createdAt: '', messages: [] }),
    aiConvLoad: async () => [], aiConvList: async () => ({ activeId: 'batch-conv', conversations: [] }),
    aiConvSave: async () => ({ success: true }),
    aiChat: async () => ({ success: true }), aiCancel: async () => ({ success: true }),
    aiNmemStatus: async () => ({ status: 'offline', checkedAt: '' }),
    aiNmemBookStatus: async () => ({ status: 'unknown' })
  }
  Object.assign(globalThis, { window: { api } })
  try {
    await useAiStore.getState().initialize('batch-book', '测试书')
    await useAiStore.getState().sendMessage('测试')
    const requestId = useAiStore.getState().currentRequestId!
    let commits = 0
    const unsub = useAiStore.subscribe((s, p) => { if (s.messages !== p.messages) commits++ })
    for (let seq = 0; seq < 500; seq++) chunk({ requestId, seq, text: String(seq) + ',' })
    assert.ok(commits < 5, `a synchronous burst made ${commits} commits`)
    await new Promise(resolve => setTimeout(resolve, 45))
    assert.ok(commits <= 2)
    assert.equal(useAiStore.getState().messages.at(-1)?.parts.map(p => p.text).join(''), Array.from({ length: 500 }, (_, i) => i + ',').join(''))
    chunk({ requestId, seq: 501, text: '后' })
    chunk({ requestId, seq: 500, text: '先' })
    done({ requestId, cancelled: false })
    assert.ok(useAiStore.getState().messages.at(-1)?.parts[0].text.endsWith('先后'))
    unsub()

    await useAiStore.getState().sendMessage('工具顺序')
    const toolId = useAiStore.getState().currentRequestId!
    chunk({ requestId: toolId, seq: 0, reasoning: '思考' })
    sources({ requestId: toolId, sources: [], status: 'done', toolTraces: [{ id: 'tool', name: 'search_book', phase: 'done' }] } as AiChatSourcesEvent)
    chunk({ requestId: toolId, seq: 1, text: '答案' })
    error({ requestId: toolId, message: '预期错误' })
    assert.deepEqual(useAiStore.getState().messages.at(-1)?.steps?.map(s => s.type), ['reasoning', 'tool', 'text'])
    assert.equal(useAiStore.getState().messages.at(-1)?.parts[0].text, '答案')

    await useAiStore.getState().sendMessage('停止')
    const oldId = useAiStore.getState().currentRequestId!
    chunk({ requestId: oldId, seq: 0, text: '停止前的文字' })
    await useAiStore.getState().cancelStream()
    assert.equal(useAiStore.getState().messages.at(-1)?.parts[0].text, '停止前的文字')
    await useAiStore.getState().sendMessage('新请求')
    assert.equal(useAiStore.getState().messages.find(m => m.requestId === oldId)?.status, 'complete')
    assert.equal(useAiStore.getState().messages.find(m => m.requestId === oldId)?.cancelled, true)
    const newId = useAiStore.getState().currentRequestId!
    chunk({ requestId: oldId, seq: 1, text: '不能串流' })
    chunk({ requestId: newId, seq: 0, text: '新文字' })
    useAiStore.getState().dispose()
    assert.equal(useAiStore.getState().messages.at(-1)?.parts[0].text, '新文字')
    await new Promise(resolve => setTimeout(resolve, 45))
    assert.equal(useAiStore.getState().messages.at(-1)?.parts[0].text, '新文字')
  } finally {
    useAiStore.getState().dispose()
    Object.assign(globalThis, { window: originalWindow })
  }
})
