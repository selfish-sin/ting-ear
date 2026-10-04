/** 智谱搜索适配器（套餐已过期，源标 retired；代码保留） */
/**
 * 智谱 Web Search 适配器（`POST {baseUrl}/web_search`）。
 *
 * 三个坑（都来自官方文档 + 实测）：
 * 1. **错误是 HTTP 200 + `{error:{code,message}}` 双层**——不拦会退化成「0 条」，
 *    用户看不出是未开通/额度耗尽还是真没结果。
 * 2. **`search_pro_sogou` 的 count 只接受 10/20/30/40/50**（发 5 直接 400）。
 * 3. **套餐已过期**（2026-10-02），源在注册表标 `retired`：auto 链不再进入，
 *    但显式选择时照打并给「已过期」提示；将来充值后重启即恢复。
 *
 * 引擎间轮换（cascade）通过 `runWithRotation` 交给编排层驱动：
 * 编排层只提供 `send`，**不认识智谱引擎**，轮换顺序也不在 chain 里。
 */
import { resolveZhipuEngineOrder, type ZhipuSearchEngineId } from '../../../../src/webSearch'
import {
  SearchChannelError,
  extractErrorCode,
  extractErrorMessage,
  isAbortError,
  readHttpFailure
} from '../errors'
import { mapEntries } from '../shared'
import type {
  AdapterCallContext,
  AdapterFailure,
  HttpRequestSpec,
  SearchProviderAdapter
} from '../types'

/**
 * 智谱 count 合法化。
 * `search_pro_sogou` 只收 10 的倍数（向上取整），其余引擎 1~50。
 */
export function normalizeZhipuCount(count: number, engine: ZhipuSearchEngineId): number {
  const n = Math.max(1, Math.floor(count))
  if (engine === 'search_pro_sogou') {
    return Math.min(50, Math.ceil(n / 10) * 10)
  }
  return Math.min(50, n)
}

/** 构造单引擎请求 */
function buildEngineRequest(
  ctx: AdapterCallContext,
  engine: ZhipuSearchEngineId
): HttpRequestSpec {
  return {
    url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/web_search`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ctx.config.apiKey || ''}`
    },
    body: {
      search_query: ctx.query,
      search_engine: engine,
      // 文档标注 required、默认 false；显式传避免缺字段被拒，同时不做查询改写以保住 1~4s 延迟
      search_intent: false,
      // 四引擎都支持 high，拿更长正文（减少「点进去才知道讲了啥」）
      content_size: 'high',
      count: normalizeZhipuCount(ctx.maxResults, engine)
    },
    timeoutMs: ctx.timeoutMs
  }
}

/** 智谱业务错误码 → 分类（官方错误码表，2026-10 核对） */
const PERMANENT_CODES = new Set([
  '1113', // 账户欠费
  '1309', // 套餐已到期
  '1311', // 当前订阅未开放该模型权限
  '1314', // 企业套餐已失效
  '1315', // Key 仅限企业编程套餐
  '1220', // 无权访问该 API
  '1000',
  '1001',
  '1003', // 鉴权失败
  '1210',
  '1211',
  '1212',
  '1213',
  '1214',
  '1215', // 参数类
  '1221',
  '1222' // API 下线/不存在
])

const RATE_CODES = new Set(['1302', '1305', '1308'])

function classifyByCode(provider: 'zhipu', code: string | undefined, message: string, httpStatus?: number): SearchChannelError {
  if (code && PERMANENT_CODES.has(code)) {
    const expired = code === '1113' || code === '1309'
    return new SearchChannelError({
      provider,
      kind: expired ? 'quota' : 'auth',
      code,
      message,
      httpStatus,
      hint: expired
        ? '智谱搜索套餐已过期（资源包不可续期），搜索现仅支持按量付费；充值后重启应用即可恢复'
        : `智谱返回 ${code}：Key 或权限有问题，请到 open.bigmodel.cn 检查`
    })
  }
  if (code && RATE_CODES.has(code)) {
    return new SearchChannelError({
      provider,
      kind: 'rate',
      code,
      message,
      httpStatus,
      hint: '智谱限流，稍后自动重试'
    })
  }
  return new SearchChannelError({
    provider,
    kind: httpStatus && httpStatus >= 500 ? 'network' : 'unknown',
    code,
    message,
    httpStatus
  })
}

export const zhipuAdapter: SearchProviderAdapter = {
  id: 'zhipu',
  requiresKey: true,

  buildRequest(ctx: AdapterCallContext) {
    // 默认主引擎；runWithRotation 存在时 chain 不会走这里
    const engine = (ctx.config.options?.zhipuEngine as ZhipuSearchEngineId) || 'search_pro'
    return buildEngineRequest(ctx, engine)
  },

  parse(raw, maxResults) {
    // 多候选路径：`search_result` 是官方字段，后面几个是防改版的兜底
    const out = mapEntries({
      raw,
      maxResults,
      listPaths: [['search_result'], ['data'], ['results'], ['items']],
      provider: 'zhipu',
      sourceType: '智谱搜索',
      fields: {
        title: [['title']],
        url: [['link'], ['url']],
        snippet: [['content'], ['snippet']]
      }
    })
    // ⚠️ 智谱的错误也是 HTTP 200 + {error:{...}}：这里不算 parse 失败，
    // 由 classifyError 在 send 阶段（axios validateStatus）拦下并分类
    return out
  },

  classifyError(failure: AdapterFailure): SearchChannelError {
    const { httpStatus, body, message } = failure
    if (httpStatus === undefined) {
      return new SearchChannelError({ provider: 'zhipu', kind: 'network', message })
    }
    const code = extractErrorCode(body)
    const text = extractErrorMessage(body) || message
    return classifyByCode('zhipu', code, text, httpStatus)
  },

  /** 引擎间轮换：主引擎在前，失败/0 条续 sogou → quark → std；全挂才交给上层换源 */
  async runWithRotation(ctx, send) {
    const primary = (ctx.config.options?.zhipuEngine as ZhipuSearchEngineId) || 'search_pro'
    const order = resolveZhipuEngineOrder(primary)
    const errors: string[] = []
    for (const engine of order) {
      try {
        const raw = await send(buildEngineRequest(ctx, engine))
        const parsed = this.parse(raw, ctx.maxResults)
        if (parsed.results.length > 0) {
          return { ...parsed, detail: engine, errors }
        }
        errors.push(`${engine}: 无结果`)
      } catch (error) {
        if (isAbortError(error)) throw error
        // send 抛出的是未分类的原始错误（HTTP 失败或 200+error body），
        // 这里先按智谱码表分类，才能判断「值不值得试下一个引擎」
        const channelError =
          error instanceof SearchChannelError
            ? error
            : zhipuAdapter.classifyError(readHttpFailure(error))
        errors.push(`${engine}: ${channelError.message}`)
        // 不可重试（额度/权限/参数）→ 不必试完四个引擎；
        // 且**必须抛回编排层**：否则 health 不知道该熔断，下次又白打一轮
        if (!isRetryableKind(channelError.kind)) {
          throw channelError
        }
      }
    }
    return { results: [], errors }
  }
}

/** 不可重试分类：改了配置才会变 → 没必要试完四个引擎 */
function isRetryableKind(kind: string): boolean {
  return kind !== 'quota' && kind !== 'auth' && kind !== 'param'
}
// ANCHOR
