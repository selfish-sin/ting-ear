import axios from 'axios'
import type { AiEmbeddingSettings } from '../../../src/global'
import {
  AiServiceError,
  axiosDirectOption,
  axiosProxyOption,
  errorCodeForStatus,
  resolveTransportOrder,
  runWithTransportFallback,
  sanitizeBaseUrlInput,
  type ModelTransport
} from './llm-caller'
import { embedWithLocalModel } from './local-embedding'

export interface EmbeddingResult {
  vectors: number[][]
  dimension: number
}

/** 单批嵌入请求超时（长文本批较慢） */
const EMBEDDING_TIMEOUT_MS = 120_000

function describeEmbeddingError(error: unknown): string {
  if (error instanceof AiServiceError) return error.message
  if (axios.isAxiosError(error) && error.response) {
    const status = error.response.status
    let detail = ''
    const d = error.response.data
    if (typeof d === 'string') detail = d.slice(0, 200)
    else if (d && typeof d === 'object') {
      try { detail = JSON.stringify(d).slice(0, 200) } catch { detail = '' }
    }
    return `嵌入服务返回 HTTP ${status}${detail ? `：${detail}` : ''}`
  }
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 统一嵌入请求的失败形态。传输编排靠错误码判断「能否换通道 / 通道是否已应答」，
 * 所以这里必须把 axios 原生错误归一成 AiServiceError：
 * 网络层 → network_error，HTTP → 按状态码分类（保留原来的中文文案）。
 */
function toEmbeddingError(error: unknown): AiServiceError {
  if (error instanceof AiServiceError) return error
  if (axios.isAxiosError(error) && error.response) {
    const status = error.response.status
    return new AiServiceError(errorCodeForStatus(status), describeEmbeddingError(error), status)
  }
  return new AiServiceError('network_error', describeEmbeddingError(error))
}

/**
 * 嵌入服务的可重试错误：5xx / 429 / 网络层（连接超时、断连等）。
 * 4xx（除 429）通常是参数/鉴权问题，重试无意义，直接上抛。
 *
 * 网络层失败在传输编排内已经换过另一条通道，这里仍计入整体重试，是为了覆盖
 * 「代理正常但链路瞬时抖动、换通道也一起失败」的情况（与旧行为一致的重试力度）。
 */
function isRetryableEmbeddingError(error: unknown): boolean {
  if (!(error instanceof AiServiceError)) return false
  if (error.code === 'network_error' || error.code === 'rate_limited') return true
  if (error.code === 'model_error') return (error.status ?? 0) >= 500
  return false
}

/** 可被 abort 打断的等待 */
function sleepWithAbort(delay: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      clearTimeout(t)
      reject(new Error('cancelled'))
    }
    const finish = (): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(finish, delay)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 单次嵌入请求，按传输通道分派。
 * - proxy：显式传清洗后的代理配置
 * - direct：显式 `proxy:false`，禁止 axios 隐式读取 env 代理
 *
 * 旧实现依赖 axios 默认读 `HTTPS_PROXY`，用户开着失效代理时嵌入整批失败且无回退。
 */
async function postEmbeddingBatchOnce(
  transport: ModelTransport,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  signal: AbortSignal | undefined
): Promise<unknown> {
  try {
    const resp = await axios.post(url, body, {
      headers,
      timeout: EMBEDDING_TIMEOUT_MS,
      signal,
      ...(transport === 'proxy' ? axiosProxyOption() : axiosDirectOption())
    })
    return resp.data
  } catch (error) {
    throw toEmbeddingError(error)
  }
}

/**
 * 带指数退避的单批嵌入请求：瞬时 502/网关抖动不再让整本向量化失败。
 *
 * 每次尝试都走一遍传输自动路由（`runWithTransportFallback`）：代理通道失效时自动
 * 落回直连、反之亦然，并把走通的通道记入记忆，后续批次直接走对的那条。
 */
async function postEmbeddingBatchWithRetry(
  baseUrl: string,
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  maxAttempts = 4,
  baseDelayMs = 800
): Promise<unknown> {
  const order = resolveTransportOrder(baseUrl)
  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error('cancelled')
    try {
      return await runWithTransportFallback(
        order,
        baseUrl,
        signal ?? new AbortController().signal,
        (kind) => postEmbeddingBatchOnce(kind, url, body, headers, signal)
      )
    } catch (error) {
      lastError = error
      if (signal?.aborted) throw new Error('cancelled', { cause: error })
      if (!isRetryableEmbeddingError(error) || attempt === maxAttempts) {
        throw new Error(describeEmbeddingError(error), { cause: error })
      }
      // 指数退避 + 抖动：800ms → 1.6s → 3.2s …
      await sleepWithAbort(
        baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200),
        signal
      )
    }
  }
  // 理论上不可达
  throw new Error(describeEmbeddingError(lastError))
}

/**
 * 调用 OpenAI 兼容 /embeddings 接口，返回向量数组。
 * 支持 batchSize 分批（避免单次请求过大）。
 * local=true 时改为进程内加载 GGUF（node-llama-cpp），不发起任何请求。
 */
export async function callEmbedding(
  texts: string[],
  settings: AiEmbeddingSettings,
  signal?: AbortSignal
): Promise<EmbeddingResult> {
  if (settings.local) {
    const modelPath = settings.modelPath?.trim()
    if (!modelPath) throw new Error('未配置本地嵌入模型文件路径')
    return embedWithLocalModel(texts, modelPath, signal)
  }
  const baseUrl = sanitizeBaseUrlInput(settings.baseUrl)
  if (!baseUrl) throw new Error('未配置嵌入模型 API 地址')
  if (!settings.model) throw new Error('未配置嵌入模型名称')

  const url = `${baseUrl.replace(/\/+$/, '')}/embeddings`
  const batchSize = settings.batchSize > 0 ? settings.batchSize : 32
  const allVectors: number[][] = []
  let dimension = 0

  for (let i = 0; i < texts.length; i += batchSize) {
    if (signal?.aborted) throw new Error('cancelled')
    const batch = texts.slice(i, i + batchSize)

    const body: Record<string, unknown> = {
      model: settings.model,
      input: batch
    }
    if (settings.dimension > 0) body.dimensions = settings.dimension

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {})
    }

    const data = await postEmbeddingBatchWithRetry(baseUrl, url, body, headers, signal)
    if (!data || typeof data !== 'object' || !Array.isArray((data as { data?: unknown }).data)) {
      throw new Error(`嵌入 API 返回格式异常: ${JSON.stringify(data).slice(0, 200)}`)
    }

    // 按 index 排序确保顺序
    const sorted = (data as { data: Array<{ index: number; embedding: number[] }> }).data.sort(
      (a, b) => a.index - b.index
    )
    for (const item of sorted) {
      allVectors.push(item.embedding)
      if (!dimension) dimension = item.embedding.length
    }
  }

  return { vectors: allVectors, dimension }
}
