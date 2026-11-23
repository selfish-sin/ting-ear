import assert from 'node:assert/strict'
import { AI_DEFAULTS, mergeAiSettings, resolveEngine } from '../electron/services/ai/ai-config'

console.log('\nAI settings')

const merged = mergeAiSettings({
  llm: { apiKey: 'secret', model: 'custom-model' },
  chat: { systemPrompt: '只回答当前问题' }
})

assert.equal(merged.llm.apiKey, 'secret')
assert.equal(merged.llm.model, 'custom-model')
assert.equal(merged.llm.baseUrl, AI_DEFAULTS.llm.baseUrl)
assert.equal(merged.nmem.baseUrl, 'http://127.0.0.1:14242')
assert.equal(merged.chat.systemPrompt, '只回答当前问题')
assert.equal(merged.chat.maxHistoryMessages, AI_DEFAULTS.chat.maxHistoryMessages)
assert.equal(typeof merged.chat.evidencePrompt, 'string')
assert.equal(typeof merged.chat.readerContextPrompt, 'string')
assert.equal(typeof merged.chat.selectionPrompt, 'string')
assert.deepEqual(merged.chat.chapterPatterns, AI_DEFAULTS.chat.chapterPatterns)
assert.deepEqual(merged.chat.bookWidePatterns, AI_DEFAULTS.chat.bookWidePatterns)
assert.ok(merged.chat.chapterPatterns.length > 0)
assert.ok(merged.chat.bookWidePatterns.length > 0)
assert.deepEqual(merged.retrieval, AI_DEFAULTS.retrieval)
assert.deepEqual(merged.nmem, AI_DEFAULTS.nmem)
assert.equal(
  (merged.retrieval as unknown as { maxContextChars?: number }).maxContextChars,
  12000
)

const customRoutes = mergeAiSettings({
  chat: { chapterPatterns: ['^仅本章$'], bookWidePatterns: ['^仅全书$'] }
})
assert.deepEqual(customRoutes.chat.chapterPatterns, ['^仅本章$'])
assert.deepEqual(customRoutes.chat.bookWidePatterns, ['^仅全书$'])

const emptyRoutes = mergeAiSettings({
  chat: { greetingPatterns: [], chapterPatterns: [], bookWidePatterns: [] }
})
assert.deepEqual(emptyRoutes.chat.greetingPatterns, [])
assert.deepEqual(emptyRoutes.chat.chapterPatterns, [])
assert.deepEqual(emptyRoutes.chat.bookWidePatterns, [])

const customPrompts = mergeAiSettings({
  chat: {
    evidencePrompt: '自定义证据提示',
    readerContextPrompt: '自定义阅读上下文提示',
    selectionPrompt: '自定义选区提示'
  }
})
assert.equal(customPrompts.chat.evidencePrompt, '自定义证据提示')
assert.equal(customPrompts.chat.readerContextPrompt, '自定义阅读上下文提示')
assert.equal(customPrompts.chat.selectionPrompt, '自定义选区提示')

assert.ok(Array.isArray(merged.embeddingEngines) && merged.embeddingEngines.length >= 1)
assert.equal(typeof merged.taskAssignment.embedding, 'string')
assert.equal(merged.embeddingEngines[0].id, merged.taskAssignment.embedding)

// 本地 GGUF 嵌入引擎：local/modelPath 在 sanitize 与激活引擎中保留
const localEmbed = mergeAiSettings({
  embeddingEngines: [
    {
      id: 'local-embed',
      name: '本地 bge-m3',
      baseUrl: '',
      apiKey: '',
      model: 'bge-m3',
      local: true,
      modelPath: 'D:/projects/ting-ear/data/models/bge-m3-q8_0.gguf',
      dimension: 0,
      batchSize: 32
    }
  ],
  taskAssignment: { embedding: 'local-embed' }
})
assert.equal(localEmbed.embedding.local, true)
assert.equal(localEmbed.embedding.modelPath, 'D:/projects/ting-ear/data/models/bge-m3-q8_0.gguf')
assert.equal(localEmbed.embeddingEngines[0].local, true)
assert.equal(localEmbed.taskAssignment.embedding, 'local-embed')

// aux（辅助任务：推荐追问 / 标题精修）默认 'auto' 跟随对话引擎，可显式指定一台
assert.equal(merged.taskAssignment.aux, 'auto')
const auxCustom = mergeAiSettings({
  taskAssignment: { chat: 'chat-engine', aux: 'cheap-engine' },
  engines: [
    { id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'gpt' },
    { id: 'cheap-engine', name: '便宜档', baseUrl: 'https://b.example', apiKey: 'k', model: 'glm-4-flash' }
  ]
})
assert.equal(auxCustom.taskAssignment.aux, 'cheap-engine')
assert.equal(resolveEngine(auxCustom, 'aux').id, 'cheap-engine', '显式指定 aux 引擎优先')
assert.equal(
  resolveEngine(
    { ...auxCustom, taskAssignment: { ...auxCustom.taskAssignment, aux: 'auto' } },
    'aux'
  ).id,
  'chat-engine',
  "aux='auto' 时跟随对话引擎"
)
// aux 指定的引擎未配置（空 baseUrl/model）时降级到对话引擎，不炸 Invalid URL
const auxNotReady = mergeAiSettings({
  taskAssignment: { chat: 'chat-engine', aux: 'empty-engine' },
  engines: [
    { id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'gpt' },
    { id: 'empty-engine', name: '未配置', baseUrl: '', apiKey: '', model: '' }
  ]
})
assert.equal(resolveEngine(auxNotReady, 'aux').id, 'chat-engine', 'aux 引擎未配置时降级到对话引擎')
const auxBroken = mergeAiSettings({
  taskAssignment: { aux: 'ghost-engine' },
  engines: [{ id: 'ready', name: '可用', baseUrl: 'https://c.example', apiKey: 'k', model: 'm' }]
})
assert.equal(resolveEngine(auxBroken, 'aux').id, 'ready', 'aux 引擎不存在时降级到可用引擎')
console.log('  ok aux engine default/custom/resolution/fallback')

// 全局「关闭思考」开关：默认关、可持久化、经 resolveEngine 注入到引擎配置
assert.equal(merged.disableThinking, false, '旧配置没有该键时默认关闭思考=关')
const thinkingOn = mergeAiSettings({
  disableThinking: true,
  taskAssignment: { chat: 'chat-engine' },
  engines: [{ id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'm' }]
})
assert.equal(thinkingOn.disableThinking, true, '开关写入后保留')
assert.equal(resolveEngine(thinkingOn, 'chat').disableThinking, true, '开关经 resolveEngine 注入引擎配置')
assert.equal(
  resolveEngine(merged, 'chat').disableThinking,
  undefined,
  '开关关闭时不注入，老行为不变'
)
console.log('  ok disableThinking default/persist/inject')
console.log('AI settings result: 3 passed')
