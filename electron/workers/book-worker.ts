import { parentPort } from 'node:worker_threads'
import { executeBookJob } from '../services/book-operations'
import type { BookWorkerJob } from '../services/book-operations'

if (!parentPort) throw new Error('书籍 worker 必须运行在后台线程')
const port = parentPort
// 清洗/解析复用的规则环境有进程级状态，单 worker 按顺序执行所有任务。
let sequence = Promise.resolve()
port.on('message', (request: { jobId: number; job: BookWorkerJob }) => {
  sequence = sequence.then(async () => {
    try {
      const result = await executeBookJob(request.job, (phase, detail) => port.postMessage({ jobId: request.jobId, progress: { phase, detail } }))
      port.postMessage({ jobId: request.jobId, result })
    } catch (error) {
      port.postMessage({ jobId: request.jobId, error: error instanceof Error ? error.message : String(error) })
    }
  })
})
