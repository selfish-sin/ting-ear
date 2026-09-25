import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import {
  AiServiceError,
  extractErrorDetails,
  listModels,
  resetTransportMemo,
  resolveAxiosProxyConfig,
  resolveTransportOrder,
  runWithTransportFallback,
  sanitizeProxyUrl,
  streamChat,
  streamPartFromData,
  withTransportFallback
} from '../electron/services/ai/llm-caller'
import type { AiLlmSettings, AiPromptMessage } from '../src/global'

const originalFetch = globalThis.fetch

const config: AiLlmSettings = {
  baseUrl: 'https://example.test/v1',
  apiKey: 'test-key',
  model: 'primary-model',
  fallbackModel: 'fallback-model',
  temperature: 0.3,
  timeoutMs: 5000
}

const messages: AiPromptMessage[] = [{ role: 'user', content: '你好' }]

function sseResponse(parts: string[], status = 200): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part))
        controller.close()
      }
    }),
    { status, headers: { 'content-type': 'text/event-stream' } }
  )
}

async function collect(
  signal = new AbortController().signal,
  settings: AiLlmSettings = config
): Promise<string[]> {
  const chunks: string[] = []
  for await (const chunk of streamChat(settings, messages, signal)) {
    if (chunk.text) chunks.push(chunk.text)
  }
  return chunks
}

async function collectParts(
  signal = new AbortController().signal,
  settings: AiLlmSettings = config
) {
  const parts: Array<{ text?: string; reasoning?: string }> = []
  for await (const chunk of streamChat(settings, messages, signal)) parts.push(chunk)
  return parts
}

async function run(): Promise<void> {
  console.log('\nLLM caller')

  try {
    let modelRequest: { url: string; authorization?: string } | null = null
    globalThis.fetch = async (input, init) => {
      modelRequest = {
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization') || undefined
      }
      return Response.json({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] })
    }
    assert.deepEqual(await listModels(config), ['model-a', 'model-b'])
    assert.equal(modelRequest?.url, 'https://example.test/v1/models')
    assert.equal(modelRequest?.authorization, 'Bearer test-key')
    console.log('  ok fetches and normalizes OpenAI-compatible model lists')

    const requestBodies: Array<Record<string, unknown>> = []
    globalThis.fetch = async (_input, init) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n',
        '\ndata: {"choices":[{"delta":{"content":"好"}}]}\n\n',
        'data: [DONE]\n\n'
      ])
    }

    assert.deepEqual(await collect(), ['你', '好'])
    assert.equal(requestBodies[0].model, 'primary-model')
    console.log('  ok parses split SSE chunks')

    // DeepSeek-R1 风格 reasoning_content
    assert.deepEqual(
      streamPartFromData(
        JSON.stringify({ choices: [{ delta: { reasoning_content: '先想一步' } }] })
      ),
      { reasoning: '先想一步' }
    )
    assert.deepEqual(
      streamPartFromData(JSON.stringify({ choices: [{ delta: { content: '答案' } }] })),
      { text: '答案' }
    )
    globalThis.fetch = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n',
        'data: {"choices":[{"delta":{"content":"结论"}}]}\n',
        'data: [DONE]\n\n'
      ])
    assert.deepEqual(await collectParts(), [{ reasoning: '思考' }, { text: '结论' }])
    console.log('  ok parses reasoning_content + content stream')

    let attempt = 0
    globalThis.fetch = async (_input, init) => {
      attempt += 1
      const body = JSON.parse(String(init?.body)) as { model: string }
      if (attempt === 1) {
        assert.equal(body.model, 'primary-model')
        return new Response('model unavailable', { status: 500 })
      }
      assert.equal(body.model, 'fallback-model')
      return sseResponse(['data: {"choices":[{"delta":{"content":"备用"}}]}\n\n', 'data: [DONE]\n\n'])
    }

    assert.deepEqual(await collect(), ['备用'])
    console.log('  ok retries once with the fallback model')

    globalThis.fetch = async () => new Response('unauthorized', { status: 401 })
    await assert.rejects(
      () => collect(),
      (error: unknown) => error instanceof AiServiceError && error.code === 'auth_failed'
    )
    console.log('  ok classifies authentication failures')

    globalThis.fetch = async (_input, init) => {
      const signal = init?.signal
      return new Response(
        new ReadableStream({
          start(controller) {
            signal?.addEventListener(
              'abort',
              () => controller.error(new DOMException('aborted', 'AbortError')),
              { once: true }
            )
          }
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
    }
    await assert.rejects(
      () => collect(new AbortController().signal, { ...config, fallbackModel: '', timeoutMs: 5 }),
      (error: unknown) => error instanceof AiServiceError && error.code === 'timeout'
    )
    console.log('  ok classifies timeouts that happen while reading the stream')

    globalThis.fetch = async () =>
      sseResponse([
        'data: {"error":{"message":"model rejected the request","type":"model_error"}}\n\n',
        'data: [DONE]\n\n'
      ])
    await assert.rejects(
      () => collect(new AbortController().signal, { ...config, fallbackModel: '' }),
      (error: unknown) =>
        error instanceof AiServiceError &&
        error.code === 'model_error' &&
        /model rejected/.test(error.message)
    )
    console.log('  ok rejects HTTP-200 streamed API error envelopes')

    globalThis.fetch = async () =>
      sseResponse(['data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n', 'data: [DONE]\n\n'])
    await assert.rejects(
      () => collect(),
      (error: unknown) => error instanceof AiServiceError && error.code === 'invalid_response'
    )
    console.log('  ok rejects streams that complete without answer content')

    // 代理 env 带引号时必须能清洗，否则 axios 会 Invalid URL
    assert.equal(sanitizeProxyUrl('"http://127.0.0.1:7897"'), 'http://127.0.0.1:7897')
    assert.equal(sanitizeProxyUrl("'http://127.0.0.1:7897'"), 'http://127.0.0.1:7897')
    assert.equal(sanitizeProxyUrl('http://127.0.0.1:7897'), 'http://127.0.0.1:7897')
    assert.equal(sanitizeProxyUrl(''), null)
    assert.equal(sanitizeProxyUrl('http://'), null)
    assert.equal(sanitizeProxyUrl('socks5://127.0.0.1:1080'), null)
    const prevHttps = process.env.HTTPS_PROXY
    const prevHttp = process.env.HTTP_PROXY
    try {
      process.env.HTTPS_PROXY = '"http://127.0.0.1:7897"'
      process.env.HTTP_PROXY = '"http://127.0.0.1:7897"'
      const proxy = resolveAxiosProxyConfig()
      assert.ok(proxy)
      assert.equal(proxy?.host, '127.0.0.1')
      assert.equal(proxy?.port, 7897)
      assert.equal(proxy?.protocol, 'http')
    } finally {
      if (prevHttps === undefined) delete process.env.HTTPS_PROXY
      else process.env.HTTPS_PROXY = prevHttps
      if (prevHttp === undefined) delete process.env.HTTP_PROXY
      else process.env.HTTP_PROXY = prevHttp
    }
    console.log('  ok sanitizes quoted proxy env vars for axios')

    // 传输自动路由：代理开着走代理，代理挂了（或关掉）自动落回直连。
    // 真实案例：本机 HTTPS_PROXY 指向已失效的 127.0.0.1:7897，导致直连可达的
    // https://meinianda.top/v1/models 报「Client network socket disconnected…」。
    const routeTarget = 'https://route-check.test/v1'
    const proxyChannelDown = new AiServiceError(
      'network_error',
      '无法连接模型服务：Client network socket disconnected before secure TLS connection was established'
    )
    resetTransportMemo()
    assert.deepEqual(resolveTransportOrder(routeTarget), ['direct'], '无代理配置时只走直连')
    assert.deepEqual(
      resolveTransportOrder(routeTarget, { proxyAvailable: true }),
      ['proxy', 'direct'],
      '首次有代理配置时优先代理、直连兜底'
    )

    const fallbackKinds: string[] = []
    const fallbackTexts: string[] = []
    for await (const part of withTransportFallback<{ text?: string }>(
      ['proxy', 'direct'],
      routeTarget,
      new AbortController().signal,
      async function* (kind) {
        fallbackKinds.push(kind)
        if (kind === 'proxy') throw proxyChannelDown
        yield { text: '直连成功' }
      }
    )) {
      if (part.text) fallbackTexts.push(part.text)
    }
    assert.deepEqual(fallbackKinds, ['proxy', 'direct'], '代理网络失败后应换直连重试')
    assert.deepEqual(fallbackTexts, ['直连成功'])
    assert.deepEqual(
      resolveTransportOrder(routeTarget, { proxyAvailable: true }),
      ['direct', 'proxy'],
      '走通直连后写入记忆，下次先试直连'
    )
    console.log('  ok falls back to direct when the proxy channel fails')

    // 已产出内容后失败不得换通道：否则用户会看到重复输出
    resetTransportMemo()
    const producedKinds: string[] = []
    await assert.rejects(
      async () => {
        for await (const part of withTransportFallback<{ text?: string }>(
          ['proxy', 'direct'],
          routeTarget,
          new AbortController().signal,
          async function* (kind) {
            producedKinds.push(kind)
            yield { text: '半截' }
            throw proxyChannelDown
          }
        )) {
          void part
        }
      },
      (error: unknown) => error instanceof AiServiceError && error.code === 'network_error'
    )
    assert.deepEqual(producedKinds, ['proxy'], '已产出内容后不得换通道重试')
    console.log('  ok does not switch transport after content was emitted')

    // 鉴权失败换条通道结果一样，不重试；但服务端已应答说明该通道网络层可用，应予记忆
    resetTransportMemo()
    const authKinds: string[] = []
    await assert.rejects(
      async () => {
        for await (const part of withTransportFallback<{ text?: string }>(
          ['direct', 'proxy'],
          routeTarget,
          new AbortController().signal,
          async function* (kind) {
            authKinds.push(kind)
            throw new AiServiceError('auth_failed', 'API Key 无效或没有访问权限', 401)
          }
        )) {
          void part
        }
      },
      (error: unknown) => error instanceof AiServiceError && error.code === 'auth_failed'
    )
    assert.deepEqual(authKinds, ['direct'], '鉴权失败不应换通道重试')
    assert.deepEqual(
      resolveTransportOrder(routeTarget, { proxyAvailable: true }),
      ['direct', 'proxy'],
      '服务端已应答的通道应写入记忆'
    )
    console.log('  ok keeps auth failures from switching transport')

    // 两条通道都失败：保留最后错误并标注试过的通道，避免「看不出在走代理」
    resetTransportMemo()
    await assert.rejects(
      async () => {
        for await (const part of withTransportFallback<{ text?: string }>(
          ['proxy', 'direct'],
          routeTarget,
          new AbortController().signal,
          async function* () {
            throw new AiServiceError('network_error', 'socket hang up')
          }
        )) {
          void part
        }
      },
      (error: unknown) =>
        error instanceof AiServiceError &&
        error.code === 'network_error' &&
        /已尝试本机代理、直连/.test(error.message)
    )
    resetTransportMemo()
    console.log('  ok reports both tried transports when every channel fails')

    // 非流式编排：嵌入请求与模型列表共用同一套顺序/回退/记忆规则
    resetTransportMemo()
    const syncKinds: string[] = []
    const syncResult = await runWithTransportFallback(
      ['proxy', 'direct'],
      routeTarget,
      new AbortController().signal,
      async (kind) => {
        syncKinds.push(kind)
        if (kind === 'proxy') throw proxyChannelDown
        return 'connected'
      }
    )
    assert.equal(syncResult, 'connected')
    assert.deepEqual(syncKinds, ['proxy', 'direct'], '非流式路径同样应在网络失败后换通道')
    assert.deepEqual(
      resolveTransportOrder(routeTarget, { proxyAvailable: true }),
      ['direct', 'proxy'],
      '非流式路径同样应写入传输记忆'
    )
    resetTransportMemo()
    console.log('  ok runWithTransportFallback mirrors the streaming path')

    // extractErrorDetails：axios stream 模式下非 2xx 的 error.response.data 可能是
    // 未消费的可读流（IncomingMessage）或 JSON 对象，不能只认 string——否则详情被吞成空。
    // 真实案例：LongCat 额度耗尽返回 HTTP 402 + stream body
    // {"error":{"message":"调用失败：Token 额度不足…"}}，但旧代码只 typeof==='string' 丢成了空。
    assert.equal(
      await extractErrorDetails('plain text error body'),
      'plain text error body'
    )
    assert.equal(
      await extractErrorDetails('x'.repeat(500)),
      'x'.repeat(300),
      'string 详情应截断到 300 字符'
    )

    // 可读流（模拟 axios responseType:'stream' 下的 IncomingMessage）
    const streamBody = '{"error":{"message":"调用失败：Token 额度不足"}}'
    const stream = Readable.from([Buffer.from(streamBody)])
    assert.equal(
      await extractErrorDetails(stream),
      streamBody,
      'stream 类型的 response.data 应读出正文作为详情'
    )

    // JSON 对象（axios 非 stream 模式 / 部分适配器会预解析）
    assert.equal(
      await extractErrorDetails({ error: { message: 'Token 额度不足' } }),
      'Token 额度不足',
      'JSON 对象应提取 error.message 作为详情'
    )
    assert.equal(
      await extractErrorDetails({ message: '直接 message 字段' }),
      '直接 message 字段',
      'JSON 对象无 error 时回退到顶层 message'
    )
    assert.equal(
      await extractErrorDetails({ unrelated: 1 }),
      '{"unrelated":1}',
      'JSON 对象无可识别错误字段时回退到 JSON 字符串'
    )
    assert.equal(await extractErrorDetails(null), '', 'null 详情为空字符串')
    assert.equal(await extractErrorDetails(undefined), '', 'undefined 详情为空字符串')
    console.log('  ok extractErrorDetails reads string/stream/object error bodies')

    console.log('LLM caller result: 15 passed')
  } finally {
    globalThis.fetch = originalFetch
  }
}

void run()
