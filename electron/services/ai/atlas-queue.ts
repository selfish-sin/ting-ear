/**
 * 索引生成队列：进程内单飞 + 同 key in-flight 合并。
 *
 * 与 `OutlineGenerationQueue` 的区别：
 * - 有 key 维度（同一章并发请求只跑一次 LLM，而不是各跑一遍）；
 * - 独立实例，不与大纲排队互相阻塞（大书批量索引不该让用户感觉「大纲变慢」）。
 */
export class AtlasQueue {
  private running = false
  private readonly pending: Array<() => void> = []
  private readonly inflight = new Map<string, Promise<unknown>>()

  get pendingCount(): number {
    return this.pending.length + this.inflight.size
  }

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing) return existing as Promise<T>
    const task = this.enqueue(job).finally(() => {
      this.inflight.delete(key)
    })
    this.inflight.set(key, task)
    return task
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = (): void => {
        this.running = true
        job()
          .then(resolve, reject)
          .finally(() => {
            this.running = false
            const next = this.pending.shift()
            if (next) next()
          })
      }
      if (this.running) this.pending.push(start)
      else start()
    })
  }
}

export const atlasQueue = new AtlasQueue()
