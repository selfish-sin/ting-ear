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

// 三档任务：对话 / 小任务 / 深度任务。思考策略随档位（小任务强制关，对话与深度尊重引擎开关）
assert.equal(merged.taskAssignment.deep, 'auto', '旧配置没有 deep 键 → auto（行为与两档时代一致）')
const tiers = mergeAiSettings({
  taskAssignment: { chat: 'chat-engine', aux: 'aux-engine', deep: 'deep-engine' },
  engines: [
    { id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'gpt' },
    { id: 'aux-engine', name: '小任务', baseUrl: 'https://b.example', apiKey: 'k', model: 'flash' },
    { id: 'deep-engine', name: '深度', baseUrl: 'https://c.example', apiKey: 'k', model: 'pro' }
  ]
})
assert.equal(resolveEngine(tiers, 'chat').id, 'chat-engine', '对话档用自己的引擎')
assert.equal(resolveEngine(tiers, 'aux').id, 'aux-engine', '小任务档用自己的引擎')
assert.equal(resolveEngine(tiers, 'deep').id, 'deep-engine', '深度档用自己的引擎')
assert.equal(resolveEngine(tiers, 'aux').disableThinking, true, '小任务档强制关思考')
assert.equal(resolveEngine(tiers, 'chat').disableThinking, undefined, '对话档不强制关思考')
assert.equal(resolveEngine(tiers, 'deep').disableThinking, undefined, '深度档不强制关思考')
// auto 链：deep 未配 → 跟随小任务；小任务 auto → 跟随对话
const autoTiers = mergeAiSettings({
  taskAssignment: { chat: 'chat-engine' },
  engines: [{ id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'gpt' }]
})
assert.equal(resolveEngine(autoTiers, 'deep').id, 'chat-engine', 'deep=auto → 跟随小任务 → 跟随对话')
// 引擎卡开关对深度任务仍然生效（小任务档本来就是强制关）
const deepSwitch = mergeAiSettings({
  taskAssignment: { chat: 'deep-engine' },
  engines: [
    { id: 'deep-engine', name: '深度', baseUrl: 'https://c.example', apiKey: 'k', model: 'pro', disableThinking: true }
  ]
})
assert.equal(resolveEngine(deepSwitch, 'deep').disableThinking, true, '引擎卡开关对深度档生效')
console.log('  ok task tiers chat/aux/deep + thinking policy')

// 「关闭思考」下沉到每台引擎：各自持有、互不影响；旧版全局键迁移到引擎
assert.equal(resolveEngine(merged, 'chat').disableThinking, undefined, '默认不关思考，老行为不变')
const thinkingOn = mergeAiSettings({
  taskAssignment: { chat: 'chat-engine' },
  engines: [
    { id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'm', disableThinking: true },
    { id: 'plain-engine', name: '未关思考', baseUrl: 'https://b.example', apiKey: 'k', model: 'm' }
  ]
})
assert.equal(resolveEngine(thinkingOn, 'chat').disableThinking, true, '引擎自己的开关经 resolveEngine 保留')
const plainEngine = thinkingOn.engines.find((e) => e.id === 'plain-engine')
assert.equal(plainEngine?.disableThinking, undefined, '另一台引擎不受影响（不再是全局开关）')
// 旧配置存的是 AiSettings.disableThinking（全局）→ 读入时补到引擎，已有的 per-engine 值不覆盖
const legacyThinking = mergeAiSettings({
  disableThinking: true,
  taskAssignment: { chat: 'chat-engine' },
  engines: [
    { id: 'chat-engine', name: '主对话', baseUrl: 'https://a.example', apiKey: 'k', model: 'm' },
    { id: 'plain-engine', name: '显式关闭', baseUrl: 'https://b.example', apiKey: 'k', model: 'm', disableThinking: false }
  ]
})
assert.equal(resolveEngine(legacyThinking, 'chat').disableThinking, true, '旧全局开关迁移到引擎')
assert.equal(
  legacyThinking.engines.find((e) => e.id === 'plain-engine')?.disableThinking,
  false,
  '迁移不覆盖引擎上已显式写下的值'
)
assert.equal(
  (legacyThinking as unknown as { disableThinking?: boolean }).disableThinking,
  undefined,
  '全局键不再回写，避免两套真理源'
)
console.log('  ok disableThinking per-engine/migration')
console.log('AI settings result: 3 passed')
