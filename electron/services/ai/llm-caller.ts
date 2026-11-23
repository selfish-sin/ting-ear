import type { AiLlmSettings, AiPromptMessage, AiThinkingProbeResult } from '../../../src/global'
import axios from 'axios'
import { detectProvider } from '../../../src/aiProvider'

export type AiErrorCode =
  | 'auth_failed'
  | 'rate_limited'
  | 'timeout'
  | 'model_error'
  | 'network_error'
  | 'cancelled'
  | 'invalid_response'

export class AiServiceError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    message: string,
    public readonly status?: number
  ) {
    super(message)
    this.name = 'AiServiceError'
  }
}

/**
 * 清洗用户粘贴的 baseUrl：
 * - 去 BOM / 零宽字符 / 首尾空白
 * - 去掉误粘贴的成对引号（"..." 或 '...'）—— 这是 Invalid URL 的常见根因
 * - 去掉地址内部空白
 */
export function sanitizeBaseUrlInput(baseUrl: string | undefined | null): string {
  let raw = String(baseUrl ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
  // 反复剥外层引号（中英文）
  for (let i = 0; i < 3; i++) {
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'")) ||
      (raw.startsWith('“') && raw.endsWith('”')) ||
      (raw.startsWith('‘') && raw.endsWith('’'))
    ) {
      raw = raw.slice(1, -1).trim()
      continue
    }
    break
  }
  // URL 内不应有空白
  raw = raw.replace(/\s+/g, '')
  return raw
}

/** 规范化并校验 OpenAI 兼容 baseUrl，避免 Node fetch 抛出含糊的 Invalid URL */
export function normalizeBaseUrl(baseUrl: string | undefined | null): string {
  const raw = sanitizeBaseUrlInput(baseUrl)
  if (!raw) {
    throw new AiServiceError(
      'model_error',
      '未配置模型 API 地址。请打开设置 → AI，填写引擎的「服务地址」（如 https://api.deepseek.com/v1）'
    )
  }
  // 允许用户省略协议时补 https
  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(raw) ? raw : `https://${raw}`
  let parsed: URL
  try {
    parsed = new URL(withProtocol)
  } catch {
    throw new AiServiceError(
      'model_error',
      `模型 API 地址无效：${raw}。请去掉多余引号，使用完整 URL，例如 https://api.deepseek.com/v1`
    )
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiServiceError('model_error', `模型 API 仅支持 http/https，当前为 ${parsed.protocol}`)
  }
  if (!parsed.hostname) {
    throw new AiServiceError('model_error', `模型 API 地址缺少主机名：${raw}`)
  }
  return withProtocol.replace(/\/+$/, '')
}

function endpoint(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`
}

function modelsEndpoint(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/models`
}

function requestModelId(config: AiLlmSettings, model: string): string {
  if (
    /bigmodel\.cn|zhipuai/i.test(config.baseUrl) &&
    model.trim().toLowerCase() === 'glm-4.7-flash'
  ) {
    return 'glm-4.7'
  }
  return model
}

/** HTTP 状态 → 错误码（模型请求与嵌入请求共用同一套分类） */
export function errorCodeForStatus(status: number): AiErrorCode {
  if (status === 401 || status === 403) return 'auth_failed'
  if (status === 429) return 'rate_limited'
  return 'model_error'
}

function httpError(status: number, details: string): AiServiceError {
  const code = errorCodeForStatus(status)
  if (code === 'auth_failed') {
    return new AiServiceError(code, 'API Key 无效或没有访问权限', status)
  }
  if (code === 'rate_limited') {
    return new AiServiceError(code, '请求过于频繁，请稍后再试', status)
  }
  if (status >= 500) return new AiServiceError(code, `模型服务暂时不可用：${details}`, status)
  return new AiServiceError(code, `模型请求失败（HTTP ${status}）：${details}`, status)
}

/**
 * 「关闭思考」下发的厂商参数。
 * 只对明确支持的组合下发，其余返回 null（宁可不发，也不用未知字段换来 400）：
 * - 阿里云百炼 / DashScope 兼容模式：enable_thinking=false（qwen3 等思考档）
 * - 智谱 GLM-4.5+ / 火山方舟 thinking 系列：thinking={type:'disabled'}
 * - 中转站（provider=other）：仅当模型名像 qwen3/qwq 时按 enable_thinking 下发
 */
export function thinkingDisabledParams(
  baseUrl: string,
  model: string
): Record<string, unknown> | null {
  const provider = detectProvider(baseUrl)
  if (provider === 'dashscope') return { enable_thinking: false }
  if (provider === 'zhipu' || provider === 'volcengine') return { thinking: { type: 'disabled' } }
  if (provider === 'other' && /qwen3|qwq/i.test(model)) return { enable_thinking: false }
  // 书生（intern-ai）网关：thinking:{type:'disabled'} 实测生效——deepseek-v4.1-flash-1017
  // 在 480 预算下 reasoning=0、2.8s 出完整正文；enable_thinking:false 会被忽略（不要用）。
  if (/intern-ai\.org\.cn/i.test(baseUrl)) return { thinking: { type: 'disabled' } }
  return null
}

/**
 * 检测模型是否思考型、以及厂商认不认「禁用思考」参数（设置页「检测思考」按钮调它）。
 *
 * 为什么需要它：`thinkingDisabledParams` 是按厂商硬编码的白名单，没列到的厂一律不下发
 * （怕 400 打断请求）。但「没列到」不等于「不支持」——书生的代理网关就认
 * `thinking:{type:'disabled'}`。让用户点一下探测，比在代码里替所有厂商赌命靠谱。
 *
 * 省额度：先打一次不带参数的极小请求判断是否思考型；确认是思考型才打第二次。
 * 非思考型模型只花 1 次请求（max_tokens=64）。
 */
export async function probeThinkingSupport(
  config: AiLlmSettings
): Promise<AiThinkingProbeResult> {
  const started = Date.now()
  const url = endpoint(config.baseUrl)
  const timeout = Math.min(30_000, Math.max(5_000, config.timeoutMs || 15_000))
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`

  const call = async (extra?: Record<string, unknown>) => {
    const response = await axios.post(
      url,
      {
        model: config.model,
        messages: [{ role: 'user', content: '只回复两个字母：ok' }],
        max_tokens: 64,
        temperature: 0,
        stream: false,
        ...(extra ?? {})
      },
      { headers, timeout, validateStatus: () => true }
    )
    const data = response.data as {
      usage?: { completion_tokens_details?: { reasoning_tokens?: number } }
      choices?: Array<{ message?: { content?: string } }>
      error?: { message?: string }
    }
    return {
      status: Number(response.status) || 0,
      reasoning: Number(data?.usage?.completion_tokens_details?.reasoning_tokens) || 0,
      content: String(data?.choices?.[0]?.message?.content ?? ''),
      errorText: String(data?.error?.message ?? '')
    }
  }

  try {
    const baseline = await call()
    if (baseline.status >= 400) {
      return {
        ok: false,
        kind: 'error',
        message: `请求失败（HTTP ${baseline.status}）：${baseline.errorText || '模型或地址不可用'}`,
        latencyMs: Date.now() - started,
        detail: baseline.errorText
      }
    }
    if (baseline.reasoning <= 0) {
      return {
        ok: true,
        kind: 'not-thinking',
        message: '非思考型模型，不占推理预算，直接用即可',
        latencyMs: Date.now() - started,
        thinking: false
      }
    }

    const disabled = await call({ thinking: { type: 'disabled' } })
    if (disabled.status >= 400) {
      return {
        ok: true,
        kind: 'refused',
        message: `思考型；平台拒绝禁用参数（HTTP ${disabled.status}），只能保留思考或换模型`,
        latencyMs: Date.now() - started,
        thinking: true,
        detail: disabled.errorText
      }
    }
    if (disabled.reasoning > 0) {
      return {
        ok: true,
        kind: 'ignored',
        message: `思考型；禁用参数被忽略（仍有 ${disabled.reasoning} 推理 token），需放大 max_tokens 或换模型`,
        latencyMs: Date.now() - started,
        thinking: true,
        reasoningTokens: disabled.reasoning
      }
    }
    return {
      ok: true,
      kind: 'off-ok',
      message: '思考型；禁用参数生效，可打开本引擎的「关闭模型思考」',
      latencyMs: Date.now() - started,
      thinking: true,
      reasoningTokens: 0
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      kind: 'error',
      message: `检测失败：${detail}`,
      latencyMs: Date.now() - started,
      detail
    }
  }
}

/**
 * 从模型服务的错误响应体提取可读详情。
 *
 * axios 在 responseType:'stream' 下，非 2xx 会抛 AxiosError，其 response.data 是
 * **未消费的可读流**（IncomingMessage）而非字符串；部分适配器/非 stream 模式则会
 * 预解析成 JSON 对象。旧代码只认 string，导致这两类响应体被吞成空详情，
 * 用户只看到「HTTP 402:」却看不到服务端返回的「Token 额度不足」等关键信息。
 *
 * 支持三种形态：
 * - string：直接截断 300（保留旧行为）
 * - 可读流（含 pipe / asyncIterator）：异步读出再截断 300
 * - 对象：优先取 error.message → 顶层 message → 否则 JSON.stringify
 */
export async function extractErrorDetails(data: unknown): Promise<string> {
  if (typeof data === 'string') return data.slice(0, 300)
  if (data == null) return ''
  // 可读流：axios stream 模式下的 IncomingMessage
  if (
    (typeof (data as { pipe?: unknown }).pipe === 'function' ||
      typeof (data as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function')
  ) {
    let result = ''
    for await (const chunk of data as AsyncIterable<Buffer | string>) {
      result += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (result.length >= 300) break
    }
    return result.slice(0, 300)
  }
  // JSON 对象：提取 error.message / message，否则整体序列化
  if (typeof data === 'object') {
    const obj = data as { error?: { message?: unknown }; message?: unknown }
    const errMsg = obj.error?.message
    if (typeof errMsg === 'string' && errMsg.trim()) return errMsg.slice(0, 300)
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.slice(0, 300)
    try {
      return JSON.stringify(data).slice(0, 300)
    } catch {
      return ''
    }
  }
  return String(data).slice(0, 300)
}

/**
 * 清洗代理环境变量。Windows 上常被写成带引号的：
 *   HTTPS_PROXY="http://127.0.0.1:7897"
 * 引号会进 process.env，axios 解析时报 Invalid URL。
 */
export function sanitizeProxyUrl(value: string | undefined | null): string | null {
  if (value == null) return null
  let raw = String(value)
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
  if (!raw) return null
  for (let i = 0; i < 3; i++) {
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'")) ||
      (raw.startsWith('“') && raw.endsWith('”')) ||
      (raw.startsWith('‘') && raw.endsWith('’'))
    ) {
      raw = raw.slice(1, -1).trim()
      continue
    }
    break
  }
  raw = raw.replace(/\s+/g, '')
  if (!raw) return null
  // socks 等非 http(s) 代理留给其它实现；axios 默认代理只稳妥支持 http/https
  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(raw) ? raw : `http://${raw}`
  try {
    const parsed = new URL(withProtocol)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return withProtocol
  } catch {
    return null
  }
}

type AxiosProxyConfig = {
  protocol: string
  host: string
  port: number
  auth?: { username: string; password: string }
}

/** 从环境变量解析可用代理；去掉引号后非法则返回 null（走直连 fetch） */
export function resolveAxiosProxyConfig(): AxiosProxyConfig | null {
  const candidates = [
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.HTTP_PROXY,
    process.env.http_proxy,
    process.env.ALL_PROXY,
    process.env.all_proxy
  ]
  for (const candidate of candidates) {
    const cleaned = sanitizeProxyUrl(candidate)
    if (!cleaned) continue
    try {
      const parsed = new URL(cleaned)
      const port =
        parsed.port && Number(parsed.port) > 0
          ? Number(parsed.port)
          : parsed.protocol === 'https:'
            ? 443
            : 80
      const config: AxiosProxyConfig = {
        protocol: parsed.protocol.replace(':', ''),
        host: parsed.hostname,
        port
      }
      if (parsed.username) {
        config.auth = {
          username: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password || '')
        }
      }
      return config
    } catch {
      continue
    }
  }
  return null
}

/** 模型请求的两条传输通道：走本机代理（axios）/ 直连（Node fetch） */
export type ModelTransport = 'proxy' | 'direct'

function transportLabel(kind: ModelTransport): string {
  return kind === 'proxy' ? '本机代理' : '直连'
}

/**
 * Electron 的 Node fetch 不读系统代理环境变量。
 * 仅在解析出合法代理时才有代理通道；带引号的非法代理不再强行走 axios。
 */
function hasProxyTransport(): boolean {
  return Boolean(process.versions.electron && resolveAxiosProxyConfig())
}

/**
 * 最近一次成功的传输方式，按目标 host 记忆。
 *
 * 记忆只决定「先试哪条路」，另一条永远作为兜底：用户开着代理就用代理，
 * 关掉代理（或代理节点挂了）时自动落到直连，不必手动切换。
 */
const TRANSPORT_MEMO_TTL_MS = 5 * 60 * 1000
const transportMemo = new Map<string, { kind: ModelTransport; at: number }>()

function targetHost(baseUrl: string): string {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).hostname
  } catch {
    return ''
  }
}

/**
 * 候选传输顺序。无记忆时若存在代理配置则优先代理——设代理的用户通常正是为了
 * 访问境外服务；命中记忆时把上次走通的那条排在前面，省掉一次失败等待。
 */
export function resolveTransportOrder(
  baseUrl: string,
  options?: { proxyAvailable?: boolean }
): ModelTransport[] {
  const proxyAvailable = options?.proxyAvailable ?? hasProxyTransport()
  if (!proxyAvailable) return ['direct']
  const memo = transportMemo.get(targetHost(baseUrl))
  if (memo && Date.now() - memo.at < TRANSPORT_MEMO_TTL_MS) {
    return memo.kind === 'proxy' ? ['proxy', 'direct'] : ['direct', 'proxy']
  }
  return ['proxy', 'direct']
}

function rememberTransport(baseUrl: string, kind: ModelTransport): void {
  if (transportMemo.size > 64) transportMemo.clear()
  transportMemo.set(targetHost(baseUrl), { kind, at: Date.now() })
}

/** 仅供测试：清空传输记忆 */
export function resetTransportMemo(): void {
  transportMemo.clear()
}

/**
 * 失败后能否换另一条传输通道重试。只在「网络层失败」且「本次尚未产出任何内容」时允许：
 * - 已产出内容再换通道会重复输出
 * - 鉴权/限流/HTTP 错误换条路结果一样
 * - timeout 不回退：避免把一次等待拖成两次（慢模型会被误伤）
 */
function canSwitchTransport(error: unknown, signal: AbortSignal, produced: boolean): boolean {
  if (produced || signal.aborted) return false
  return error instanceof AiServiceError && error.code === 'network_error'
}

/**
 * 该通道是否已「通信成功」——服务端回了 HTTP 响应。
 * 鉴权/限流/HTTP 错误都说明网络层是通的，据此记忆该通道；
 * 否则用户每次「测试连接」都要先白等一次失效代理。
 */
function transportReachable(error: unknown): boolean {
  return (
    error instanceof AiServiceError &&
    (error.code === 'auth_failed' ||
      error.code === 'rate_limited' ||
      error.code === 'model_error' ||
      error.code === 'invalid_response')
  )
}

/** 所有通道都失败时的统一出口：保留最后一条错误，并标注试过的通道便于定位 */
function transportExhaustedError(lastError: unknown, tried: ModelTransport[]): AiServiceError {
  const message = lastError instanceof Error ? lastError.message : String(lastError ?? '未知错误')
  return new AiServiceError(
    'network_error',
    tried.length > 1 ? `${message}（已尝试${tried.map(transportLabel).join('、')}）` : message
  )
}

/**
 * 按传输顺序依次尝试，网络层失败自动换下一条通道。
 *
 * 旧实现只要 env 里有代理就走代理、失败即抛，用户开着失效代理时连直连可达的
 * 站点都连不上（报「Client network socket disconnected…」），且错误里看不出在走代理。
 */
export async function* withTransportFallback<T>(
  order: ModelTransport[],
  baseUrl: string,
  signal: AbortSignal,
  run: (kind: ModelTransport) => AsyncGenerator<T>
): AsyncGenerator<T> {
  const tried: ModelTransport[] = []
  let lastError: unknown
  for (const kind of order) {
    tried.push(kind)
    let produced = false
    try {
      for await (const item of run(kind)) {
        produced = true
        yield item
      }
      rememberTransport(baseUrl, kind)
      return
    } catch (error) {
      if (!canSwitchTransport(error, signal, produced)) {
        // 服务端已应答（如 401）说明该通道网络层可用，同样值得记忆
        if (transportReachable(error)) rememberTransport(baseUrl, kind)
        throw error
      }
      lastError = error
    }
  }
  throw transportExhaustedError(lastError, tried)
}

/**
 * 非流式版本的传输回退（嵌入 / 模型列表这类一次性请求用它）。
 * 委托给流式版本，保证两条路径共用同一套顺序、回退与记忆规则。
 */
export async function runWithTransportFallback<T>(
  order: ModelTransport[],
  baseUrl: string,
  signal: AbortSignal,
  run: (kind: ModelTransport) => Promise<T>
): Promise<T> {
  let result: T | undefined
  let hasResult = false
  // 必须完整消费迭代器：中途 return 会触发 generator 的 return()，
  // 跳过 withTransportFallback 里的成功记忆写入
  for await (const value of withTransportFallback(
    order,
    baseUrl,
    signal,
    async function* (kind) {
      yield await run(kind)
    }
  )) {
    result = value
    hasResult = true
  }
  if (!hasResult) throw new AiServiceError('network_error', '无法连接模型服务')
  return result as T
}

async function axiosError(
  error: unknown,
  signal: AbortSignal,
  timedOut: boolean,
  requestUrl?: string
): Promise<AiServiceError> {
  if (error instanceof AiServiceError) return error
  if (signal.aborted) return new AiServiceError('cancelled', '请求已取消')
  if (timedOut || (axios.isAxiosError(error) && error.code === 'ECONNABORTED')) {
    return new AiServiceError('timeout', '模型请求超时')
  }
  if (axios.isAxiosError(error) && error.response) {
    // stream 模式下 response.data 是未消费的可读流，必须异步读才能拿到服务端错误正文
    const details = await extractErrorDetails(error.response.data)
    return httpError(error.response.status, details)
  }
  const detail = error instanceof Error ? error.message : String(error)
  const proxy = resolveAxiosProxyConfig()
  const rawProxy =
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.https_proxy ||
    process.env.http_proxy ||
    ''
  const proxyHint = /invalid url/i.test(detail)
    ? proxy
      ? `；当前代理 ${proxy.protocol}://${proxy.host}:${proxy.port}`
      : rawProxy
        ? `；本机代理环境变量非法（原始值：${rawProxy}），请去掉引号，例如 http://127.0.0.1:7897`
        : ''
    : ''
  const urlHint = requestUrl ? `（请求：${requestUrl}）` : ''
  return new AiServiceError(
    'network_error',
    `无法连接模型服务：${detail}${urlHint}${proxyHint}`
  )
}

/** axios 请求公共选项：显式传清洗后的 proxy，避免读取带引号的 env */
export function axiosProxyOption(): { proxy: AxiosProxyConfig | false } {
  const proxy = resolveAxiosProxyConfig()
  // 显式 false 禁止 axios 再读脏的 process.env.*_PROXY
  return { proxy: proxy || false }
}

/** 直连通道的 axios 选项：显式 false，禁止 axios 隐式读 env 代理 */
export function axiosDirectOption(): { proxy: false } {
  return { proxy: false }
}

async function readAxiosBody(stream: NodeJS.ReadableStream): Promise<string> {
  let result = ''
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    result += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    if (result.length >= 300) break
  }
  return result.slice(0, 300)
}

/** 统一模型列表解析：兼容字符串数组与 {id}/{name} 对象数组 */
function normalizeModelList(raw: unknown[]): string[] {
  const models = raw.flatMap((item): string[] => {
    if (typeof item === 'string') return item.trim() ? [item.trim()] : []
    if (!item || typeof item !== 'object') return []
    const value = item as { id?: unknown; name?: unknown }
    const id = typeof value.id === 'string' ? value.id : value.name
    return typeof id === 'string' && id.trim() ? [id.trim()] : []
  })
  return [...new Set(models)].sort((left, right) => left.localeCompare(right))
}

async function listModelsOnce(
  transport: ModelTransport,
  config: AiLlmSettings
): Promise<string[]> {
  const modelsUrl = modelsEndpoint(config.baseUrl)
  if (transport === 'proxy') {
    try {
      const response = await axios.get(modelsUrl, {
        headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : undefined,
        timeout: Math.max(1, config.timeoutMs),
        ...axiosProxyOption()
      })
      const payload = response.data as { data?: unknown; models?: unknown }
      const raw = payload?.data ?? payload?.models
      if (!Array.isArray(raw)) throw new AiServiceError('invalid_response', '模型服务未返回模型列表')
      return normalizeModelList(raw)
    } catch (error) {
      if (error instanceof AiServiceError) throw error
      throw await axiosError(error, new AbortController().signal, false, modelsUrl)
    }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1, config.timeoutMs))
  try {
    let response: Response
    try {
      response = await fetch(modelsUrl, {
        method: 'GET',
        headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : undefined,
        signal: controller.signal
      })
    } catch (error) {
      if (error instanceof AiServiceError) throw error
      if (controller.signal.aborted) throw new AiServiceError('timeout', '获取模型列表超时')
      throw new AiServiceError(
        'network_error',
        `无法连接模型服务：${error instanceof Error ? error.message : String(error)}（请求：${modelsUrl}）`
      )
    }

    if (!response.ok) {
      throw httpError(response.status, (await response.text()).slice(0, 300))
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new AiServiceError('invalid_response', '模型列表不是有效的 JSON')
    }
    const raw = (payload as { data?: unknown; models?: unknown })?.data ??
      (payload as { models?: unknown })?.models
    if (!Array.isArray(raw)) {
      throw new AiServiceError('invalid_response', '模型服务未返回模型列表')
    }
    return normalizeModelList(raw)
  } finally {
    clearTimeout(timeout)
  }
}

export async function listModels(config: AiLlmSettings): Promise<string[]> {
  return runWithTransportFallback(
    resolveTransportOrder(config.baseUrl),
    config.baseUrl,
    new AbortController().signal,
    (kind) => listModelsOnce(kind, config)
  )
}

/** OpenAI 兼容 function tool call（完整聚合后） */
export interface StreamToolCall {
  id: string
  name: string
  arguments: string
}

/** 流式片段：正文 / 思考链 / 工具调用 */
export interface StreamPart {
  /** 最终回答增量 */
  text?: string
  /** 模型原生 reasoning / thinking 增量 */
  reasoning?: string
  /** 流结束时若模型请求工具，一次吐出完整 tool_calls */
  toolCalls?: StreamToolCall[]
  finishReason?: string
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

/**
 * 解析 SSE data 行。
 * 兼容：
 * - OpenAI content
 * - DeepSeek R1 / reasoner：delta.reasoning_content
 * - 部分兼容服务：delta.reasoning / delta.thinking
 */
export function streamPartFromData(data: string): StreamPart | null {
  if (!data || data === '[DONE]') return null
  // SSE 注释行 / keep-alive，忽略
  if (data.startsWith(':')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    // 部分供应商会夹杂非 JSON 心跳，跳过而不是整段失败
    return null
  }

  const error = (parsed as { error?: unknown }).error
  if (error) {
    const message =
      typeof error === 'object' && error && 'message' in error
        ? String((error as { message?: unknown }).message || '模型服务返回错误')
        : String(error)
    throw new AiServiceError('model_error', `模型服务返回错误：${message}`)
  }

  const choice = (parsed as {
    choices?: Array<{
      delta?: {
        content?: unknown
        reasoning_content?: unknown
        reasoning?: unknown
        thinking?: unknown
      }
      message?: {
        content?: unknown
        reasoning_content?: unknown
        reasoning?: unknown
      }
      text?: unknown
    }>
  }).choices?.[0]

  const delta = choice?.delta
  const message = choice?.message

  const text =
    pickString(delta?.content, message?.content) ??
    (typeof choice?.text === 'string' && choice.text.length > 0 ? choice.text : undefined)

  const reasoning = pickString(
    delta?.reasoning_content,
    delta?.reasoning,
    delta?.thinking,
    message?.reasoning_content,
    message?.reasoning
  )

  if (!text && !reasoning) return null
  return {
    ...(text ? { text } : {}),
    ...(reasoning ? { reasoning } : {})
  }
}

export interface StreamChatOptions {
  tools?: unknown[]
  /** 限制输出长度；大纲等结构化任务建议显式设置，避免默认过短被截断 */
  maxTokens?: number
  /** tool_choice：auto | none | required | 指定函数 */
  toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } }
  /** 关闭思考：下发厂商对应的禁用参数（不支持的组合不下发，见 thinkingDisabledParams） */
  disableThinking?: boolean
}

interface AccumToolCall {
  id: string
  name: string
  arguments: string
}

/** 从 SSE JSON 片段提取 finish_reason 与 tool_calls delta */
export function extractStreamMeta(data: string): {
  finishReason?: string
  toolCallDeltas?: Array<{
    index: number
    id?: string
    name?: string
    arguments?: string
  }>
} {
  if (!data || data === '[DONE]' || data.startsWith(':')) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return {}
  }
  const choice = (parsed as {
    choices?: Array<{
      finish_reason?: unknown
      delta?: {
        tool_calls?: Array<{
          index?: number
          id?: string
          type?: string
          function?: { name?: string; arguments?: string }
        }>
      }
      message?: {
        tool_calls?: Array<{
          id?: string
          function?: { name?: string; arguments?: string }
        }>
      }
    }>
  }).choices?.[0]
  if (!choice) return {}

  const finishReason =
    typeof choice.finish_reason === 'string' && choice.finish_reason
      ? choice.finish_reason
      : undefined

  const toolCallDeltas: Array<{
    index: number
    id?: string
    name?: string
    arguments?: string
  }> = []

  const deltas = choice.delta?.tool_calls
  if (Array.isArray(deltas)) {
    for (const tc of deltas) {
      toolCallDeltas.push({
        index: typeof tc.index === 'number' ? tc.index : toolCallDeltas.length,
        id: typeof tc.id === 'string' ? tc.id : undefined,
        name: typeof tc.function?.name === 'string' ? tc.function.name : undefined,
        arguments:
          typeof tc.function?.arguments === 'string' ? tc.function.arguments : undefined
      })
    }
  } else if (Array.isArray(choice.message?.tool_calls)) {
    choice.message.tool_calls.forEach((tc, index) => {
      toolCallDeltas.push({
        index,
        id: typeof tc.id === 'string' ? tc.id : `call_${index}`,
        name: typeof tc.function?.name === 'string' ? tc.function.name : undefined,
        arguments:
          typeof tc.function?.arguments === 'string' ? tc.function.arguments : undefined
      })
    })
  }

  return {
    finishReason,
    toolCallDeltas: toolCallDeltas.length ? toolCallDeltas : undefined
  }
}

function mergeToolCallDelta(
  acc: Map<number, AccumToolCall>,
  deltas: Array<{ index: number; id?: string; name?: string; arguments?: string }>
): void {
  for (const d of deltas) {
    const prev = acc.get(d.index) || { id: '', name: '', arguments: '' }
    if (d.id) prev.id = d.id
    if (d.name) prev.name += d.name
    if (d.arguments) prev.arguments += d.arguments
    acc.set(d.index, prev)
  }
}

function finalizeToolCalls(acc: Map<number, AccumToolCall>): StreamToolCall[] {
  return [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v], i) => ({
      id: v.id || `call_${i}`,
      name: v.name,
      arguments: v.arguments || '{}'
    }))
    .filter((t) => t.name)
}

async function* requestModel(
  transport: ModelTransport,
  config: AiLlmSettings,
  messages: AiPromptMessage[],
  signal: AbortSignal,
  model: string,
  options?: StreamChatOptions
): AsyncGenerator<StreamPart> {
  if (transport === 'proxy') {
    yield* requestModelViaAxios(config, messages, signal, model, options)
    return
  }
  const tools = options?.tools
  const maxTokens = options?.maxTokens
  const toolChoice = options?.toolChoice
  // 两个开关取并集：会话级（聊天页「思考 关」按钮）或引擎级（设置 → 模型 → 引擎卡开关）
  // 任一开启都关思考。不用 ?? 让会话的 false 覆盖引擎设置——否则设置里的开关对聊天不生效。
  const thinkingOff =
    options?.disableThinking === true || config.disableThinking === true
      ? thinkingDisabledParams(config.baseUrl, model)
      : null

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', onAbort, { once: true })
  // 首 token 允许更久（大 prompt / 慢模型）；收到内容后改为空闲超时
  const idleMs = Math.max(1, config.timeoutMs)
  const firstTokenMs = Math.max(idleMs * 2, idleMs)
  let timeout = setTimeout(() => controller.abort(), firstTokenMs)
  const resetIdle = () => {
    clearTimeout(timeout)
    timeout = setTimeout(() => controller.abort(), idleMs)
  }

  const requestUrl = endpoint(config.baseUrl)
  const toolAcc = new Map<number, AccumToolCall>()
  let finishReason: string | undefined
  try {
    let response: Response
    try {
      response = await fetch(requestUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {})
        },
        body: JSON.stringify({
          model,
          messages: serializeMessages(messages),
          temperature: config.temperature,
          stream: true,
          ...(typeof maxTokens === 'number' && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
          ...(tools && tools.length > 0 ? { tools } : {}),
          ...(tools && tools.length > 0 && toolChoice ? { tool_choice: toolChoice } : {}),
          ...(thinkingOff ?? {})
        }),
        signal: controller.signal
      })
    } catch (error) {
      if (error instanceof AiServiceError) throw error
      if (signal.aborted) throw new AiServiceError('cancelled', '请求已取消')
      if (controller.signal.aborted) throw new AiServiceError('timeout', '模型请求超时')
      throw new AiServiceError(
        'network_error',
        `无法连接模型服务：${error instanceof Error ? error.message : String(error)}（请求：${requestUrl}）`
      )
    }

    if (!response.ok) {
      const details = (await response.text()).slice(0, 300)
      throw httpError(response.status, details)
    }
    if (!response.body) throw new AiServiceError('invalid_response', '模型响应没有可读取的数据流')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let done = false
    let streamEnded = false
    let receivedContent = false
    let receivedReasoning = false

    const handleDataLine = function* (data: string): Generator<StreamPart> {
      const meta = extractStreamMeta(data)
      if (meta.finishReason) finishReason = meta.finishReason
      if (meta.toolCallDeltas) {
        mergeToolCallDelta(toolAcc, meta.toolCallDeltas)
        resetIdle()
      }
      const part = streamPartFromData(data)
      if (part) {
        resetIdle()
        if (part.text?.trim()) receivedContent = true
        if (part.reasoning?.trim()) receivedReasoning = true
        yield part
      }
    }

    while (!done && !streamEnded) {
      const result = await reader.read()
      done = result.done
      buffer += decoder.decode(result.value || new Uint8Array(), { stream: !done })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          streamEnded = true
          break
        }
        yield* handleDataLine(data)
      }
    }

    if (!streamEnded && buffer.startsWith('data:')) {
      yield* handleDataLine(buffer.slice(5).trim())
    }

    const toolCalls = finalizeToolCalls(toolAcc)
    if (toolCalls.length > 0) {
      yield {
        toolCalls,
        finishReason: finishReason || 'tool_calls'
      }
      return
    }

    // 纯思考模型若只有 reasoning 无 content，也算有效；有 tool_calls 已在上面返回
    if (!receivedContent && !receivedReasoning) {
      throw new AiServiceError('invalid_response', '模型响应未包含有效正文')
    }
  } catch (error) {
    if (error instanceof AiServiceError) throw error
    if (signal.aborted) throw new AiServiceError('cancelled', '请求已取消')
    if (controller.signal.aborted) throw new AiServiceError('timeout', '模型请求超时')
    throw new AiServiceError(
      'network_error',
      `读取模型响应失败：${error instanceof Error ? error.message : String(error)}`
    )
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}

/** 序列化消息：支持 tool / tool_calls 字段 */
function serializeMessages(messages: AiPromptMessage[]): unknown[] {
  return messages.map((m) => {
    const base: Record<string, unknown> = {
      role: m.role,
      content: m.content ?? ''
    }
    if (m.tool_call_id) base.tool_call_id = m.tool_call_id
    if (m.name) base.name = m.name
    if (m.tool_calls && m.tool_calls.length > 0) {
      base.tool_calls = m.tool_calls
      // 部分供应商要求 content 为 null 当存在 tool_calls
      if (!m.content) base.content = null
    }
    return base
  })
}

async function* requestModelViaAxios(
  config: AiLlmSettings,
  messages: AiPromptMessage[],
  signal: AbortSignal,
  model: string,
  options?: StreamChatOptions
): AsyncGenerator<StreamPart> {
  const tools = options?.tools
  const maxTokens = options?.maxTokens
  const toolChoice = options?.toolChoice
  // 两个开关取并集：会话级（聊天页「思考 关」按钮）或引擎级（设置 → 模型 → 引擎卡开关）
  // 任一开启都关思考。不用 ?? 让会话的 false 覆盖引擎设置——否则设置里的开关对聊天不生效。
  const thinkingOff =
    options?.disableThinking === true || config.disableThinking === true
      ? thinkingDisabledParams(config.baseUrl, model)
      : null
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', onAbort, { once: true })
  const idleMs = Math.max(1, config.timeoutMs)
  const firstTokenMs = Math.max(idleMs * 2, idleMs)
  let timedOut = false
  let timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, firstTokenMs)
  const resetTimeout = () => {
    clearTimeout(timeout)
    timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, idleMs)
  }

  const requestUrl = endpoint(config.baseUrl)
  const toolAcc = new Map<number, AccumToolCall>()
  let finishReason: string | undefined
  try {
    const response = await axios.post(
      requestUrl,
      {
        model,
        messages: serializeMessages(messages),
        temperature: config.temperature,
        stream: true,
        ...(typeof maxTokens === 'number' && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
        ...(tools && tools.length > 0 ? { tools } : {}),
        ...(tools && tools.length > 0 && toolChoice ? { tool_choice: toolChoice } : {}),
        ...(thinkingOff ?? {})
      },
      {
        headers: {
          'content-type': 'application/json',
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {})
        },
        responseType: 'stream',
        // 流式总时长由空闲定时器控制，避免 axios 总超时在慢速持续输出时误杀
        timeout: 0,
        signal: controller.signal,
        // 显式清洗后的代理，避免 env 里带引号导致 Invalid URL
        ...axiosProxyOption()
      }
    )

    if (response.status < 200 || response.status >= 300) {
      const details = await readAxiosBody(response.data)
      throw httpError(response.status, details)
    }

    let buffer = ''
    let streamEnded = false
    let receivedContent = false
    let receivedReasoning = false
    for await (const chunk of response.data as AsyncIterable<Buffer | string>) {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          streamEnded = true
          break
        }
        const meta = extractStreamMeta(data)
        if (meta.finishReason) finishReason = meta.finishReason
        if (meta.toolCallDeltas) {
          mergeToolCallDelta(toolAcc, meta.toolCallDeltas)
          resetTimeout()
        }
        const part = streamPartFromData(data)
        if (part) {
          // 仅在真正收到正文/思考时重置空闲超时（首 token 前仍用 firstTokenMs）
          resetTimeout()
          if (part.text?.trim()) receivedContent = true
          if (part.reasoning?.trim()) receivedReasoning = true
          yield part
        }
      }
      if (streamEnded) break
    }

    if (!streamEnded && buffer.startsWith('data:')) {
      const data = buffer.slice(5).trim()
      const meta = extractStreamMeta(data)
      if (meta.finishReason) finishReason = meta.finishReason
      if (meta.toolCallDeltas) mergeToolCallDelta(toolAcc, meta.toolCallDeltas)
      const part = streamPartFromData(data)
      if (part) {
        if (part.text?.trim()) receivedContent = true
        if (part.reasoning?.trim()) receivedReasoning = true
        yield part
      }
    }

    const toolCalls = finalizeToolCalls(toolAcc)
    if (toolCalls.length > 0) {
      yield {
        toolCalls,
        finishReason: finishReason || 'tool_calls'
      }
      return
    }

    if (!receivedContent && !receivedReasoning) {
      throw new AiServiceError('invalid_response', '模型响应未包含有效正文')
    }
  } catch (error) {
    if (error instanceof AiServiceError) throw error
    throw await axiosError(error, signal, timedOut, requestUrl)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}

export async function* streamChat(
  config: AiLlmSettings,
  messages: AiPromptMessage[],
  signal: AbortSignal,
  toolsOrOptions?: unknown[] | StreamChatOptions
): AsyncGenerator<StreamPart> {
  // 兼容旧调用：第 4 参可以是 tools 数组，也可以是 options
  const options: StreamChatOptions | undefined = Array.isArray(toolsOrOptions)
    ? { tools: toolsOrOptions }
    : toolsOrOptions
  const order = resolveTransportOrder(config.baseUrl)
  const attempt = (model: string): AsyncGenerator<StreamPart> =>
    withTransportFallback(order, config.baseUrl, signal, (kind) =>
      requestModel(kind, config, messages, signal, requestModelId(config, model), options)
    )
  try {
    yield* attempt(config.model)
  } catch (error) {
    if (
      config.fallbackModel &&
      config.fallbackModel !== config.model &&
      error instanceof AiServiceError &&
      error.code === 'model_error' &&
      !signal.aborted
    ) {
      yield* attempt(config.fallbackModel)
      return
    }
    throw error
  }
}

/** 仅拼接正文（大纲等不需要思考链） */
export async function collectStreamText(
  config: AiLlmSettings,
  messages: AiPromptMessage[],
  signal: AbortSignal,
  toolsOrOptions?: unknown[] | StreamChatOptions
): Promise<string> {
  let result = ''
  for await (const part of streamChat(config, messages, signal, toolsOrOptions)) {
    if (part.text) result += part.text
  }
  return result
}
