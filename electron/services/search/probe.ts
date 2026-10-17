/**
 * 搜索源探测（「测试连接」的服务层）。
 *
 * 与回退链的关键区别：**不走回退链**。否则 Key 填错会被 DDG 兜底成
 * 「测试通过」，用户拿到假绿灯（这是旧实现刻意避免的问题，保留）。
 *
 * 复用 `attemptProvider`——与 auto 链同一份执行/分类/健康记录逻辑，
 * 保证「测试显示的失败原因」和「真实调用会遇到的失败」一致。
 */
import {
  SEARCH_PROVIDERS,
  buildCustomMeta,
  getSearchProvider
} from '../../../src/searchProviders'
import type { AiSettings } from '../../../src/global'
import type { ChannelId, ProviderStatus } from '../../../src/searchProviders'
import { attemptProvider, createDefaultSend } from './chain'
import { webSearchConfigs, webSearchCustomChannels } from './config'

export interface ProbeResult {
  ok: boolean
  providerId: ChannelId
  /** 该源当前健康状态（ready / no-key / auth-failed / quota-exhausted / …） */
  status: ProviderStatus
  httpStatus?: number
  code?: string
  durationMs: number
  resultCount: number
  /** 前 3 条标题：给「确实搜到了」的实感 */
  samples: string[]
  /** 可执行的处置建议（额度耗尽 / Key 无效 / 限流…） */
  hint?: string
  creditsUsed?: number
  /** 智谱子渠道（实际服务引擎），其余源无 */
  detail?: string
}

/** 探测用查询词：中文 + 英文各一次意义不大，用一个能命中结果的通用词 */
const PROBE_QUERY = 'Claude 最新模型'

export async function probeProvider(
  id: ChannelId,
  settings: AiSettings
): Promise<ProbeResult> {
  const started = Date.now()
  const configs = webSearchConfigs(settings)
  const customChannels = webSearchCustomChannels(settings)
  // 内置源查注册表；自定义渠道按用户配置现造元数据（形状相同，探测逻辑完全复用）
  const customChannel = customChannels.find((c) => c.id === id)
  const meta = customChannel ? buildCustomMeta(customChannel) : getSearchProvider(id)
  if (!meta) {
    return {
      ok: false,
      providerId: id,
      status: 'unknown',
      durationMs: 0,
      resultCount: 0,
      samples: [],
      hint: '未知的搜索渠道'
    }
  }

  const send = createDefaultSend()

  try {
    const outcome = await attemptProvider(
      meta,
      {
        query: PROBE_QUERY,
        maxResults: 3,
        configs,
        providerOptions: undefined,
        customChannels
      },
      send
    )
    const d = outcome.diagnostic
    return {
      // 「成功但 0 条」是可用（warn 态），不算失败——与旧语义一致
      ok: outcome.kind === 'success' || outcome.kind === 'empty',
      providerId: id,
      status: d.status,
      httpStatus: d.httpStatus,
      code: d.code,
      durationMs: d.durationMs ?? Date.now() - started,
      resultCount: outcome.results.length,
      samples: outcome.results.slice(0, 3).map((r) => r.title),
      hint: d.hint,
      creditsUsed: d.creditsUsed,
      detail: d.detail
    }
  } catch (error) {
    return {
      ok: false,
      providerId: id,
      status: 'failed',
      durationMs: Date.now() - started,
      resultCount: 0,
      samples: [],
      hint: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * 探测所有「已配置凭据或支持免 Key」的源（并发）。
 * 设置页「全部测试」用：一次给全表状态，而不是让用户逐个点。
 */
export async function probeAllProviders(settings: AiSettings): Promise<ProbeResult[]> {
  const targets = SEARCH_PROVIDERS.filter((meta) => meta.status !== 'retired')
  return Promise.all(targets.map((meta) => probeProvider(meta.id, settings)))
}

