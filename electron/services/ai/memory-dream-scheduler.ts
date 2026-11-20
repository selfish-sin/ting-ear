import type { DreamStatus, DreamTrigger, AppSettings } from '../../../src/global'
import { DREAM_MAX_ATTEMPTS, normalizeDreamSettings } from './memory-dream-contract'
import type { MemoryDreamQueue } from './memory-dream-queue'
import type { MemoryDreamStore } from './memory-dream-store'
import type { MemoryDreamRunner } from './memory-dream-runner'

type DreamLog = (level: 'info' | 'warn' | 'error', message: string, detail?: string) => void

export interface DreamSchedulerDeps {
  queue: MemoryDreamQueue
  dreamStore: MemoryDreamStore
  runner: MemoryDreamRunner
  getSettings: () => AppSettings
  isBusy: () => boolean
  idleSeconds: () => number
  uptimeSeconds: () => number
  runMaintenance?: () => Promise<{ changed: number; failed: number }>
  notify?: () => void
  log: DreamLog
  now?: () => Date
}

const TICK_MS = 60_000
const BACKOFF_MS = 30 * 60_000
const STARTUP_MIN_GAP_MS = 6 * 60 * 60_000

function localDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = `${date.getMonth() + 1}`.padStart(2, '0')
  const d = `${date.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${d}`
}

function atOrAfterDaily(date: Date, dailyAt: string): boolean {
  const [hour, minute] = dailyAt.split(':').map((value) => Number(value))
  return date.getHours() * 60 + date.getMinutes() >= hour * 60 + minute
}

/**
 * 做梦调度器：每 60s tick，按阈值/启动/空闲/每日/手动触发。
 * 单实例运行、失败退避 30 分钟、阶段边界可取消。
 */
export class MemoryDreamScheduler {
  private timer: NodeJS.Timeout | null = null
  private abort: AbortController | null = null
  private running = false
  private backoffUntil = 0
  private lastError: string | null = null

  constructor(private readonly deps: DreamSchedulerDeps) {}

  start(): void {
    if (this.timer) return
    void this.deps.queue
      .recoverInterrupted()
      .then((result) => {
        if (!result.ok) this.deps.log('warn', '恢复中断的待整理项失败', result.error)
        else if (result.recovered > 0) {
          this.deps.log('info', '已恢复上次中断的待整理项', `count=${result.recovered}`)
        }
      })
      .catch((error) => this.deps.log('error', '恢复中断的待整理项异常', String(error)))
    this.timer = setInterval(() => {
      void this.tick()
    }, TICK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.abort?.abort()
  }

  /** 单次判定；测试可直接调用（不需要 start） */
  async tick(): Promise<void> {
    if (this.running || this.deps.isBusy()) return
    if (Date.now() < this.backoffUntil) return
    const config = normalizeDreamSettings(this.deps.getSettings().transcript)
    if (this.deps.getSettings().transcript?.memoryEnabled !== true) return

    const loaded = await this.deps.queue.load()
    if (!loaded.ok) {
      this.lastError = loaded.error
      this.deps.log('warn', '读取待整理队列失败，跳过本轮', loaded.error)
      return
    }
    // 达到尝试上限的 failed 项不再算「待整理」：否则空闲/启动分支每 60s 触发一轮空转
    const retryable = loaded.file.items.filter(
      (item) =>
        item.status === 'pending' ||
        (item.status === 'failed' && (item.attempts ?? 0) < DREAM_MAX_ATTEMPTS)
    )
    // 阈值只统计从未尝试过的 pending；failed 需等退避/空闲/手动，避免 60s 热循环
    const fresh = retryable.filter((item) => item.status === 'pending')
    const queueChars = fresh.reduce((sum, item) => sum + item.chars, 0)
    const dream = await this.deps.dreamStore.load()
    const lastRun = dream.ok ? dream.file.lastRun : undefined
    const lastDailyAt = dream.ok ? dream.file.lastDailyAt : undefined
    const now = this.deps.now ? this.deps.now() : new Date()

    if (retryable.length === 0) {
      const dailyDue = atOrAfterDaily(now, config.dreamDailyAt) && lastDailyAt !== localDateKey(now)
      if (!dailyDue) return
      await this.execute('daily')
      return
    }

    const dailyDue = atOrAfterDaily(now, config.dreamDailyAt) && lastDailyAt !== localDateKey(now)
    if (dailyDue) {
      await this.execute('daily')
      return
    }
    if (fresh.length > 0 && (queueChars >= config.memoryMinChars || fresh.length >= config.memoryMinSegments)) {
      await this.execute('threshold')
      return
    }
    if (this.deps.idleSeconds() >= config.dreamIdleMinutes * 60) {
      await this.execute('idle')
      return
    }
    const uptime = this.deps.uptimeSeconds()
    const lastRunAt = lastRun ? Date.parse(lastRun.startedAt) : 0
    if (uptime >= config.dreamStartupDelaySec && Date.now() - lastRunAt >= STARTUP_MIN_GAP_MS) {
      await this.execute('startup')
    }
  }

  /** 手动触发：绕过阈值与退避，但运行中/忙时拒绝 */
  async runNow(): Promise<{ ok: boolean; error?: string }> {
    if (this.running) return { ok: false, error: '整理正在进行中' }
    if (this.deps.isBusy()) return { ok: false, error: '当前有录音或分析任务，稍后再试' }
    if (this.deps.getSettings().transcript?.memoryEnabled !== true) {
      return { ok: false, error: '后台记忆已关闭' }
    }
    await this.execute('manual')
    return this.lastError ? { ok: false, error: this.lastError } : { ok: true }
  }

  cancel(): { ok: boolean } {
    if (!this.running || !this.abort) return { ok: false }
    this.abort.abort()
    return { ok: true }
  }

  async getStatus(): Promise<DreamStatus> {
    const enabled = this.deps.getSettings().transcript?.memoryEnabled === true
    const config = normalizeDreamSettings(this.deps.getSettings().transcript)
    const queueStatus = await this.deps.queue.status(enabled, this.running, this.lastError)
    const dream = await this.deps.dreamStore.load()
    const lastRun = dream.ok ? dream.file.lastRun || null : null
    return {
      ...queueStatus,
      lastRun,
      recentRuns: dream.ok ? [...dream.file.runs].reverse().slice(0, 10) : [],
      nextRunAt: this.nextDailyAt(config.dreamDailyAt),
      lastError: this.lastError || lastRun?.error || null
    }
  }

  private async execute(trigger: DreamTrigger): Promise<void> {
    this.running = true
    this.abort = new AbortController()
    this.deps.notify?.()
    try {
      const record = await this.deps.runner.run(trigger, this.abort.signal)
      let maintenanceFailed = 0
      if (trigger === 'daily' && record.phase === 'done') {
        if (this.deps.runMaintenance) {
          const maintenance = await this.deps.runMaintenance()
          maintenanceFailed = maintenance.failed
          if (maintenance.changed > 0 || maintenance.failed > 0) {
            this.deps.log(
              maintenance.failed > 0 ? 'warn' : 'info',
              '全库记忆维护完成',
              `标记 ${maintenance.changed} 条，失败 ${maintenance.failed} 个文件`
            )
          }
        }
        if (maintenanceFailed === 0) {
          const now = this.deps.now ? this.deps.now() : new Date()
          const marked = await this.deps.dreamStore.markDaily(localDateKey(now))
          if (!marked.ok) this.deps.log('warn', '记录每日维护日期失败', marked.error)
        }
      }
      if (record.phase === 'failed') {
        this.lastError = record.error || '整理失败'
        this.backoffUntil = Date.now() + BACKOFF_MS
      } else if (record.failed > 0 || maintenanceFailed > 0) {
        this.lastError =
          maintenanceFailed > 0
            ? `每日维护有 ${maintenanceFailed} 个文件失败`
            : `有 ${record.failed} 个会话整理失败，稍后重试`
        this.backoffUntil = Date.now() + BACKOFF_MS
      } else {
        this.lastError = null
        this.backoffUntil = 0
      }
      this.deps.log(
        'info',
        '做梦完成',
        `trigger=${trigger} phase=${record.phase} applied=${record.applied} dropped=${record.dropped || 0} failed=${record.failed} calls=${record.modelCalls}`
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      this.backoffUntil = Date.now() + BACKOFF_MS
      this.deps.log('error', '做梦异常终止', message)
    } finally {
      this.running = false
      this.abort = null
      this.deps.notify?.()
    }
  }

  private nextDailyAt(dailyAt: string): string {
    const now = this.deps.now ? this.deps.now() : new Date()
    const [hour, minute] = dailyAt.split(':').map((value) => Number(value))
    const next = new Date(now)
    next.setHours(hour, minute, 0, 0)
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
    return next.toISOString()
  }
}
