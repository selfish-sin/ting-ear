import type { ReactNode } from 'react'
import type { AiEngine } from '../../../global'
import { PROVIDER_PRESETS, detectProvider } from '../../../aiProvider'

/** 各 AI 设置分节共用的卡片样式 */
export const cardClass =
  'rounded-xl border border-gray-200/80 bg-white/50 p-3 shadow-sm dark:border-gray-600/80 dark:bg-white/5'

export type AsyncState = { status: 'idle' | 'loading' | 'ok' | 'fail'; error?: string }

let engineIdCounter = 0

/** 生成引擎/嵌入引擎的稳定 id（同计数器，避免同毫秒撞 id） */
export function newEngineId(prefix: string): string {
  return `${prefix}-${Date.now()}-${++engineIdCounter}`
}

export function engineModels(engine: AiEngine, fetched: string[]): string[] {
  const set = new Set<string>()
  if (engine.model) set.add(engine.model)
  if (engine.fallbackModel) set.add(engine.fallbackModel)
  for (const modelId of fetched) set.add(modelId)
  return [...set]
}

export function providerLabel(engine: AiEngine): string {
  const id = engine.provider || detectProvider(engine.baseUrl)
  return PROVIDER_PRESETS.find((p) => p.provider === id)?.label || id || '自定义'
}

/** 引擎记忆名：有自定义名用自定义名，否则适配提供商标签 */
export function engineBaseName(engine: AiEngine): string {
  if (engine.name) return engine.name
  const pid = engine.provider || detectProvider(engine.baseUrl)
  return pid && pid !== 'other' ? providerLabel(engine) : '自定义引擎'
}

/** 引擎显示名：记忆名 + 当前模型名（缺模型时只显示记忆名） */
export function engineDisplayName(engine: AiEngine): string {
  const base = engineBaseName(engine)
  return engine.model ? `${base} · ${engine.model}` : base
}

export function hostHint(url: string): string {
  const cleaned = (url || '').replace(/^["']|["']$/g, '').trim()
  if (!cleaned) return '未配置地址'
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
    return new URL(withProto).host
  } catch {
    return cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned
  }
}

export function maskKey(key: string): string {
  const t = (key || '').trim()
  if (!t) return '未填 Key'
  if (t.length <= 8) return '已配置 ···'
  return `${t.slice(0, 3)}···${t.slice(-4)}`
}

/** 知识库页顶部三枚能力小方块的底色（开/关） */
export function toolOn(on: boolean): string {
  return on
    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
    : 'bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-500'
}

/** 异步操作结果的小字反馈（进行中/成功/失败） */
export function statusDot(state: AsyncState | undefined): ReactNode {
  if (!state || state.status === 'idle') return null
  if (state.status === 'loading') return <span className="text-xs text-gray-400">进行中…</span>
  if (state.status === 'ok') {
    return (
      <span className="text-xs text-green-600">
        {state.error ? `成功（${state.error}）` : '成功'}
      </span>
    )
  }
  return <span className="text-xs text-red-500">{state.error || '失败'}</span>
}
