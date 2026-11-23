import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Brain,
  Check,
  Clock3,
  Layers,
  Moon,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type { AppSettings, DreamRunRecord, DreamStatus, MemoryClaim } from '../../global'
import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings, resolveEngine } from '../../aiSettings'
import type { SettingsToast } from './types'
import { engineDisplayName } from './ai/shared'
import {
  SettingsCard,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  settingsBtnClass
} from './primitives'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { cn } from '../../utils/cn'

interface Props {
  showToast: SettingsToast
}

const PHASE_LABEL: Record<string, string> = {
  light: '浅层整理',
  rem: '主题反思',
  deep: '逐会话落地',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

const TRIGGER_LABEL: Record<string, string> = {
  threshold: '达到阈值',
  startup: '启动补跑',
  idle: '空闲补跑',
  daily: '每日维护',
  manual: '手动触发'
}

const KIND_LABEL: Record<MemoryClaim['kind'], string> = {
  understanding: '理解',
  confusion: '困惑',
  stance: '立场',
  question: '问题'
}

const CLAIM_STATUS_LABEL: Record<MemoryClaim['status'], string> = {
  active: '有效',
  superseded: '已被替代',
  resolved: '已解决',
  retracted: '已撤回',
  needs_review: '待复核'
}

function formatTime(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function normalizeInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

function StatTile({
  icon: Icon,
  label,
  value,
  hint
}: {
  icon: typeof Brain
  label: string
  value: string
  hint?: string
}) {
  return (
    <div className="rounded-xl border border-line/70 bg-surface/70 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[10px] font-medium text-fg-subtle">
        <Icon size={12} className="text-primary" />
        {label}
      </div>
      <div className="mt-1 text-sm font-semibold tabular-nums text-fg">{value}</div>
      {hint ? <div className="mt-0.5 truncate text-[10px] text-fg-subtle">{hint}</div> : null}
    </div>
  )
}

function LayerCard({
  icon: Icon,
  title,
  badge,
  points
}: {
  icon: typeof Brain
  title: string
  badge: string
  points: string[]
}) {
  return (
    <div className="rounded-xl border border-line/80 bg-surface/60 p-3.5">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon size={15} />
        </div>
        <div className="text-xs font-semibold text-fg">{title}</div>
        <span className="rounded-full border border-primary/20 bg-primary/5 px-1.5 py-0.5 text-[9px] font-medium text-primary">
          {badge}
        </span>
      </div>
      <ul className="mt-2 space-y-1">
        {points.map((point) => (
          <li key={point} className="flex gap-1.5 text-[10px] leading-relaxed text-fg-subtle">
            <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-primary/50" />
            {point}
          </li>
        ))}
      </ul>
    </div>
  )
}

function RunStats({ run }: { run: DreamRunRecord }) {
  const stats: Array<[string, number | undefined]> = [
    ['扫描', run.scanned],
    ['暂存', run.staged],
    ['会话', run.consolidated],
    ['新增', run.applied],
    ['跨书', run.crossBook ?? 0],
    ['模型', run.modelCalls]
  ]
  return (
    <div className="grid grid-cols-3 gap-px overflow-hidden rounded-lg bg-line/50 sm:grid-cols-6">
      {stats.map(([label, value]) => (
        <div key={label} className="bg-surface px-2 py-2 text-center">
          <div className="text-sm font-semibold tabular-nums text-fg">{value ?? 0}</div>
          <div className="mt-0.5 text-[9px] text-fg-subtle">{label}</div>
        </div>
      ))}
    </div>
  )
}

export default function MemorySettingsPage({ showToast }: Props) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [dreamStatus, setDreamStatus] = useState<DreamStatus | null>(null)
  const [dreamBusy, setDreamBusy] = useState(false)
  const [dreamError, setDreamError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [globalClaims, setGlobalClaims] = useState<MemoryClaim[]>([])
  const [globalUpdatedAt, setGlobalUpdatedAt] = useState<string | null>(null)
  const [globalError, setGlobalError] = useState<string | null>(null)
  const [queueBusy, setQueueBusy] = useState<string | null>(null)
  const [claimBusy, setClaimBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<
    { kind: 'clearQueue' | 'clearGlobal' } | { kind: 'deleteClaim'; claimId: string } | null
  >(null)
  const [keepUserEdited, setKeepUserEdited] = useState(true)
  const lastRunIdRef = useRef<string | null>(null)

  const loadSettings = useCallback(async () => {
    const current = await window.api?.loadSettings()
    if (current) setSettings(current)
  }, [])

  const refreshDream = useCallback(async () => {
    try {
      const status = await window.api?.memoryDreamStatus()
      if (status) {
        setDreamStatus(status)
        setDreamBusy(status.running)
        setDreamError(null)
      }
    } catch (error) {
      setDreamError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const refreshGlobal = useCallback(async () => {
    try {
      const result = await window.api?.transcriptMemoryGet(null)
      if (result?.success) {
        setGlobalClaims(result.file.claims)
        setGlobalUpdatedAt(result.file.updatedAt)
        setGlobalError(null)
      } else {
        setGlobalError(result && 'error' in result ? result.error : '读取跨书记忆失败')
      }
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void loadSettings()
    void refreshDream()
    void refreshGlobal()
  }, [loadSettings, refreshDream, refreshGlobal])

  useEffect(() => {
    return window.api?.onMemoryDreamChanged((status) => {
      setDreamStatus(status)
      setDreamBusy(status.running)
      const runId = status.lastRun?.runId ?? null
      if (runId && runId !== lastRunIdRef.current) {
        lastRunIdRef.current = runId
        void refreshGlobal()
      }
    })
  }, [refreshGlobal])

  const saveTranscript = async (patch: Partial<NonNullable<AppSettings['transcript']>>) => {
    if (!settings || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const current = await window.api.loadSettings()
      if (!current) throw new Error('读取当前设置失败，请重试')
      const next: AppSettings = {
        ...current,
        transcript: {
          audioRetention: 'keep',
          recentSessions: 10,
          ...current.transcript,
          ...patch
        }
      }
      const result = await window.api?.saveSettings(next)
      if (result && 'success' in result && !result.success) {
        showToast('error', result.error || '保存记忆设置失败')
        return
      }
      setSettings(next)
      useSettingsStore.setState((state) => ({
        settings: { ...state.settings, transcript: next.transcript }
      }))
      showToast('success', '记忆设置已保存')
    } catch (error) {
      showToast('error', `保存失败：${String(error)}`)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const runDreamNow = async () => {
    setDreamBusy(true)
    try {
      const result = await window.api?.memoryDreamRun()
      if (result && !result.ok) {
        showToast('warning', result.error || '整理未能完成')
      } else {
        showToast('success', '整理已结束')
      }
    } catch (error) {
      showToast('error', `整理失败：${String(error)}`)
    } finally {
      await refreshDream()
      await refreshGlobal()
    }
  }

  const cancelDream = async () => {
    setCancelling(true)
    try {
      const result = await window.api?.memoryDreamCancel()
      if (result && !result.ok) showToast('warning', '当前没有可取消的整理')
      else showToast('info', '已请求取消整理')
    } catch (error) {
      showToast('error', `取消失败：${String(error)}`)
    } finally {
      setCancelling(false)
      await refreshDream()
    }
  }

  const removeQueueItem = async (item: {
    bookId: string
    sessionId: string
    inputFingerprint: string
  }) => {
    const key = `${item.bookId}/${item.sessionId}/${item.inputFingerprint}`
    setQueueBusy(key)
    try {
      const result = await window.api?.memoryDreamQueueRemove(
        item.bookId,
        item.sessionId,
        item.inputFingerprint
      )
      if (result && !result.ok) showToast('error', result.error || '移出队列失败')
      else showToast('success', '已移出待整理队列')
    } catch (error) {
      showToast('error', `移出队列失败：${String(error)}`)
    } finally {
      setQueueBusy(null)
      await refreshDream()
    }
  }

  const clearQueue = async () => {
    try {
      const result = await window.api?.memoryDreamQueueClear()
      if (result && !result.ok) showToast('error', result.error || '清空队列失败')
      else showToast('success', `已清空 ${result?.removed ?? 0} 条待整理记录`)
    } catch (error) {
      showToast('error', `清空队列失败：${String(error)}`)
    } finally {
      await refreshDream()
    }
  }

  const retryFailed = async () => {
    try {
      const result = await window.api?.memoryDreamRetryFailed()
      if (result && !result.ok) showToast('error', result.error || '重试失败项失败')
      else if (result && result.reset === 0) showToast('info', '没有失败项需要重试')
      else showToast('success', `已重置 ${result?.reset ?? 0} 条失败项`)
    } catch (error) {
      showToast('error', `重试失败项失败：${String(error)}`)
    } finally {
      await refreshDream()
    }
  }

  const clearGlobal = async () => {
    try {
      const result = await window.api?.transcriptMemoryClearGlobal(keepUserEdited)
      if (result && !result.success) showToast('error', result.error || '清空跨书洞见失败')
      else showToast('success', `已清空 ${result?.removed ?? 0} 条跨书洞见`)
    } catch (error) {
      showToast('error', `清空跨书洞见失败：${String(error)}`)
    } finally {
      await refreshGlobal()
    }
  }

  const deleteClaim = async (claimId: string) => {
    setClaimBusy(claimId)
    try {
      const result = await window.api?.transcriptMemoryDelete(null, claimId)
      if (result && !result.success) showToast('error', result.error || '删除失败')
      else showToast('success', '已删除该条跨书洞见')
    } catch (error) {
      showToast('error', `删除失败：${String(error)}`)
    } finally {
      setClaimBusy(null)
      await refreshGlobal()
    }
  }

  const changeClaimStatus = async (
    claimId: string,
    status: 'resolved' | 'retracted',
    successText: string
  ) => {
    setClaimBusy(claimId)
    try {
      const result = await window.api?.transcriptMemoryChangeStatus(null, claimId, status)
      if (result && !result.success) showToast('error', result.error || '操作失败')
      else showToast('success', successText)
    } catch (error) {
      showToast('error', `操作失败：${String(error)}`)
    } finally {
      setClaimBusy(null)
      await refreshGlobal()
    }
  }

  const runConfirm = async () => {
    const current = confirm
    setConfirm(null)
    if (!current) return
    if (current.kind === 'clearQueue') await clearQueue()
    else if (current.kind === 'clearGlobal') await clearGlobal()
    else if ('claimId' in current) await deleteClaim(current.claimId)
  }

  const transcript = settings?.transcript
  const enabled = transcript?.memoryEnabled === true
  const activeClaims = useMemo(
    () =>
      globalClaims
        .filter((claim) => claim.status === 'active')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [globalClaims]
  )
  const previewClaims = activeClaims.slice(0, 4)
  const lastRun = dreamStatus?.lastRun ?? null
  const pendingItems = dreamStatus?.pendingItems ?? []
  const failedCount = pendingItems.filter((item) => item.status === 'failed').length
  const runs = dreamStatus?.recentRuns?.length
    ? dreamStatus.recentRuns
    : lastRun
      ? [lastRun]
      : []
  const statusLabel = dreamBusy ? '整理中' : enabled ? '已开启' : '已关闭'
  // 后台整理走「深度任务」档（大纲/索引/转写分析/记忆整理同一档）
  const deep = resolveEngine(mergeAiSettings(settings?.ai), 'deep')
  const deepEngine = settings?.ai?.engines.find(
    (engine) => engine.baseUrl === deep.baseUrl && engine.model === deep.model
  )

  return (
    <div className="space-y-6">
      <SettingsPageHeader
        title="记忆与做梦"
        description="停录后不立刻调用模型，只把评论与提问放进队列；达到条件后由主进程在后台整理成本书记忆，读过多本书后再整合成跨书洞见。"
      />

      <SettingsCard
        id="memory-status"
        className="relative overflow-hidden border-primary/20 bg-gradient-to-br from-primary/10 via-surface/70 to-surface p-0"
      >
        <div className="pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-primary/10 blur-3xl" />
        <div className="relative space-y-4 p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 gap-3">
              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                <Brain size={20} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-semibold text-fg">伴读记忆 · 后台做梦</h4>
                  <span
                    className={cn(
                      'rounded-full border px-1.5 py-0.5 text-[9px] font-medium',
                      dreamBusy
                        ? 'border-primary/30 bg-primary/10 text-primary'
                        : enabled
                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600'
                          : 'border-line bg-surface-muted text-fg-subtle'
                    )}
                  >
                    {statusLabel}
                  </span>
                </div>
                <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-fg-subtle">
                  停录只入队；累计有效字数达标、系统空闲或每日维护时，在后台完成「浅层整理 → 主题反思 →
                  逐会话落地 → 跨书整合」。过程不打断阅读，也不在转写台呈现。
                </p>
              </div>
            </div>
            <SettingsSwitch
              on={enabled}
              onChange={(value) => void saveTranscript({ memoryEnabled: value })}
              label="开启伴读记忆"
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              icon={Clock3}
              label="待整理"
              value={`${dreamStatus?.queueChars ?? 0} 字`}
              hint={`${dreamStatus?.queueCount ?? 0} 条会话在队列里`}
            />
            <StatTile
              icon={Sparkles}
              label="跨书洞见"
              value={`${activeClaims.length} 条`}
              hint={globalUpdatedAt ? `更新于 ${formatTime(globalUpdatedAt)}` : '读过多本书后出现'}
            />
            <StatTile
              icon={Moon}
              label="上次整理"
              value={lastRun ? formatTime(lastRun.startedAt) : '尚未运行'}
              hint={lastRun ? `${TRIGGER_LABEL[lastRun.trigger] || lastRun.trigger} · ${PHASE_LABEL[lastRun.phase] || lastRun.phase}` : '等待第一次运行'}
            />
            <StatTile
              icon={Layers}
              label="记忆规模"
              value={`${dreamStatus?.memoryStats?.bookCount ?? 0} 本书`}
              hint={`${dreamStatus?.memoryStats?.globalClaims ?? globalClaims.length} 条跨书 / 全局`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!enabled || dreamBusy}
              onClick={() => void runDreamNow()}
              title="有队列时整理本书并尝试跨书；队列为空时只刷新跨书洞见"
              className={cn(settingsBtnClass, 'bg-primary text-white hover:bg-primary/90 disabled:opacity-50')}
            >
              <Play size={12} />
              {dreamBusy ? '整理中…' : '立即整理'}
            </button>
            {dreamBusy && (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void cancelDream()}
                className={cn(settingsBtnClass, 'border border-line text-fg-muted hover:bg-surface-muted')}
              >
                <Square size={11} />
                {cancelling ? '取消中…' : '取消'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void refreshDream()
                void refreshGlobal()
              }}
              className={cn(settingsBtnClass, 'border border-line text-fg-muted hover:bg-surface-muted')}
            >
              <RefreshCw size={12} />
              刷新状态
            </button>
            <span className="text-[10px] text-fg-subtle">
              下次每日维护 {formatTime(dreamStatus?.nextRunAt)}
            </span>
          </div>

          {(dreamStatus?.lastError || dreamError) && (
            <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              后台整理提示：{dreamError || dreamStatus?.lastError}
            </div>
          )}
        </div>
      </SettingsCard>

      <SettingsSection
        id="memory-queue"
        title="待整理队列"
        description="停录后先进这里；可以单条移出、全部清空，或把失败项重置后重试。"
      >
        {pendingItems.length > 0 ? (
          <>
            <div className="divide-y divide-line/70">
              {pendingItems.slice(0, 8).map((item) => {
                const key = `${item.bookId}/${item.sessionId}/${item.inputFingerprint}`
                const busy = queueBusy === key
                return (
                  <div key={key} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs text-fg">{item.bookTitle || item.bookId}</span>
                        <span
                          className={cn(
                            'rounded-full border px-1.5 py-0.5 text-[9px]',
                            item.status === 'failed'
                              ? 'border-danger/25 bg-danger/5 text-danger'
                              : item.status === 'running'
                                ? 'border-primary/25 bg-primary/5 text-primary'
                                : 'border-line bg-surface-muted text-fg-subtle'
                          )}
                        >
                          {item.status === 'failed'
                            ? '失败'
                            : item.status === 'running'
                              ? '整理中'
                              : '待整理'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-fg-subtle">
                        {item.chars} 字 · {item.segments} 段 · 尝试 {item.attempts} 次 ·{' '}
                        {formatTime(item.createdAt)}
                      </div>
                      {item.lastError && (
                        <div className="mt-0.5 line-clamp-2 text-[10px] text-danger">
                          {item.lastError}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy || item.status === 'running'}
                      onClick={() => void removeQueueItem(item)}
                      className="rounded-md p-1.5 text-fg-subtle transition-colors hover:bg-danger/5 hover:text-danger disabled:opacity-40"
                      title={item.status === 'running' ? '正在整理，不能移出' : '移出待整理队列'}
                    >
                      <Trash2 size={13} className={busy ? 'animate-pulse' : ''} />
                    </button>
                  </div>
                )
              })}
            </div>
            {pendingItems.length > 8 && (
              <div className="border-t border-line/70 px-3.5 py-2 text-[10px] text-fg-subtle">
                还有 {pendingItems.length - 8} 条未显示。
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-line/70 px-3.5 py-2">
              <button
                type="button"
                disabled={failedCount === 0}
                onClick={() => void retryFailed()}
                className={cn(
                  settingsBtnClass,
                  'border border-line text-fg-muted hover:bg-surface-muted disabled:opacity-40'
                )}
              >
                <RefreshCw size={12} />
                重试失败项{failedCount > 0 ? `（${failedCount}）` : ''}
              </button>
              <button
                type="button"
                onClick={() => setConfirm({ kind: 'clearQueue' })}
                className={cn(
                  settingsBtnClass,
                  'border border-danger/25 text-danger hover:bg-danger/5'
                )}
              >
                <Trash2 size={12} />
                清空队列
              </button>
              <span className="text-[10px] text-fg-subtle">
                只清空待整理和失败项；正在运行的那条会保留。
              </span>
            </div>
          </>
        ) : (
          <div className="px-3.5 py-5 text-center text-[11px] leading-relaxed text-fg-subtle">
            队列是空的。停录后新的评论与提问会先排在这里，达到条件后再后台整理。
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        title="记忆怎么分层"
        description="每本书有自己的记忆；跨书洞见只做综述与连接，不替代书的记忆。"
        bare
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <LayerCard
            icon={BookOpen}
            title="本书的认知记忆"
            badge="本书"
            points={[
              '停录后由后台提炼本书的理解、困惑、立场与问题',
              '在 AI 阅读 → 伴读记忆里可编辑、删除、改状态、合并',
              '可以「问这些记忆」，并通过 [K] 回到原录音或原书段落'
            ]}
          />
          <LayerCard
            icon={Layers}
            title="跨书 Dream 洞见"
            badge="跨书"
            points={[
              '至少两本书都有记忆时，把各书综述放在一起找共同主题与张力',
              '主要供浏览了解，不做专门的追问入口',
              '洞见保留来源证据，可回到原书原段，也能被回答引用'
            ]}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        id="memory-rhythm"
        title="整理节奏"
        description="这些参数决定后台什么时候开始做梦；改完立即生效，不需要重启。"
      >
        <SettingsRow label="整理阈值" description="累计评论/提问有效字数达到后触发一次后台整理">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={0}
              step={100}
              key={`min-chars-${transcript?.memoryMinChars ?? 1000}`}
              defaultValue={transcript?.memoryMinChars ?? 1000}
              disabled={saving}
              onBlur={(event) => {
                const next = normalizeInt(event.target.value, 1000, 0, 200000)
                event.target.value = String(next)
                if (next !== (transcript?.memoryMinChars ?? 1000)) {
                  void saveTranscript({ memoryMinChars: next })
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            <span className="text-[10px] text-fg-subtle">字</span>
          </div>
        </SettingsRow>
        <SettingsRow label="单会话最少段数" description="一次录音里至少有多少条评论/提问才值得整理">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={1}
              max={100}
              key={`min-segments-${transcript?.memoryMinSegments ?? 3}`}
              defaultValue={transcript?.memoryMinSegments ?? 3}
              disabled={saving}
              onBlur={(event) => {
                const next = normalizeInt(event.target.value, 3, 1, 100)
                event.target.value = String(next)
                if (next !== (transcript?.memoryMinSegments ?? 3)) {
                  void saveTranscript({ memoryMinSegments: next })
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            <span className="text-[10px] text-fg-subtle">段</span>
          </div>
        </SettingsRow>
        <SettingsRow label="空闲补跑" description="系统空闲超过这个时间，允许把队列里剩余内容补跑完">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={1}
              max={1440}
              key={`idle-${transcript?.dreamIdleMinutes ?? 10}`}
              defaultValue={transcript?.dreamIdleMinutes ?? 10}
              disabled={saving}
              onBlur={(event) => {
                const next = normalizeInt(event.target.value, 10, 1, 1440)
                event.target.value = String(next)
                if (next !== (transcript?.dreamIdleMinutes ?? 10)) {
                  void saveTranscript({ dreamIdleMinutes: next })
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            <span className="text-[10px] text-fg-subtle">分钟</span>
          </div>
        </SettingsRow>
        <SettingsRow label="每日维护" description="每天到这个时间做一次全库复核：重复项标记待复核，不物理删除">
          <input
            type="time"
            value={transcript?.dreamDailyAt || '03:00'}
            disabled={saving}
            onChange={(event) => void saveTranscript({ dreamDailyAt: event.target.value })}
            className="rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
          />
        </SettingsRow>
        <SettingsRow label="启动补跑" description="Listen 启动后等多久允许补跑上次没整理完的内容">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={0}
              max={3600}
              step={10}
              key={`startup-${transcript?.dreamStartupDelaySec ?? 60}`}
              defaultValue={transcript?.dreamStartupDelaySec ?? 60}
              disabled={saving}
              onBlur={(event) => {
                const next = normalizeInt(event.target.value, 60, 0, 3600)
                event.target.value = String(next)
                if (next !== (transcript?.dreamStartupDelaySec ?? 60)) {
                  void saveTranscript({ dreamStartupDelaySec: next })
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            <span className="text-[10px] text-fg-subtle">秒</span>
          </div>
        </SettingsRow>
        <SettingsRow label="单次最多会话" description="一次 Deep 阶段最多处理多少个会话，避免长时间占用深度模型">
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={1}
              max={50}
              key={`max-sessions-${transcript?.dreamMaxSessionsPerRun ?? 5}`}
              defaultValue={transcript?.dreamMaxSessionsPerRun ?? 5}
              disabled={saving}
              onBlur={(event) => {
                const next = normalizeInt(event.target.value, 5, 1, 50)
                event.target.value = String(next)
                if (next !== (transcript?.dreamMaxSessionsPerRun ?? 5)) {
                  void saveTranscript({ dreamMaxSessionsPerRun: next })
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            <span className="text-[10px] text-fg-subtle">个</span>
          </div>
        </SettingsRow>
        <SettingsRow
          label="跨书整合"
          description="关闭后只整理本书的记忆，不再生成跨书洞见；已生成的洞见保留"
        >
          <SettingsSwitch
            on={transcript?.dreamCrossBookEnabled !== false}
            onChange={(value) => void saveTranscript({ dreamCrossBookEnabled: value })}
            label="允许跨书整合"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title="运行记录"
        description="保留最近 30 次，这里展示最近 5 次；失败原因和模型消耗都能回看。"
      >
        {runs.length > 0 ? (
          <div className="divide-y divide-line/70">
            {runs.slice(0, 5).map((run, index) => (
              <div key={run.runId} className="space-y-2 px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-fg-subtle">
                  <span className="rounded-full border border-line bg-surface-muted px-1.5 py-0.5 font-medium text-fg-muted">
                    {TRIGGER_LABEL[run.trigger] || run.trigger}
                  </span>
                  <span className="rounded-full border border-primary/20 bg-primary/5 px-1.5 py-0.5 font-medium text-primary">
                    {PHASE_LABEL[run.phase] || run.phase}
                  </span>
                  <span>
                    {formatTime(run.startedAt)}
                    {run.finishedAt ? ` → ${formatTime(run.finishedAt)}` : ''}
                  </span>
                  {run.failed > 0 && <span className="text-danger">{run.failed} 个失败</span>}
                  {index === 0 && (
                    <span className="rounded-full bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                      最新
                    </span>
                  )}
                </div>
                <RunStats run={run} />
                {run.error && (
                  <p className="rounded-lg border border-danger/20 bg-danger/5 px-2.5 py-2 text-[10px] leading-relaxed text-danger">
                    {run.error}
                  </p>
                )}
                {index === 0 && run.themes && run.themes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {run.themes.slice(0, 8).map((theme) => (
                      <span
                        key={theme}
                        className="rounded-full border border-line bg-surface-muted px-2 py-0.5 text-[10px] text-fg-muted"
                      >
                        {theme}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="px-3.5 py-5 text-center text-[11px] leading-relaxed text-fg-subtle">
            还没有运行记录。开启伴读记忆后，停录、达到阈值或点「立即整理」都会留下记录。
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="memory-cross"
        title="跨书洞见"
        description="后台整合出的全局记忆，主要供浏览了解；完整管理在 AI 阅读 → 伴读记忆 → 跨书 · Dream。"
      >
        {globalClaims.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2">
            <span className="text-[10px] text-fg-subtle">
              共 {globalClaims.length} 条，其中 {activeClaims.length} 条有效
            </span>
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'clearGlobal' })}
              className="text-[10px] font-medium text-danger hover:underline"
            >
              清空模型洞见
            </button>
          </div>
        )}
        {previewClaims.length > 0 ? (
          <div className="divide-y divide-line/70">
            {previewClaims.map((claim) => {
              const sourceBooks = new Set(claim.evidence.map((item) => item.bookId)).size
              const busy = claimBusy === claim.id
              return (
                <div key={claim.id} className="px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-xs leading-relaxed text-fg">{claim.text}</p>
                    <span className="shrink-0 rounded-full border border-line bg-surface-muted px-1.5 py-0.5 text-[9px] text-fg-subtle">
                      {CLAIM_STATUS_LABEL[claim.status]}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-fg-subtle">
                      <span>{KIND_LABEL[claim.kind]}</span>
                      <span>置信 {Math.round(claim.confidence * 100)}%</span>
                      <span>{sourceBooks} 本书来源</span>
                      <span>{formatTime(claim.updatedAt)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {claim.kind === 'confusion' || claim.kind === 'question' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void changeClaimStatus(claim.id, 'resolved', '已标记为已解决')}
                          className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-primary/5 hover:text-primary disabled:opacity-40"
                          title="标记为已解决"
                        >
                          <Check size={13} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void changeClaimStatus(claim.id, 'retracted', '已撤回该洞见')}
                          className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-primary/5 hover:text-primary disabled:opacity-40"
                          title="撤回该洞见"
                        >
                          <X size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirm({ kind: 'deleteClaim', claimId: claim.id })}
                        className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-danger/5 hover:text-danger disabled:opacity-40"
                        title="删除这条洞见"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
            {activeClaims.length > previewClaims.length && (
              <div className="px-3.5 py-2 text-[10px] text-fg-subtle">
                还有 {activeClaims.length - previewClaims.length} 条，去转写台「跨书 · Dream」查看全部。
              </div>
            )}
          </div>
        ) : (
          <div className="px-3.5 py-5 text-center text-[11px] leading-relaxed text-fg-subtle">
            {globalError
              ? `读取跨书记忆失败：${globalError}`
              : '还没有跨书洞见。读过多本书并积累记忆后，后台会在每日维护或手动整理时尝试整合。'}
          </div>
        )}
      </SettingsSection>

      <div className="flex items-start gap-2 rounded-xl border border-line/70 bg-surface/40 px-3 py-2.5 text-[10px] leading-relaxed text-fg-subtle">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-amber-500" />
        <span>
          当前深度模型：{deepEngine ? engineDisplayName(deepEngine) : deep.model || '未配置'}。深度任务设为 auto
          时跟随小任务、小任务再跟随对话；后台整理会消耗深度模型调用，建议先确认模型可用。
        </span>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === 'clearQueue'
            ? '清空待整理队列？'
            : confirm?.kind === 'clearGlobal'
              ? '清空跨书洞见？'
              : '删除这条跨书洞见？'
        }
        description={
          confirm?.kind === 'clearQueue'
            ? '只清空待整理和失败项；正在运行的那条会保留。已整理好的记忆和已完成记录不受影响。'
            : confirm?.kind === 'clearGlobal'
              ? '会删除 global.json 里的跨书洞见；默认保留你手动编辑过的条目。原书和书记忆不受影响。'
              : '删除后无法恢复；原书与来源证据不会被删除。'
        }
        confirmLabel="确认"
        danger
        checkboxLabel={confirm?.kind === 'clearGlobal' ? '保留人工编辑过的条目' : undefined}
        checkboxChecked={keepUserEdited}
        onCheckboxChange={setKeepUserEdited}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  )
}
