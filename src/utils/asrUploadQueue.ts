/**
 * ASR 段上传队列（渲染层纯逻辑，便于单测）：
 * - 限并发，避免长录音把段请求同时打满触发限流；
 * - 可重试错误按退避重试，429 额外进全局冷却窗（冷却期内所有段一起等）；
 * - 配置/计费/鉴权类错误不重试，直接失败交给用户处理；
 * - drain() 等全部段（含重试等待）落定，停录收尾据此判断"已保存"。
 *
 * 经验值来自 youtube_tool_v2 的云端 ASR 分片上传（8 路并发、429 变 20s 冷却、
 * 退避上限 8s、段级重试 1 轮）；本应用是实时逐段上传，量级更小，取并发 2、
 * 重试 1 次、冷却 8s，先保证不丢段再谈速度。
 */

export interface AsrUploadResult {
  success: boolean
  error?: string
}

export type AsrErrorKind = 'rate_limit' | 'timeout' | 'network' | 'server' | 'fatal' | 'unknown'

export type AsrUploadEvent =
  | { type: 'started'; id: string; attempt: number }
  | { type: 'retry'; id: string; attempt: number; delayMs: number; error: string; kind: AsrErrorKind }
  | { type: 'succeeded'; id: string; attempts: number }
  | { type: 'failed'; id: string; attempts: number; error: string; kind: AsrErrorKind }
  | { type: 'cooldown'; until: number; error: string }

export interface AsrUploadQueueOptions {
  /** 同时在飞的段数，默认 2 */
  concurrency?: number
  /** 含首次尝试的总次数，默认 2（即段级重试 1 轮） */
  maxAttempts?: number
  /** 第 n 次重试前等待毫秒；不够长时复用最后一项 */
  backoffMs?: number[]
  /** 429 后的全局冷却毫秒 */
  cooldownMs?: number
  now?: () => number
  onEvent?: (event: AsrUploadEvent) => void
}

interface QueueTask {
  id: string
  attempt: number
  run: (attempt: number) => Promise<AsrUploadResult>
  resolve: (value: AsrUploadResult & { attempts: number }) => void
}

/** 按错误文案分类：渲染层只能拿到主进程回传的字符串，不要凭猜 */
export function classifyAsrError(message: string): {
  kind: AsrErrorKind
  retryable: boolean
} {
  const text = (message || '').toLowerCase()
  if (/http\s*429|请求过于频繁|rate limit|too many requests|tpm/.test(text)) {
    return { kind: 'rate_limit', retryable: true }
  }
  if (/timeout|超时|timed out|etimedout/.test(text)) {
    return { kind: 'timeout', retryable: true }
  }
  if (/econnreset|econnrefused|eai_again|socket hang up|network|网络|fetch failed|getaddrinfo/.test(text)) {
    return { kind: 'network', retryable: true }
  }
  if (/http\s*5\d\d|服务暂时过载|服务不可用|502|503|504/.test(text)) {
    return { kind: 'server', retryable: true }
  }
  if (
    /http\s*40[0134]|api key|权限|未填写|过大|为空|不存在|不支持|只接受|本地模型缺失/.test(text)
  ) {
    return { kind: 'fatal', retryable: false }
  }
  return { kind: 'unknown', retryable: true }
}

export class AsrUploadQueue {
  private readonly concurrency: number
  private readonly maxAttempts: number
  private readonly backoff: number[]
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly onEvent?: (event: AsrUploadEvent) => void
  private queue: QueueTask[] = []
  private active = 0
  /** 已排定重试但还没回到队列的任务数：drain 必须把它算进去 */
  private scheduled = 0
  private cooldownUntil = 0
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null
  private idleWaiters: Array<() => void> = []
  readonly stats = {
    enqueued: 0,
    succeeded: 0,
    failed: 0,
    retried: 0,
    cooldownHits: 0
  }

  constructor(options: AsrUploadQueueOptions = {}) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 2))
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 2))
    this.backoff = options.backoffMs?.length ? options.backoffMs : [800, 2400]
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 8000)
    this.now = options.now ?? (() => Date.now())
    this.onEvent = options.onEvent
  }

  get pending(): number {
    return this.queue.length + this.active + this.scheduled
  }

  enqueue(
    id: string,
    run: (attempt: number) => Promise<AsrUploadResult>
  ): Promise<AsrUploadResult & { attempts: number }> {
    this.stats.enqueued += 1
    const promise = new Promise<AsrUploadResult & { attempts: number }>((resolve) => {
      this.queue.push({ id, attempt: 1, run, resolve })
    })
    this.pump()
    return promise
  }

  /** 等所有段落定（含重试等待）；停录收尾用 */
  drain(): Promise<void> {
    if (this.pending === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  private settleIdle(): void {
    if (this.pending > 0) return
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  private emit(event: AsrUploadEvent): void {
    try {
      this.onEvent?.(event)
    } catch {
      // 事件回调只是提示通道，不能让它打断上传
    }
  }

  private pump(): void {
    if (this.active >= this.concurrency) return
    if (this.now() < this.cooldownUntil) {
      const delay = this.cooldownUntil - this.now()
      if (!this.cooldownTimer) {
        this.cooldownTimer = setTimeout(() => {
          this.cooldownTimer = null
          this.pump()
        }, Math.max(0, delay))
      }
      return
    }
    const task = this.queue.shift()
    if (!task) {
      this.settleIdle()
      return
    }
    this.active += 1
    this.emit({ type: 'started', id: task.id, attempt: task.attempt })
    void Promise.resolve()
      .then(() => task.run(task.attempt))
      .then((result) => this.handleResult(task, result))
      .catch((error) =>
        this.handleResult(task, {
          success: false,
          error: error instanceof Error ? error.message : String(error)
        })
      )
  }

  private handleResult(task: QueueTask, result: AsrUploadResult): void {
    this.active -= 1
    if (result.success) {
      this.stats.succeeded += 1
      this.emit({ type: 'succeeded', id: task.id, attempts: task.attempt })
      task.resolve({ success: true, attempts: task.attempt })
      this.pump()
      return
    }
    const error = result.error || '转写失败'
    const { kind, retryable } = classifyAsrError(error)
    if (!retryable || task.attempt >= this.maxAttempts) {
      this.stats.failed += 1
      this.emit({ type: 'failed', id: task.id, attempts: task.attempt, error, kind })
      task.resolve({ success: false, error, attempts: task.attempt })
      this.pump()
      return
    }
    let delay = this.backoff[Math.min(task.attempt - 1, this.backoff.length - 1)]
    if (kind === 'rate_limit') {
      this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + this.cooldownMs)
      this.stats.cooldownHits += 1
      delay = Math.max(delay, this.cooldownMs)
      this.emit({ type: 'cooldown', until: this.cooldownUntil, error })
    }
    this.stats.retried += 1
    this.emit({ type: 'retry', id: task.id, attempt: task.attempt + 1, delayMs: delay, error, kind })
    this.scheduled += 1
    setTimeout(() => {
      this.scheduled -= 1
      this.queue.push({ ...task, attempt: task.attempt + 1 })
      this.pump()
    }, Math.max(0, delay))
    this.pump()
  }
}
