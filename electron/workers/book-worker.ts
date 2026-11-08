import { parentPort } from 'node:worker_threads'
import { executeBookJob } from '../services/book-operations'
import type { BookWorkerJob } from '../services/book-operations'

if (!parentPort) throw new Error('书籍 worker 必须运行在后台线程')
const port = parentPort
// 清洗/解析复用的规则环境有进程级状态，单 worker 按顺序执行所有任务。
let sequence = Promise.resolve()
// 导入取消标志：按 filePath 识别（import job 自带 filePath，worker 串行执行，无需 jobId 映射）。
// cancel/clear 消息在事件循环里即时处理，能在 executeBookJob 的 await 间隙被检查点读到。
const cancelledPaths = new Set<string>()
port.on('message', (request: { jobId?: number; job?: BookWorkerJob; cancelImportPath?: string; clearCancelImportPath?: string }) => {
  if (request.cancelImportPath) {
    cancelledPaths.add(request.cancelImportPath)
    return
  }
  if (request.clearCancelImportPath) {
    cancelledPaths.delete(request.clearCancelImportPath)
    return
  }
  const job = request.job
  const jobId = request.jobId
  if (!job || jobId === undefined) return
  sequence = sequence.then(async () => {
    try {
      const result = await executeBookJob(
        job,
        (phase, detail) => port.postMessage({ jobId, progress: { phase, detail } }),
        () => job.kind === 'import' && cancelledPaths.has(job.filePath)
      )
      port.postMessage({ jobId, result })
    } catch (error) {
      port.postMessage({ jobId, error: error instanceof Error ? error.message : String(error) })
    } finally {
      // job 正常消费标志，防泄漏污染同文件后续导入
      if (job.kind === 'import') cancelledPaths.delete(job.filePath)
    }
  })
})
