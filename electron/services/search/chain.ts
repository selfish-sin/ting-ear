/** 联网搜索编排（回退链） */
/**
 * 联网搜索编排（回退链）—— **不认识任何具体源**。
 *
 * 源差异全部收敛在 `providers/<id>.ts`（请求构造 / 解析 / 错误分类 / 源内轮换），
 * 「有哪些源、什么顺序」在 `src/searchProviders.ts`。新增源三处都不用改本文件。
 *
 * 编排职责（仅此六件事）：
 * 1. 按 `preferred` 排候选序列（auto = 注册表顺序 + 过滤不可用）
 * 2. 逐个**串行**尝试（不并发打满付费额度），首个有结果即返回
 * 3. 每次尝试独立超时（源级 `timeoutMs`），失败/0 条/低质量 → 落下一源
 * 4. 调 `health.ts` 记录状态（熔断/半开由状态机决定，本文件不判断）
 * 5. 产出逐源诊断（`SearchDiagnostic`），供日志与设置页徽标
 * 6. 全挂时抛**逐源可读错误**（禁止静默返回空数组）
 */
import axios from 'axios'
import {
  SEARCH_PROVIDER_MAP,
  buildCustomMeta,
  getSearchProvider,
  isCustomChannelId,
  providerAvailability,
  resolveProviderOrder,
  type ChannelId,
  type CustomSearchChannel,
  type ProviderStatus,
  type SearchProviderConfigs,
  type SearchProviderId,
  type SearchProviderMeta
} from '../../../src/searchProviders'
import { SearchChannelError, isAbortError, maskKey, readHttpFailure } from './errors'
import {
  getHealthSnapshot,
  recordFailure,
  recordLowQuality,
  recordParseFailed,
  recordSuccess,
  type ProviderHealth
} from './health'
import { customAdapter, parseCustomResult } from './providers/custom'
import { ddgAdapter } from './providers/ddg'
import { doubaoAdapter } from './providers/doubao'
import { firecrawlAdapter } from './providers/firecrawl'
import { ollamaAdapter } from './providers/ollama'
import { tavilyAdapter } from './providers/tavily'
import type {
  AdapterCallContext,
  AdapterRunResult,
  HttpRequestSpec,
  SearchProviderAdapter
} from './types'
import type { WebSearchResult } from '../ai/web-search-service'

/**
 * 适配器注册表（**新增源在这里加一行**）。
 * 未接入的源在编排时记 `misconfigured` 诊断并跳过，不影响其他源。
 */
export const PROVIDER_ADAPTERS: Partial<Record<SearchProviderId, SearchProviderAdapter>> = {
  tavily: tavilyAdapter,
  doubao: doubaoAdapter,
  firecrawl: firecrawlAdapter,
  ollama: ollamaAdapter,
  ddg: ddgAdapter
}

/**
 * 取适配器：内置源查表，**自定义渠道统一走 `customAdapter`**。
 * 编排层因此不需要认识任何具体自定义渠道——它们的差异全在用户填的配置里。
 */
export function resolveAdapter(id: ChannelId): SearchProviderAdapter | undefined {
  if (isCustomChannelId(id)) return customAdapter
  return PROVIDER_ADAPTERS[id as SearchProviderId]
}

/** 某源是否已接入适配器（设置页「测试」按钮据此禁用） */
export function isAdapterReady(id: ChannelId): boolean {
  return Boolean(resolveAdapter(id))
}

/** 一次尝试的诊断记录（写 logs.json / 设置页徽标） */
export interface SearchDiagnostic {
  provider: ChannelId
  status: ProviderStatus
  httpStatus?: number
  code?: string
  durationMs: number
  resultCount: number
  hint?: string
  creditsUsed?: number
  /** 实际服务的子渠道（智谱引擎名） */
  detail?: string
  /** 被跳过时的原因 */
  skipped?: 'retired' | 'disabled' | 'no-key' | 'tripped'
}

export interface SearchChainOptions {
  query: string
  maxResults: number
  /** auto = 按注册表顺序；其余为强制指定某个源 */
  preferred: 'auto' | 'none' | SearchProviderId
  configs: SearchProviderConfigs
  /** 源特有开关（Firecrawl 抓正文 / 豆包模型与档位），由调用方从 settings 组装 */
  providerOptions?: Partial<Record<ChannelId, Record<string, unknown>>>
  /** 用户自定义渠道定义（与内置源共用同一套顺序与健康机制） */
  customChannels?: CustomSearchChannel[]
  signal?: AbortSignal
  /** 健康快照（默认读模块内状态机；测试可注入） */
  health?: Partial<Record<ChannelId, ProviderHealth>>
  onDiagnostic?: (d: SearchDiagnostic) => void
  /** 每次 HTTP 的发送实现（默认 axios；测试可注入假响应） */
  send?: (spec: HttpRequestSpec) => Promise<unknown>
}

export interface SearchChainResult {
  results: WebSearchResult[]
  /** 实际提供结果的源（内置源 id 或自定义渠道 id） */
  provider?: ChannelId
  /** 子渠道（智谱引擎名） */
  detail?: string
  diagnostics: SearchDiagnostic[]
}

/** 默认发送实现：axios + 源级超时（错误形态检查在 `unwrapBody`，对注入 send 同样生效） */
async function defaultSend(spec: HttpRequestSpec, signal?: AbortSignal): Promise<unknown> {
  const response = await axios({
    url: spec.url,
    method: spec.method,
    headers: spec.headers,
    data: spec.body,
    timeout: spec.timeoutMs,
    signal,
    // 放行 2xx：错误形态由 unwrapBody / 适配器 classifyError 统一处理
    validateStatus: (status) => status >= 200 && status < 300
  })
  return response?.data
}

/**
 * 造一个「已包错误形态检查」的发送函数。
 * 探测（不走回退链）与回退链用同一份发送语义，避免两处行为不一致。
 */
export function createDefaultSend(signal?: AbortSignal): (spec: HttpRequestSpec) => Promise<unknown> {
  return async (spec: HttpRequestSpec) => unwrapBody(await defaultSend(spec, signal))
}

/**
 * 「HTTP 200 但 body 带 error」→ 转成可分类的失败。
 *
 * 智谱等厂商的成功/错误都走 200，错误塞在 body 里（`{error:{code,message}}`）。
 * 这个检查放在**包装器**里而不是 `defaultSend` 里：适配器的 `runWithRotation`
 * 与普通路径都通过包装器发请求，注入的假 send 也一样能覆盖到。
 */
function unwrapBody(raw: unknown): unknown {
  // 必须是真值才算错误：某天成功体里出现 `error: null` 时不能误伤
  // （豆包/Ark 成功响应实测顶层**没有** error 键，这里保持宽容）
  const body = raw as Record<string, unknown> | undefined
  if (raw && typeof raw === 'object' && body!.error) {
    const err = new Error('provider returned error body with HTTP 200')
    ;(err as unknown as Record<string, unknown>).response = {
      status: 200,
      data: raw,
      headers: {}
    }
    throw err
  }
  return raw
}

function buildConfig(
  meta: SearchProviderMeta,
  configs: SearchProviderConfigs,
  options?: SearchChainOptions['providerOptions'],
  customChannels?: CustomSearchChannel[]
): AdapterCallContext['config'] {
  const conf = configs[meta.id] || {}
  const channel = isCustomChannelId(meta.id)
    ? customChannels?.find((c) => c.id === meta.id)
    : undefined
  return {
    apiKey: (conf.apiKey || channel?.apiKey || '').trim(),
    baseUrl: (conf.baseUrl || '').trim() || meta.defaultBaseUrl,
    // 自定义渠道把「渠道定义」本身作为 options 传给适配器（它认不出别的形态）
    options: channel ? { channel } : options?.[meta.id]
  }
}

/** 错误摘要（Key 打码，绝不出现明文） */
function describeProblem(error: SearchChannelError, apiKey?: string): string {
  const code = error.code ? `(${error.code})` : ''
  const masked = apiKey ? ` [key=${maskKey(apiKey)}]` : ''
  return `${error.message}${code}${masked}`
}

/** 显式指定时的自定义渠道元数据（内置源走注册表查表） */
function customMetaOf(
  id: ChannelId,
  channels?: CustomSearchChannel[]
): SearchProviderMeta | undefined {
  if (!isCustomChannelId(id)) return undefined
  const channel = channels?.find((c) => c.id === id)
  return channel ? buildCustomMeta(channel) : undefined
}

/**
 * 候选源序列。
 * auto：注册表顺序的**全部未停用源**（含当前不可用的）——不可用的会在循环里
 * 记一条 `skipped` 诊断，这样「为什么 Tavily 没被用」在日志与徽标里可见
 * （若直接用 orderedProviders 过滤掉，这些信息就丢了）。
 * 显式指定：只返回该源。
 */
function resolveCandidates(
  options: SearchChainOptions
): Array<{ meta: SearchProviderMeta; availability: ReturnType<typeof providerAvailability> }> {
  const health: Partial<Record<ChannelId, ProviderHealth>> = options.health ?? getHealthSnapshot()
  if (options.preferred === 'auto') {
    // 顺序单点走注册表（含用户自定义 priority 与自定义渠道）；**不过滤不可用源**——
    // 它们要在循环里记一条 skip 诊断，用户才能在健康看板看到「为什么没用它」
    return resolveProviderOrder(options.configs, options.customChannels).map((meta) => ({
      meta,
      availability: providerAvailability(meta, {
        config: options.configs[meta.id],
        health: health[meta.id]
      })
    }))
  }
  const meta = customMetaOf(options.preferred, options.customChannels) ?? getSearchProvider(options.preferred)
  if (!meta) return []
  return [
    {
      meta,
      availability: providerAvailability(meta, { config: options.configs[meta.id], health: health[meta.id] })
    }
  ]
}

function statusOfKind(error: SearchChannelError): ProviderStatus {
  if (error.kind === 'rate') return 'rate-limited'
  if (error.kind === 'network') return 'failed'
  if (error.kind === 'quota') return 'quota-exhausted'
  if (error.kind === 'auth') return 'auth-failed'
  if (error.kind === 'param') return 'misconfigured'
  return 'failed'
}

/** 单源执行结果（成功 / 低质量 / 空 / 解析失败 / 失败） */
export interface AttemptOutcome {
  kind: 'success' | 'low-quality' | 'empty' | 'parse-failed' | 'failed'
  results: WebSearchResult[]
  diagnostic: SearchDiagnostic
  /** 面向用户的失败原因（拼进「全部失败」错误里） */
  problem: string
}

/**
 * 执行**单个**源一次：构造请求 → 发送 → 解析 → 记录健康 → 产出诊断。
 *
 * 回退链与「测试连接」共用这一份执行逻辑（探测只是「不走兜底的链」）：
 * 之前探测与链各写一套，改错误分类时必漏一处。
 */
export async function attemptProvider(
  meta: SearchProviderMeta,
  options: {
    query: string
    maxResults: number
    configs: SearchProviderConfigs
    providerOptions?: SearchChainOptions['providerOptions']
    customChannels?: CustomSearchChannel[]
    signal?: AbortSignal
  },
  send: (spec: HttpRequestSpec) => Promise<unknown>,
  health?: ProviderHealth
): Promise<AttemptOutcome> {
  const adapter = resolveAdapter(meta.id)
  if (!adapter) {
    return {
      kind: 'failed',
      results: [],
      problem: '适配器未接入',
      diagnostic: {
        provider: meta.id,
        status: 'misconfigured',
        durationMs: 0,
        resultCount: 0,
        hint: '该源适配器尚未接入'
      }
    }
  }

  const ctx: AdapterCallContext = {
    query: options.query,
    maxResults: options.maxResults,
    config: buildConfig(meta, options.configs, options.providerOptions, options.customChannels),
    signal: options.signal,
    timeoutMs: meta.timeoutMs,
    health
  }

  const started = Date.now()
  try {
    const run = adapter.runWithRotation
      ? await adapter.runWithRotation(ctx, send)
      : await (async () => {
          const raw = await send(adapter.buildRequest(ctx))
          // 自定义渠道：解析需要渠道定义里的字段路径，走专用入口（其余源照旧）
          const channel = ctx.config.options?.channel as CustomSearchChannel | undefined
          const parsed = channel
            ? parseCustomResult(raw, channel, options.maxResults)
            : adapter.parse(raw, options.maxResults)
          const result: AdapterRunResult = {
            ...parsed,
            creditsUsed: adapter.parseCreditsUsed?.(raw),
            errors: []
          }
          return result
        })()

    const durationMs = Date.now() - started
    const count = run.results.length

    // 成功：首个「有结果且不是全低信息量」的源即返回
    if (count > 0 && !run.allLowInformation) {
      recordSuccess(meta.id, { creditsUsed: run.creditsUsed, durationMs })
      return {
        kind: 'success',
        results: run.results.map((r) => ({ ...r, providerDetail: run.detail ?? r.providerDetail })),
        problem: '',
        diagnostic: {
          provider: meta.id,
          status: 'ready',
          durationMs,
          resultCount: count,
          creditsUsed: run.creditsUsed,
          detail: run.detail
        }
      }
    }

    // 低质量：有标题没摘要 → 白占上下文预算，换下一源
    if (count > 0 && run.allLowInformation) {
      recordLowQuality(meta.id, { message: '结果均缺少摘要', durationMs })
      return {
        kind: 'low-quality',
        results: [],
        problem: '结果均缺少摘要',
        diagnostic: {
          provider: meta.id,
          status: 'low-quality',
          durationMs,
          resultCount: count,
          creditsUsed: run.creditsUsed,
          hint: '结果均缺少摘要，已换用下一源'
        }
      }
    }

    // 0 条：区分「确实没结果」（不熔断）与「结构对不上」（parse-failed）
    if (run.listFound === false) {
      recordParseFailed(meta.id, { durationMs })
      return {
        kind: 'parse-failed',
        results: [],
        problem: '响应结构无法识别',
        diagnostic: {
          provider: meta.id,
          status: 'parse-failed',
          durationMs,
          resultCount: 0,
          hint: '响应结构无法识别，可能是服务商改版'
        }
      }
    }
    return {
      kind: 'empty',
      results: [],
      problem: '无结果',
      diagnostic: {
        provider: meta.id,
        status: 'ready',
        durationMs,
        resultCount: 0,
        creditsUsed: run.creditsUsed,
        hint: '无匹配结果'
      }
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    const durationMs = Date.now() - started
    const failure = readHttpFailure(error)
    const channelError: SearchChannelError =
      error instanceof SearchChannelError
        ? error
        : adapter.classifyError({
            httpStatus: failure.httpStatus,
            body: failure.body,
            retryAfterMs: failure.retryAfterMs,
            message: failure.message
          })
    recordFailure(meta.id, channelError, { durationMs })
    return {
      kind: 'failed',
      results: [],
      problem: describeProblem(channelError, options.configs[meta.id]?.apiKey),
      diagnostic: {
        provider: meta.id,
        status: statusOfKind(channelError),
        httpStatus: channelError.httpStatus,
        code: channelError.code,
        durationMs,
        resultCount: 0,
        hint: channelError.hint
      }
    }
  }
}

export async function runSearchChain(options: SearchChainOptions): Promise<SearchChainResult> {
  const diagnostics: SearchDiagnostic[] = []
  const emit = (d: SearchDiagnostic) => {
    diagnostics.push(d)
    options.onDiagnostic?.(d)
  }

  if (options.preferred === 'none') return { results: [], diagnostics }

  // 所有出网请求都过 unwrapBody 包装（注入 send 同样生效）
  const send = async (spec: HttpRequestSpec) =>
    unwrapBody(
      options.send ? await options.send(spec) : await defaultSend(spec, options.signal)
    )

  const health: Partial<Record<ChannelId, ProviderHealth>> =
    options.health ?? getHealthSnapshot()
  const problems: string[] = []

  for (const { meta, availability } of resolveCandidates({ ...options, health })) {
    // 不可用源的处置分三种：
    // 1) auto 模式：跳过，但**必须记诊断**（否则用户看不到「为什么没用它」）
    // 2) 显式指定 + 熔断/已停用：照打一次拿真实原因（智谱过期 → 明确提示；
    //    retired 只表示「不进 auto 链」，不等于禁止显式使用）
    // 3) 显式指定 + 未配 Key / 已手动关闭：尊重用户意图，跳过
    if (!availability.usable) {
      const explicit = options.preferred !== 'auto'
      const stillTryExplicitly =
        explicit && (availability.skipReason === 'tripped' || availability.skipReason === 'retired')
      if (!stillTryExplicitly) {
        emit({
          provider: meta.id,
          status: 'unknown',
          durationMs: 0,
          resultCount: 0,
          skipped: availability.skipReason,
          hint: availability.skipHint
        })
        problems.push(`${meta.label}：${availability.skipHint || '当前不可用'}`)
        continue
      }
    }

    const outcome = await attemptProvider(
      meta,
      {
        query: options.query,
        maxResults: options.maxResults,
        configs: options.configs,
        providerOptions: options.providerOptions,
        customChannels: options.customChannels,
        signal: options.signal
      },
      send,
      health[meta.id]
    )
    emit(outcome.diagnostic)

    if (outcome.kind === 'success') {
      return {
        results: outcome.results,
        provider: meta.id,
        detail: outcome.diagnostic.detail,
        diagnostics
      }
    }
    problems.push(`${meta.label}：${outcome.problem}`)
  }

  const fallback = await runFallback(options, emit)
  if (fallback) return { ...fallback, diagnostics }
  throw new Error(`联网搜索全部失败（${problems.join('；') || '没有可用渠道'}）`)
}

/**
 * 显式指定源失败后的兜底：DDG（唯一免 Key、不花钱的最后手段）。
 * auto 模式不走这里（auto 链里 DDG 本来就在序列末尾）。
 */
async function runFallback(
  options: SearchChainOptions,
  emit: (d: SearchDiagnostic) => void
): Promise<Omit<SearchChainResult, 'diagnostics'> | null> {
  if (options.preferred === 'auto' || options.preferred === 'ddg') return null
  const adapter = PROVIDER_ADAPTERS.ddg
  const meta = SEARCH_PROVIDER_MAP.ddg as SearchProviderMeta
  if (!adapter || options.configs.ddg?.enabled === false) return null

  const started = Date.now()
  try {
    const ctx: AdapterCallContext = {
      query: options.query,
      maxResults: options.maxResults,
      config: buildConfig(meta, options.configs, options.providerOptions),
      signal: options.signal,
      timeoutMs: meta.timeoutMs,
      health: undefined
    }
    const raw = await (async () => {
      const spec = adapter.buildRequest(ctx)
      return unwrapBody(options.send ? await options.send(spec) : await defaultSend(spec, options.signal))
    })()
    const parsed = adapter.parse(raw, options.maxResults)
    if (parsed.results.length > 0) {
      const durationMs = Date.now() - started
      recordSuccess('ddg', { durationMs })
      emit({ provider: 'ddg', status: 'ready', durationMs, resultCount: parsed.results.length })
      return { results: parsed.results, provider: 'ddg' }
    }
  } catch (error) {
    if (isAbortError(error)) throw error
  }
  return null
}
