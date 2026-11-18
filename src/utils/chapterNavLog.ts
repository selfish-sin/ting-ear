/**
 * 章节导航时间线：录音期间记录「什么时刻屏幕上是哪一章」。
 * 停录分析用它把每个转写段确定性归到当时屏幕章（不做方向猜测）。
 */

export interface ChapterNavEvent {
  chapterKey: string
  chapterIndex: number
  title: string
  /** 该章第一句在全书中的句子索引 */
  startIndex: number
  /** 相对会话开始的毫秒数 */
  ts: number
}

export class ChapterNavLog {
  private events: ChapterNavEvent[] = []

  /** 连续同章只记一次；返回是否新增 */
  record(event: ChapterNavEvent): boolean {
    const last = this.events[this.events.length - 1]
    if (last && last.chapterKey === event.chapterKey) return false
    this.events.push({ ...event })
    return true
  }

  /** 取 ts 时刻屏幕上的章节（<= ts 的最后一条） */
  resolveAt(ts: number): ChapterNavEvent | undefined {
    let low = 0
    let high = this.events.length - 1
    let found: ChapterNavEvent | undefined
    while (low <= high) {
      const mid = (low + high) >> 1
      if (this.events[mid].ts <= ts) {
        found = this.events[mid]
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return found
  }

  list(): ChapterNavEvent[] {
    return this.events.map((event) => ({ ...event }))
  }

  reset(): void {
    this.events = []
  }
}
