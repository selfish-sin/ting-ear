import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_DEFAULTS, mergeAiSettings } from '../src/aiSettings'
import { JsonAiHistoryRepository } from '../electron/services/ai/ai-history'
import { AiService } from '../electron/services/ai/ai-service'
import { thinkingDisabledParams } from '../electron/services/ai/llm-caller'
import type { AiLlmSettings, AiPromptMessage } from '../src/global'
import type { StreamPart } from '../electron/services/ai/llm-caller'

console.log('\n思考开关（关闭思考 → 厂商禁用参数）')

// --- 映射：只对明确支持的组合下发，其余返回 null（不用未知字段换 400）---
{
  assert.deepEqual(
    thinkingDisabledParams('https://open.bigmodel.cn/api/paas/v4', 'glm-4.5-air'),
    { thinking: { type: 'disabled' } }
  )
  assert.deepEqual(
    thinkingDisabledParams('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'),
    { enable_thinking: false }
  )
  // 阿里云 MaaS 网关（aliyuncs 域名）同属 dashscope
  assert.deepEqual(
    thinkingDisabledParams('https://ws-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'deepseek-v4.1-flash'),
    { enable_thinking: false }
  )
  assert.deepEqual(
    thinkingDisabledParams('https://ark.cn-beijing.volces.com/api/v3', 'doubao-seed-2-0-mini'),
    { thinking: { type: 'disabled' } }
  )
  // 中转站：模型名像 qwen3/qwq 才发；其它保持原样
  assert.deepEqual(thinkingDisabledParams('https://relay.example/v1', 'qwen3.8f'), {
    enable_thinking: false
  })
  assert.equal(thinkingDisabledParams('https://relay.example/v1', 'gpt-5.4-mini'), null)
  // DeepSeek 官方：思考与否由模型决定，不下发参数
  assert.equal(thinkingDisabledParams('https://api.deepseek.com/v1', 'deepseek-chat'), null)
  console.log('  ok 参数按 提供商/模型名 映射，未知组合不下发')
}

function makeEngine(): AiLlmSettings {
  return {
    id: 'default',
    name: 't',
    baseUrl: 'https://example.test/v1',
    apiKey: 'k',
    model: 'm',
    fallbackModel: '',
    temperature: 0.3,
    timeoutMs: 5000
  }
}

/** agent 路径（有工具可下发）：每轮都应带上 disableThinking */
async function runAgentPathTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-thinking-agent-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const seen: Array<boolean | undefined> = []
    let round = 0

    async function* mockStream(
      _config: AiLlmSettings,
      _messages: AiPromptMessage[],
      _signal: AbortSignal,
      toolsOrOptions?: unknown
    ): AsyncGenerator<StreamPart> {
      round += 1
      const opts = (toolsOrOptions && typeof toolsOrOptions === 'object'
        ? toolsOrOptions
        : {}) as { disableThinking?: boolean }
      seen.push(opts.disableThinking)
      yield { text: '答案' }
    }

    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'auto', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: { enabled: true, academicEnabled: false, sciverseEnabled: false, backend: 'none' },
          engines: [makeEngine()]
        }),
      history,
      stream: mockStream
    })

    history.createConversation('book-think', '测试')
    const conv = history.listConversations('book-think')
    const send = { send: () => undefined }

    await service.chat(
      'req-think-on',
      {
        bookId: 'book-think',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: [{ id: 'u1', role: 'user', content: '这本书讲了什么？' }]
      },
      send
    )
    assert.equal(seen[0], false, '缺省不干预：disableThinking 必须是 false')
    assert.equal(round > 0, true, 'agent 路径至少请求一轮')

    seen.length = 0
    await service.chat(
      'req-think-off',
      {
        bookId: 'book-think',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: [{ id: 'u2', role: 'user', content: '这本书讲了什么？' }],
        disableThinking: true
      },
      send
    )
    assert.equal(seen.length > 0, true, '关闭思考时仍要发起请求')
    assert.equal(
      seen.every((v) => v === true),
      true,
      `每轮都要透传 disableThinking=true，实际 ${JSON.stringify(seen)}`
    )
    history.flushSync()
    console.log('  ok agent 路径每轮透传 disableThinking（缺省 false / 开启 true）')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 纯对话路径（无工具）：同样透传 */
async function runPlainPathTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-thinking-plain-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const seen: Array<boolean | undefined> = []

    async function* mockStream(
      _config: AiLlmSettings,
      _messages: AiPromptMessage[],
      _signal: AbortSignal,
      toolsOrOptions?: unknown
    ): AsyncGenerator<StreamPart> {
      const opts = (toolsOrOptions && typeof toolsOrOptions === 'object'
        ? toolsOrOptions
        : {}) as { disableThinking?: boolean }
      seen.push(opts.disableThinking)
      yield { text: '答案' }
    }

    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          // 工具全关 → 无工具可下发 → 走纯对话（prefetch）路径
          retrieval: { enabled: false },
          nmem: { enabled: false },
          webSearch: { enabled: false, academicEnabled: false, sciverseEnabled: false },
          engines: [makeEngine()]
        }),
      history,
      stream: mockStream
    })

    history.createConversation('book-plain', '测试')
    const conv = history.listConversations('book-plain')
    await service.chat(
      'req-plain-think-off',
      {
        bookId: 'book-plain',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: [{ id: 'u1', role: 'user', content: '这本书讲了什么？' }],
        disableThinking: true
      },
      { send: () => undefined }
    )
    assert.equal(seen.length, 1, '纯对话路径只请求一轮')
    assert.equal(seen[0], true, '纯对话路径也要透传 disableThinking=true')
    history.flushSync()
    console.log('  ok 纯对话路径同样透传 disableThinking')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void (async () => {
  await runAgentPathTest()
  await runPlainPathTest()
  console.log('Thinking toggle result: passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})