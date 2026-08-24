import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_DEFAULTS, mergeAiSettings } from '../src/aiSettings'
import {
  listBuiltinToolDefs,
  executeBuiltinTool,
  excludePrefetchedBookTool,
  isBuiltinTool,
  toolsSystemPrompt
} from '../electron/services/ai/tool-registry'
import { extractStreamMeta, streamPartFromData } from '../electron/services/ai/llm-caller'
import { exposeMcpToolName } from '../electron/services/ai/mcp-host'
import { healMcpServerConfig, isMcpServerConfigured } from '../src/aiSettings'
import { JsonAiHistoryRepository } from '../electron/services/ai/ai-history'
import { AiService } from '../electron/services/ai/ai-service'
import type { AiHistoryMessage, AiPromptMessage, AiLlmSettings } from '../src/global'
import type { StreamPart } from '../electron/services/ai/llm-caller'

console.log('\nTool agent + MCP host + conv ensure')

// --- builtin tools ---
{
  const allOff = mergeAiSettings({
    retrieval: { enabled: false },
    webSearch: { enabled: false, academicEnabled: false, sciverseEnabled: false }
  })
  assert.equal(listBuiltinToolDefs(allOff).length, 0)

  const allOn = mergeAiSettings({
    retrieval: { enabled: true },
    webSearch: {
      enabled: true,
      academicEnabled: true,
      sciverseEnabled: true,
      sciverseApiKey: 'sci_test'
    }
  })
  const names = listBuiltinToolDefs(allOn).map((t) => t.function.name)
  assert.deepEqual(
    names.sort(),
    ['search_book', 'academic_search', 'web_search'].sort()
  )
  assert.equal(isBuiltinTool('search_book'), true)
  assert.equal(isBuiltinTool('mcp_zotero_x'), false)
  const withoutBook = excludePrefetchedBookTool(listBuiltinToolDefs(allOn), true).map(
    (t) => t.function.name
  )
  assert.equal(withoutBook.includes('search_book'), false)
  const hint = toolsSystemPrompt(['web_search'], { bookEvidenceAlreadyInjected: true })
  assert.match(hint?.content || '', /不要再调用 search_book/)
  // 学术引导：学术工具在列时含触发词；强制学术时含「必须先」
  const acadHint = toolsSystemPrompt(['web_search', 'academic_search'])
  assert.match(acadHint?.content || '', /论文.*academic_search/)
  const forceAcadHint = toolsSystemPrompt(['academic_search'], { forceToolNames: ['academic_search'] })
  assert.match(forceAcadHint?.content || '', /必须先调用 academic_search/)
  console.log('  ok builtin tool defs respect switches + academic guidance')
}

// --- stream tool_calls meta ---
{
  const meta = extractStreamMeta(
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                function: { name: 'web_search', arguments: '{"q' }
              }
            ]
          }
        }
      ]
    })
  )
  assert.equal(meta.toolCallDeltas?.[0]?.name, 'web_search')
  assert.equal(meta.toolCallDeltas?.[0]?.arguments, '{"q')

  const finish = extractStreamMeta(
    JSON.stringify({ choices: [{ finish_reason: 'tool_calls', delta: {} }] })
  )
  assert.equal(finish.finishReason, 'tool_calls')

  assert.equal(
    streamPartFromData(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'c', function: { name: 'x', arguments: '{}' } }
              ]
            }
          }
        ]
      })
    ),
    null
  )
  console.log('  ok stream tool_calls meta parsing')
}

// --- MCP name + settings（预置模板已移除） ---
{
  assert.equal(exposeMcpToolName('zotero', 'search_items'), 'mcp_zotero_search_items')
  const m = mergeAiSettings({})
  assert.equal(m.agent.mode, 'auto')
  assert.equal(m.agent.maxToolRounds, 4)
  assert.equal(m.webSearch.academicEnabled, false, 'academic off by default so chat is not blocked')
  assert.equal(m.mcp.enabled, false)
  assert.deepEqual(m.mcp.servers, [], 'no built-in MCP template anymore')
  console.log('  ok MCP expose names + no default templates in mergeAiSettings')
}

// --- MCP 配置：不再静默改 transport；旧 zotero 模板自动清理 ---
{
  // http + 空 url：保留用户选的 http，由 isMcpServerConfigured 明确报错（不再回退 stdio）
  const healed = healMcpServerConfig({
    id: 'custom',
    name: 'C',
    enabled: true,
    transport: 'http',
    command: 'uvx',
    args: ['x'],
    url: '',
    env: {},
    timeoutMs: 30000
  })
  assert.equal(healed.transport, 'http', 'must keep user-selected transport')
  assert.equal(isMcpServerConfigured(healed).ok, false)

  // stdio 无 command 同样明确报错
  const brokenStdio = healMcpServerConfig({
    id: 'custom2',
    name: 'C2',
    enabled: true,
    transport: 'stdio',
    command: '',
    args: [],
    env: {}
  })
  assert.equal(isMcpServerConfigured(brokenStdio).ok, false)

  // 旧 zotero 模板配置：merge 时被清理，不再补回
  const merged = mergeAiSettings({
    mcp: {
      enabled: true,
      servers: [
        {
          id: 'zotero',
          name: 'Zotero MCP',
          enabled: false,
          transport: 'http',
          url: '',
          command: 'uvx',
          args: ['zotero-mcp']
        }
      ]
    }
  })
  assert.ok(
    !merged.mcp.servers.some((s) => s.id === 'zotero'),
    'legacy zotero template must be removed'
  )

  // 自定义服务保留（含 http 传输选择）
  const withCustom = mergeAiSettings({
    mcp: {
      enabled: true,
      servers: [
        {
          id: 'custom',
          name: 'C',
          enabled: true,
          transport: 'http',
          url: 'http://127.0.0.1:9'
        }
      ]
    }
  })
  assert.ok(withCustom.mcp.servers.some((s) => s.id === 'custom' && s.transport === 'http'))
  console.log('  ok MCP keeps transport choice + legacy zotero cleaned')
}

// --- ensureActiveConversation ---
{
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-conv-ensure-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const a = history.ensureActiveConversation('book-1')
    const b = history.ensureActiveConversation('book-1')
    assert.equal(a.id, b.id)
    history.createConversation('book-1', '新对话')
    history.createConversation('book-1', '新对话')
    const listed = history.listConversations('book-1')
    const emptyNew = listed.conversations.filter(
      (c) => c.title === '新对话' && c.messageCount === 0
    )
    assert.ok(emptyNew.length <= 1, `expected <=1 empty 新对话, got ${emptyNew.length}`)
    const ensured = history.ensureActiveConversation('book-1')
    assert.ok(ensured.id)
    history.flushSync()
    console.log('  ok ensureActiveConversation + prune empty 新对话')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runAgentLoopTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-agent-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const events: Array<{ channel: string; payload: Record<string, unknown> }> = []
    let streamRound = 0

    async function* mockStream(
      _config: AiLlmSettings,
      messages: AiPromptMessage[],
      _signal: AbortSignal,
      toolsOrOptions?: unknown
    ): AsyncGenerator<StreamPart> {
      streamRound += 1
      const hasTools =
        (Array.isArray(toolsOrOptions) && toolsOrOptions.length > 0) ||
        (toolsOrOptions &&
          typeof toolsOrOptions === 'object' &&
          Array.isArray((toolsOrOptions as { tools?: unknown[] }).tools) &&
          ((toolsOrOptions as { tools: unknown[] }).tools?.length || 0) > 0)

      if (streamRound === 1 && hasTools) {
        yield { reasoning: '先去网上查一下' }
        yield {
          toolCalls: [
            {
              id: 'call_web_1',
              name: 'web_search',
              arguments: JSON.stringify({ query: '测试查询' })
            }
          ],
          finishReason: 'tool_calls'
        }
        return
      }
      const hasToolMsg = messages.some((m) => m.role === 'tool')
      assert.equal(hasToolMsg, true, 'second round should include tool result')
      yield { text: '根据搜索结果：答案' }
    }

    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'tools', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: {
            enabled: true,
            academicEnabled: false,
            sciverseEnabled: false,
            backend: 'none'
          },
          engines: [
            {
              id: 'default',
              name: 't',
              baseUrl: 'https://example.test/v1',
              apiKey: 'k',
              model: 'm',
              fallbackModel: '',
              temperature: 0.3,
              timeoutMs: 5000
            }
          ]
        }),
      history,
      stream: mockStream
    })

    const userMessages: AiHistoryMessage[] = [
      { id: 'u1', role: 'user', content: '帮我搜一下测试查询' }
    ]
    history.createConversation('book-agent', '测试')
    const conv = history.listConversations('book-agent')
    await service.chat(
      'req-1',
      {
        bookId: 'book-agent',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: userMessages
      },
      {
        send: (channel, payload) => {
          events.push({ channel, payload })
        }
      }
    )

    const done = events.find((e) => e.channel === 'ai:chat:done')
    assert.ok(done, 'should emit done')
    assert.equal(done.payload.cancelled, false)

    const chunks = events.filter((e) => e.channel === 'ai:chat:chunk')
    const text = chunks.map((c) => String(c.payload.text || '')).join('')
    const reasoning = chunks.map((c) => String(c.payload.reasoning || '')).join('')
    assert.match(text, /根据搜索结果/)
    assert.match(reasoning, /先去网上查一下/, 'intermediate tool round must stream reasoning')
    const calling = events.find(
      (e) =>
        e.channel === 'ai:chat:sources' &&
        Array.isArray(e.payload.toolTraces) &&
        (e.payload.toolTraces as Array<{ summary?: string }>).some((t) => t.summary === '调用中…')
    )
    assert.ok(calling, 'should emit in-progress tool status before executing')
    assert.ok(streamRound >= 2, `expected >=2 stream rounds, got ${streamRound}`)
    const saved = history.loadConversation('book-agent', conv.activeId || '')
    const last = saved.at(-1)
    assert.ok(last?.steps?.some((s) => s.type === 'reasoning'), 'saved steps include reasoning')
    assert.ok(last?.steps?.some((s) => s.type === 'tool'), 'saved steps include tool')
    assert.ok(last?.steps?.some((s) => s.type === 'text'), 'saved steps include text')
    history.flushSync()
    console.log('  ok agent loop executes tool_call then answers')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runDirectAnswerStreams(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-agent-stream-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const events: Array<{ channel: string; payload: Record<string, unknown> }> = []
    async function* mockStream(): AsyncGenerator<StreamPart> {
      yield { reasoning: '章内能答' }
      yield { text: '第一段' }
      yield { text: '第二段' }
    }
    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'tools', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: {
            enabled: true,
            academicEnabled: false,
            sciverseEnabled: false,
            backend: 'none'
          },
          engines: [
            {
              id: 'default',
              name: 't',
              baseUrl: 'https://example.test/v1',
              apiKey: 'k',
              model: 'm',
              fallbackModel: '',
              temperature: 0.3,
              timeoutMs: 5000
            }
          ]
        }),
      history,
      stream: mockStream
    })
    history.createConversation('book-direct', '测试')
    await service.chat(
      'req-direct',
      {
        bookId: 'book-direct',
        bookTitle: '测试书',
        messages: [{ id: 'u1', role: 'user', content: '这句话什么意思' }]
      },
      { send: (channel, payload) => events.push({ channel, payload }) }
    )
    const textChunks = events.filter(
      (e) => e.channel === 'ai:chat:chunk' && e.payload.text
    )
    assert.ok(textChunks.length >= 2, `direct answer should live-stream, got ${textChunks.length}`)
    assert.equal(
      textChunks.map((c) => String(c.payload.text || '')).join(''),
      '第一段第二段'
    )
    const searching = events.find(
      (e) => e.channel === 'ai:chat:sources' && e.payload.status === 'searching'
    )
    if (searching) {
      assert.equal(searching.payload.webSearchUsed, false)
    }
    const doneSources = [...events]
      .reverse()
      .find((e) => e.channel === 'ai:chat:sources')
    assert.equal(doneSources?.payload.webSearchUsed, false)
    console.log('  ok first-round answer streams live and webSearchUsed stays false')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runBuiltinValidate(): Promise<void> {
  const result = await executeBuiltinTool('web_search', '{}', {
    settings: mergeAiSettings({ webSearch: { enabled: true, backend: 'none' } }),
    signal: new AbortController().signal
  })
  assert.match(result.content, /query/)
  console.log('  ok executeBuiltinTool validates query')
}

async function runForceToolsTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-force-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const events: Array<{ channel: string; payload: Record<string, unknown> }> = []
    /** 每轮 stream 收到的 toolChoice（断言强制第一轮 = required） */
    const seenToolChoices: Array<string | undefined> = []
    let streamRound = 0

    async function* mockStream(
      _config: AiLlmSettings,
      _messages: AiPromptMessage[],
      _signal: AbortSignal,
      toolsOrOptions?: unknown
    ): AsyncGenerator<StreamPart> {
      streamRound += 1
      const opts = (toolsOrOptions && typeof toolsOrOptions === 'object'
        ? toolsOrOptions
        : {}) as { toolChoice?: string; tools?: unknown[] }
      seenToolChoices.push(opts.toolChoice)
      if (streamRound === 1 && Array.isArray(opts.tools) && opts.tools.length > 0) {
        yield {
          toolCalls: [
            {
              id: 'call_force_1',
              name: 'web_search',
              arguments: JSON.stringify({ query: '强制查询' })
            }
          ],
          finishReason: 'tool_calls'
        }
        return
      }
      yield { text: '强制答案' }
    }

    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'auto', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: {
            enabled: true,
            academicEnabled: false,
            sciverseEnabled: false,
            backend: 'none'
          },
          engines: [
            {
              id: 'default',
              name: 't',
              baseUrl: 'https://example.test/v1',
              apiKey: 'k',
              model: 'm',
              fallbackModel: '',
              temperature: 0.3,
              timeoutMs: 5000
            }
          ]
        }),
      history,
      stream: mockStream
    })

    history.createConversation('book-force', '测试')
    const conv = history.listConversations('book-force')
    await service.chat(
      'req-force',
      {
        bookId: 'book-force',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: [{ id: 'u1', role: 'user', content: '你好' }],
        forceTools: true
      },
      { send: (channel, payload) => events.push({ channel, payload }) }
    )
    // 强制第一轮 toolChoice=required
    assert.equal(seenToolChoices[0], 'required', 'forceTools: first round toolChoice must be required')
    // 问候 + 强制仍下发工具（第一轮带 tools），所以走了 agent 而非被跳过
    assert.ok(seenToolChoices.length >= 1, 'forceTools + greeting must still dispatch tools')
    const done = events.find((e) => e.channel === 'ai:chat:done')
    assert.ok(done, 'forceTools should emit done')
    const text = events
      .filter((e) => e.channel === 'ai:chat:chunk')
      .map((c) => String(c.payload.text || ''))
      .join('')
    assert.match(text, /强制答案/)
    history.flushSync()
    console.log('  ok forceTools sets toolChoice=required on round 1 and still dispatches tools for greetings')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runForceToolsNoToolsTest(): Promise<void> {
  // 强制但没有任何可用工具：不崩，退回无工具路径
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-force-notools-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const events: Array<{ channel: string; payload: Record<string, unknown> }> = []
    async function* mockStream(): AsyncGenerator<StreamPart> {
      yield { text: '没有工具也能答' }
    }
    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'auto', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: { enabled: false, academicEnabled: false, sciverseEnabled: false },
          engines: [
            {
              id: 'default',
              name: 't',
              baseUrl: 'https://example.test/v1',
              apiKey: 'k',
              model: 'm',
              fallbackModel: '',
              temperature: 0.3,
              timeoutMs: 5000
            }
          ]
        }),
      history,
      stream: mockStream
    })
    history.createConversation('book-notools', '测试')
    await service.chat(
      'req-notools',
      {
        bookId: 'book-notools',
        bookTitle: '测试书',
        messages: [{ id: 'u1', role: 'user', content: '你好' }],
        forceTools: true
      },
      { send: (channel, payload) => events.push({ channel, payload }) }
    )
    const done = events.find((e) => e.channel === 'ai:chat:done')
    assert.ok(done, 'forceTools with no tools must not crash; still emits done')
    console.log('  ok forceTools with no available tools falls back gracefully')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runForceAcademicTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ting-ear-force-acad-'))
  try {
    const history = new JsonAiHistoryRepository(dir)
    const events: Array<{ channel: string; payload: Record<string, unknown> }> = []
    /** 每轮 stream 收到的 toolChoice */
    const seenToolChoices: Array<unknown> = []
    let streamRound = 0

    async function* mockStream(
      _config: AiLlmSettings,
      _messages: AiPromptMessage[],
      _signal: AbortSignal,
      toolsOrOptions?: unknown
    ): AsyncGenerator<StreamPart> {
      streamRound += 1
      const opts = (toolsOrOptions && typeof toolsOrOptions === 'object'
        ? toolsOrOptions
        : {}) as { toolChoice?: unknown; tools?: unknown[] }
      seenToolChoices.push(opts.toolChoice)
      if (streamRound === 1 && Array.isArray(opts.tools) && opts.tools.length > 0) {
        yield {
          toolCalls: [
            {
              id: 'call_acad_1',
              name: 'academic_search',
              arguments: JSON.stringify({ query: '论文查询' })
            }
          ],
          finishReason: 'tool_calls'
        }
        return
      }
      yield { text: '学术答案' }
    }

    const service = new AiService({
      getSettings: () =>
        mergeAiSettings({
          ...AI_DEFAULTS,
          agent: { mode: 'auto', maxToolRounds: 4 },
          retrieval: { enabled: false },
          webSearch: {
            enabled: true,
            academicEnabled: true,
            sciverseEnabled: false,
            backend: 'none'
          },
          engines: [
            {
              id: 'default',
              name: 't',
              baseUrl: 'https://example.test/v1',
              apiKey: 'k',
              model: 'm',
              fallbackModel: '',
              temperature: 0.3,
              timeoutMs: 5000
            }
          ]
        }),
      history,
      stream: mockStream
    })

    history.createConversation('book-acad', '测试')
    const conv = history.listConversations('book-acad')
    await service.chat(
      'req-acad',
      {
        bookId: 'book-acad',
        bookTitle: '测试书',
        conversationId: conv.activeId || undefined,
        messages: [{ id: 'u1', role: 'user', content: '查一下相关论文' }],
        forceTools: true,
        forceToolName: 'academic_search'
      },
      { send: (channel, payload) => events.push({ channel, payload }) }
    )
    // 强制学术：第一轮 toolChoice 必须是指定函数对象，而非泛 required
    const firstChoice = seenToolChoices[0] as { type?: string; function?: { name?: string } } | string | undefined
    assert.ok(
      typeof firstChoice === 'object' &&
        firstChoice?.type === 'function' &&
        firstChoice?.function?.name === 'academic_search',
      `forceToolName: first round toolChoice must be {type:function,function:{name:academic_search}}, got ${JSON.stringify(firstChoice)}`
    )
    const done = events.find((e) => e.channel === 'ai:chat:done')
    assert.ok(done, 'forceAcademic should emit done')
    const text = events
      .filter((e) => e.channel === 'ai:chat:chunk')
      .map((c) => String(c.payload.text || ''))
      .join('')
    assert.match(text, /学术答案/)
    history.flushSync()
    console.log('  ok forceToolName=academic_search sets toolChoice to named function on round 1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void (async () => {
  await runBuiltinValidate()
  await runAgentLoopTest()
  await runDirectAnswerStreams()
  await runForceToolsTest()
  await runForceToolsNoToolsTest()
  await runForceAcademicTest()
  console.log('Tool agent result: passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
