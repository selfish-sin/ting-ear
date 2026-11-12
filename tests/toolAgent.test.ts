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
  toolsSystemPrompt,
  fitToolPayload,
  clipTextHeadTail,
  perItemBudget,
  formatWebToolResult,
  buildWebSearchOptions
} from '../electron/services/ai/tool-registry'
import type { WebSearchResult } from '../electron/services/ai/web-search-service'
import { FORCE_CAP_TO_TOOL } from '../electron/services/ai/chat-prompt'
import { extractStreamMeta, streamPartFromData } from '../electron/services/ai/llm-caller'
import { exposeMcpToolName, formatMcpToolResult } from '../electron/services/ai/mcp-host'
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
    nmem: { enabled: false },
    webSearch: { enabled: false, academicEnabled: false, sciverseEnabled: false }
  })
  assert.equal(listBuiltinToolDefs(allOff).length, 0)

  const allOn = mergeAiSettings({
    retrieval: { enabled: true },
    nmem: { enabled: true },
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
    ['search_book', 'search_nmem', 'academic_search', 'web_search'].sort()
  )
  // nmem 默认开：缺省设置下 search_nmem 也应注册
  assert.equal(
    mergeAiSettings({}).nmem.enabled && listBuiltinToolDefs(mergeAiSettings({})).some(
      (t) => t.function.name === 'search_nmem'
    ),
    true
  )
  assert.equal(isBuiltinTool('search_book'), true)
  assert.equal(isBuiltinTool('search_nmem'), true)
  assert.equal(isBuiltinTool('mcp_zotero_x'), false)
  const withoutBook = excludePrefetchedBookTool(listBuiltinToolDefs(allOn), true).map(
    (t) => t.function.name
  )
  assert.equal(withoutBook.includes('search_book'), false)
  // 预检索命中书内只挡 search_book，不挡 search_nmem（跨书知识库仍可调）
  assert.equal(withoutBook.includes('search_nmem'), true)
  const hint = toolsSystemPrompt(['web_search'], { bookEvidenceAlreadyInjected: true })
  assert.match(hint?.content || '', /不要再调用 search_book/)
  // 学术引导：学术工具在列时含触发词；强制学术时含「必须先」
  const acadHint = toolsSystemPrompt(['web_search', 'academic_search'])
  assert.match(acadHint?.content || '', /论文.*academic_search/)
  const forceAcadHint = toolsSystemPrompt(['academic_search'], { forceToolNames: ['academic_search'] })
  assert.match(forceAcadHint?.content || '', /必须先调用 academic_search/)
  // nmem 引导：工具在列时含跨书提示
  const nmemHint = toolsSystemPrompt(['search_book', 'search_nmem'])
  assert.match(nmemHint?.content || '', /search_nmem/)
  console.log('  ok builtin tool defs respect switches + academic/nmem guidance')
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

/**
 * web_search 工具路径的配置组装（回归）。
 * 必须先过 `webSearchConfigs(settings)` 拿到注册表各源 Key——曾只传旧的 ollama
 * 平铺字段，Tavily/豆包被判 no-key 跳过，链上只剩 402/429/不可达的兜底源，
 * 表现为对话里「联网搜索全部失败」。
 */
async function runWebToolOptionsTest(): Promise<void> {
  const settings = mergeAiSettings({
    webSearch: {
      enabled: true,
      backend: 'auto',
      providers: {
        tavily: { apiKey: 'tvly-test-key', enabled: true, priority: 0 },
        doubao: { apiKey: 'ark-test-key', priority: 1 }
      },
      doubaoModel: 'doubao-seed-2-1-lite-260915',
      doubaoMode: 'deep'
    }
  })
  const opts = buildWebSearchOptions(settings, 5, new AbortController().signal)
  assert.equal(opts.preferred, 'auto')
  assert.equal(opts.maxResults, 5)
  assert.equal(opts.configs?.tavily?.apiKey, 'tvly-test-key', 'tavily key must reach the chain')
  assert.equal(opts.configs?.doubao?.apiKey, 'ark-test-key', 'doubao key must reach the chain')
  assert.equal(
    opts.providerOptions?.doubao?.model,
    'doubao-seed-2-1-lite-260915',
    'doubao model must reach the chain'
  )
  assert.equal(opts.providerOptions?.doubao?.deep, true, 'doubao mode must reach the chain')
  console.log('  ok web_search tool path forwards registry configs + provider options')
}

async function runBuiltinValidate(): Promise<void> {
  const result = await executeBuiltinTool('web_search', '{}', {
    settings: mergeAiSettings({ webSearch: { enabled: true, backend: 'none' } }),
    signal: new AbortController().signal
  })
  assert.match(result.content, /query/)
  console.log('  ok executeBuiltinTool validates query')
}

/** search_nmem：一等工具执行 + 错误路径 + 强制映射 */
async function runSearchNmemTest(): Promise<void> {
  const settings = mergeAiSettings({ nmem: { enabled: true } })
  const signal = new AbortController().signal

  // 正常路径：跨书命中，payload 可解析、sources 挂引用
  {
    const result = await executeBuiltinTool('search_nmem', JSON.stringify({ query: '跨书查' }), {
      settings,
      signal,
      retrieveNmem: async () => [
        { id: 'm1', content: '书甲的关键段落', source: '书甲 [bookId=b1]', score: 0.9 },
        { id: 'm2', content: '书乙的关键段落', source: '[bookId=b2][ch=3] 书乙·第三章', score: 0.8 }
      ]
    })
    const parsed = JSON.parse(result.content) as { count: number; results: Array<{ book: string }> }
    assert.equal(parsed.count, 2)
    assert.equal(result.sources?.length, 2)
    assert.equal(parsed.results[0].book, '书甲')
    console.log('  ok search_nmem returns cross-book sources with parseable payload')
  }

  // 未接线 / 已关闭：可行动错误
  {
    const notWired = await executeBuiltinTool('search_nmem', '{"query":"q"}', { settings, signal })
    assert.match(notWired.content, /未接线/)
    const disabled = await executeBuiltinTool('search_nmem', '{"query":"q"}', {
      settings: mergeAiSettings({ nmem: { enabled: false } }),
      signal,
      retrieveNmem: async () => []
    })
    assert.match(disabled.content, /已关闭/)
    console.log('  ok search_nmem reports actionable errors when off/unwired')
  }

  // 检索抛错（如离线）：错误消息 + hint，JSON 合法
  {
    const failed = await executeBuiltinTool('search_nmem', '{"query":"q"}', {
      settings,
      signal,
      retrieveNmem: async () => {
        throw new Error('connect ECONNREFUSED')
      }
    })
    const parsed = JSON.parse(failed.content) as { error: string; hint: string }
    assert.match(parsed.error, /ECONNREFUSED/)
    assert.match(parsed.hint, /nmem/)
    console.log('  ok search_nmem surfaces nmem failure with hint')
  }

  // 强制映射：nmem → search_nmem（不再映射 search_book，全库模式强制不再空池）
  assert.equal(FORCE_CAP_TO_TOOL.nmem, 'search_nmem')
  assert.equal(FORCE_CAP_TO_TOOL.book, 'search_book')
  console.log('  ok force-cap mapping: nmem → search_nmem (no empty pool in global scope)')
}

/** 工具结果预算装配：JSON 永不破损、保条数优先、头尾分保、超限丢尾部如实报 dropped */
async function runFitPayloadTest(): Promise<void> {
  // 纯函数：紧预算下丢尾部条目并如实报 dropped（per 条均摊下限 300，20 条装不进 3000）
  {
    const items = Array.from({ length: 20 }, (_, i) => ({
      title: `条目${i + 1}`,
      body: '长'.repeat(800)
    }))
    const json = fitToolPayload(
      items,
      {
        textOf: (it) => it.body,
        withText: (it, body) => ({ ...it, body })
      },
      (kept, dropped) => ({
        count: kept.length,
        ...(dropped > 0 ? { dropped } : {}),
        results: kept.map((it) => ({ title: it.title, body: it.body }))
      }),
      3000
    )
    assert.equal(json.length <= 3000, true, 'fitted json within budget')
    const parsed = JSON.parse(json) as { count: number; dropped?: number; results: unknown[] }
    assert.equal(typeof parsed.count, 'number')
    assert.equal(typeof parsed.dropped, 'number', 'dropped reported honestly')
    assert.equal(parsed.count >= 1, true, 'at least one item kept')
    assert.equal(parsed.count + (parsed.dropped || 0), 20)
    assert.equal(parsed.results.length, parsed.count)
    console.log('  ok fitToolPayload keeps JSON parseable and reports dropped')
  }

  // 纯函数：宽预算下全部保留（正文按均摊截断，不丢条）
  {
    const items = Array.from({ length: 6 }, (_, i) => ({
      title: `条目${i + 1}`,
      body: '长'.repeat(3000)
    }))
    const json = fitToolPayload(
      items,
      {
        textOf: (it) => it.body,
        withText: (it, body) => ({ ...it, body })
      },
      (kept, dropped) => ({
        count: kept.length,
        ...(dropped > 0 ? { dropped } : {}),
        results: kept.map((it) => ({ title: it.title, body: it.body }))
      }),
      12000
    )
    const parsed = JSON.parse(json) as { count: number; dropped?: number; results: Array<{ body: string }> }
    assert.equal(parsed.count, 6)
    assert.equal(parsed.dropped, undefined, 'wide budget keeps all items, no dropped field')
    assert.ok(parsed.results.every((r) => r.body.length <= 2000 + 1), 'per-item budget（2000）respected')
    console.log('  ok fitToolPayload keeps all items under wide budget')
  }

  // 纯函数：头尾分保截断——短文本原样；超长留头留尾、不切开句子、长度不超预算
  {
    assert.equal(clipTextHeadTail('短文本', 100), '短文本', 'short text untouched')
    assert.equal(clipTextHeadTail('', 100), '', 'empty text untouched')
    const long = '开头结论。' + '中间内容。'.repeat(200) + '尾部数据 42%'
    const clipped = clipTextHeadTail(long, 300)
    assert.equal(clipped.length <= 300, true, 'clipped within budget')
    assert.equal(clipped.startsWith('开头结论。'), true, 'keeps head')
    assert.equal(clipped.endsWith('尾部数据 42%'), true, 'keeps tail (结论常落在尾部)')
    assert.equal(/（此处省略 \d+ 字）/.test(clipped), true, 'omission mark reports omitted chars')
    console.log('  ok clipTextHeadTail keeps head+tail within budget')
  }

  // 纯函数：默认预算（20000）下 5 条长结果全部保留——旧策略按 2240 均摊 + 丢尾部条目会只剩 4 条
  {
    const items = Array.from({ length: 5 }, (_, i) => ({
      title: `结果${i + 1}`,
      body: '开头要点。' + '细'.repeat(2890) + '结尾结论。'
    }))
    const json = fitToolPayload(
      items,
      {
        textOf: (it) => it.body,
        withText: (it, body) => ({ ...it, body })
      },
      (kept, dropped) => ({
        count: kept.length,
        ...(dropped > 0 ? { dropped } : {}),
        results: kept.map((it) => ({ title: it.title, body: it.body }))
      }),
      20000
    )
    const parsed = JSON.parse(json) as {
      count: number
      dropped?: number
      results: Array<{ body: string }>
    }
    assert.equal(json.length <= 20000, true, 'json within default budget')
    assert.equal(parsed.count, 5, 'all five results kept（不再丢尾部条目）')
    assert.equal(parsed.dropped, undefined, 'no item dropped for length')
    assert.ok(parsed.results.every((r) => r.body.length <= 2000), 'per-item budget（2000）respected')
    assert.ok(
      parsed.results.every((r) => /（此处省略 \d+ 字）/.test(r.body)),
      'long bodies use head+tail omission instead of head-only slice'
    )
    console.log('  ok fitToolPayload keeps all 5 long results under default budget')
  }

  // 全链路：search_book topK 大 + 长内容 → executeBuiltinTool 返回的 content 必可 parse
  {
    const settings = mergeAiSettings({ retrieval: { enabled: true, topK: 20 } })
    const memories = Array.from({ length: 20 }, (_, i) => ({
      id: `m${i}`,
      content: `第${i + 1}段内容。` + '细'.repeat(800),
      source: `[bookId=bk][ch=${i}] 第${i + 1}章`,
      score: 0.9 - i * 0.01
    }))
    const result = await executeBuiltinTool('search_book', '{"query":"长内容"}', {
      settings,
      signal: new AbortController().signal,
      bookId: 'bk',
      retrieve: async () => memories
    })
    const parsed = JSON.parse(result.content) as {
      count: number
      dropped?: number
      results: Array<{ content: string }>
    }
    assert.equal(result.content.length <= 20000, true, 'default budget is 20000 chars')
    assert.equal(parsed.count + (parsed.dropped || 0), 20)
    assert.equal(result.sources?.length, 20, 'sources for UI keep all hits')
    for (const r of parsed.results) {
      assert.equal(r.content.length > 0, true)
    }
    console.log('  ok search_book payload stays parseable under budget pressure')
  }
}

/** 联网工具结果 JSON：要点综合层（digest）与摘要状态如实透传（纯函数，不打网络） */
async function runWebToolFormatTest(): Promise<void> {
  const base = (title: string, url: string, snippet: string) => ({
    title,
    url,
    snippet,
    provider: 'doubao' as const,
    sourceType: '网页'
  })
  const results: WebSearchResult[] = [
    { ...base('来源一', 'https://example.com/a', '原文片段一'), digest: '要点一' },
    base('来源二', 'https://example.com/b', '原文片段二')
  ]

  const withDigest = formatWebToolResult(results, '联网搜索', 'aux 摘要 1/2 条')
  const parsed = JSON.parse(withDigest.content) as {
    count: number
    synthesis?: string
    results: Array<{ cite: string; digest?: string; snippet: string }>
  }
  assert.equal(parsed.count, 2)
  assert.equal(parsed.synthesis, 'aux 摘要 1/2 条', 'synthesis note surfaced to model')
  assert.equal(parsed.results[0].cite, 'W1', 'cite key aligned with [W1] in answers')
  assert.equal(parsed.results[0].digest, '要点一', 'digest attached to its own item')
  assert.equal(parsed.results[1].digest, undefined, 'item without digest keeps no field')
  assert.equal(withDigest.webSearchUsed, true)
  assert.equal(withDigest.webSources?.length, 2, 'UI keeps full list')

  const plain = formatWebToolResult(
    [base('来源一', 'https://example.com/a', '原文片段一')],
    '联网搜索'
  )
  const parsedPlain = JSON.parse(plain.content) as {
    synthesis?: string
    results: Array<{ digest?: string }>
  }
  assert.equal(parsedPlain.synthesis, undefined, 'no synthesis field when synthesis未应用')
  assert.equal(parsedPlain.results[0].digest, undefined)
  console.log('  ok formatWebToolResult carries digest + synthesis note')
}

/** 预算单点（text-budget）：perItemBudget 边界 + MCP 结果与内置工具同一套头尾分保 */
async function runTextBudgetTest(): Promise<void> {
  assert.equal(perItemBudget(5, 20000), 2000, '条数少 → 单条上限 2000')
  assert.equal(perItemBudget(20, 3000), 300, '条数多 → 压到下限保条数')
  assert.equal(perItemBudget(6, 12000), 1866, '中档按均摊')
  assert.equal(perItemBudget(1, 40), 40, '极小总预算下单条不得超过总预算（否则吃穿整轮）')
  console.log('  ok perItemBudget is items-first with a bounded floor')

  // MCP 工具结果：超长走头尾分保（不再 slice(0, max) + 「…(已截断)」头部硬切）
  const longOutput = '头部命令输出。' + '中'.repeat(30000) + '尾部错误码 0'
  const formatted = formatMcpToolResult({ content: [{ type: 'text', text: longOutput }] })
  assert.equal(formatted.length <= 20000, true, 'MCP 结果受 RESULT_CHAR_LIMIT 约束')
  assert.equal(formatted.startsWith('头部命令输出。'), true, 'keeps head')
  assert.equal(formatted.endsWith('尾部错误码 0'), true, 'keeps tail（结论/错误码常在尾部）')
  assert.equal(/（此处省略 \d+ 字）/.test(formatted), true, 'omitted chars reported')
  assert.equal(formatted.includes('已截断'), false, '不再用「…(已截断)」头部硬切标记')
  console.log('  ok MCP tool result shares head+tail budget')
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
          nmem: { enabled: false },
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
  await runWebToolOptionsTest()
  await runBuiltinValidate()
  await runSearchNmemTest()
  await runFitPayloadTest()
  await runWebToolFormatTest()
  await runTextBudgetTest()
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
