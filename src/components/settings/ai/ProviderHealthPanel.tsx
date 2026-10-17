/**
 * 渠道健康看板。
 *
 * 与「测试连接」的分工：
 * - 测试连接 = **主动打一次**真实请求（会花额度）
 * - 本面板 = **只读**进程内熔断状态机（上次结果/耗时/额度/跳过原因），不打网络、不花钱
 *
 * 为什么需要它：熔断是进程内状态（health.ts 明确「重启即清」），过去一旦某个源被误判熔断，
 * 用户唯一的出路是重启应用——既看不到原因也没有补救入口。
 * 面板把「上一次发生了什么」摊开，并给一个「清除熔断」按钮就地恢复。
 */
import { useEffect, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import {
  SEARCH_PROVIDER_MAP,
  providerAvailability,
  PROVIDER_FALLBACK_LABELS,
  providerStatusLabels,
  type ProviderHealthSnapshot,
  type ProviderStatus,
  type SearchProviderId
} from '../../../searchProviders'
import { settingsBtnClass } from '../primitives'

interface HealthSnapshot {
  ok: boolean
  health: Partial<Record<string, ProviderHealthSnapshot>>
  order: string[]
}

const TONE_CLASS: Record<string, string> = {
  ok: 'text-emerald-600 dark:text-emerald-400',
  warn: 'text-amber-600 dark:text-amber-400',
  bad: 'text-red-600 dark:text-red-400',
  idle: 'text-gray-500 dark:text-gray-400'
}

function relativeTime(at?: number): string {
  if (!at) return '—'
  const diff = Date.now() - at
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

export default function ProviderHealthPanel({
  providers
}: {
  /** 当前渠道配置（用于判定跳过原因，与健康状态互补） */
  providers: Partial<Record<string, { enabled?: boolean; apiKey?: string }>>
}) {
  const [snapshot, setSnapshot] = useState<HealthSnapshot | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      const res = await window.api?.aiSearchHealth?.()
      if (res?.ok) setSnapshot(res as HealthSnapshot)
      else setError('读取健康状态失败')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  // 首屏拉一次：面板在 <details> 里，展开才挂载 → 不需要轮询，也不必把 load 进依赖
  useEffect(() => {
    void load()
  }, [])

  const clearAll = async () => {
    setBusy(true)
    try {
      await window.api?.aiSearchHealthReset?.()
      await load()
    } finally {
      setBusy(false)
    }
  }

  const clearOne = async (id: string) => {
    setBusy(true)
    try {
      await window.api?.aiSearchHealthReset?.(id as SearchProviderId)
      await load()
    } finally {
      setBusy(false)
    }
  }

  if (error) {
    return <p className="text-[10px] text-red-500">{error}</p>
  }
  if (!snapshot) {
    return <p className="text-[10px] text-gray-400">读取中…</p>
  }

  const rows: string[] = snapshot.order.length > 0 ? snapshot.order : Object.keys(SEARCH_PROVIDER_MAP)
  const tripped = rows.filter((id) => {
    const meta = SEARCH_PROVIDER_MAP[id]
    // 自定义渠道的元数据不在内置表里：没有 meta 时按「凭据已给且未熔断」视为可用
    if (!meta) return false
    return !providerAvailability(meta, {
      config: providers[id],
      health: snapshot.health[id]
    }).usable
  })

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void clearAll()}
          disabled={busy || tripped.length === 0}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 disabled:opacity-40 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <RotateCcw className="h-3 w-3" />
          {tripped.length > 0 ? `清除熔断（${tripped.length} 个）` : '全部可用'}
        </button>
        <span className="text-[10px] text-gray-400">
          熔断只存在内存中，重启应用也会自动清空；这里只是免掉重启这一步
        </span>
      </div>

      <table className="w-full table-auto border-collapse text-[10px]">
        <thead>
          <tr className="text-left text-gray-400">
            <th className="py-0.5 pr-2 font-medium">渠道</th>
            <th className="py-0.5 pr-2 font-medium">状态</th>
            <th className="py-0.5 pr-2 font-medium">上次</th>
            <th className="py-0.5 pr-2 font-medium">耗时</th>
            <th className="py-0.5 pr-2 font-medium">额度</th>
            <th className="py-0.5 font-medium">说明</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((id) => {
            const meta = SEARCH_PROVIDER_MAP[id]
            const health = snapshot.health[id]
            const availability = meta
              ? providerAvailability(meta, { config: providers[id], health })
              : { usable: true }
            const status: ProviderStatus = health?.status || 'unknown'
            const labels = meta
              ? providerStatusLabels(meta, status)
              : (PROVIDER_FALLBACK_LABELS[status] || PROVIDER_FALLBACK_LABELS.unknown)
            // 跳过原因优先：它解释了「为什么这轮没轮到它」，比上一次的状态更具行动力
            const note = availability.usable
              ? labels.hint
              : (availability.skipHint || labels.hint || '当前不可用')
            return (
              <tr key={id} className="border-t border-gray-100 dark:border-gray-700/60">
                <td className="py-0.5 pr-2 text-gray-600 dark:text-gray-300">
                  {meta ? meta.label.replace(/（.*?）/g, '') : id}
                </td>
                <td className={`py-0.5 pr-2 ${TONE_CLASS[labels.tone] || TONE_CLASS.idle}`}>
                  {labels.badge}
                  {!availability.usable && health?.until && health.until > Date.now() && (
                    <span className="ml-1 text-gray-400">
                      {Math.max(1, Math.ceil((health.until - Date.now()) / 60_000))} 分钟后重试
                    </span>
                  )}
                </td>
                <td className="py-0.5 pr-2 text-gray-400">{relativeTime(health?.at)}</td>
                <td className="py-0.5 pr-2 text-gray-400">
                  {health?.durationMs != null ? `${health.durationMs}ms` : '—'}
                </td>
                <td className="py-0.5 pr-2 text-gray-400">{health?.creditsUsed ?? '—'}</td>
                <td className="py-0.5 text-gray-400">
                  {note}
                  {health?.code ? `（${health.code}）` : ''}
                  {health?.message && health.status !== 'ready' ? ` ${health.message.slice(0, 40)}` : ''}
                  {health && !availability.usable && (
                    <button
                      type="button"
                      onClick={() => void clearOne(id)}
                      disabled={busy}
                      className="ml-1 underline underline-offset-2 hover:text-gray-600 dark:hover:text-gray-200"
                    >
                      清除
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
