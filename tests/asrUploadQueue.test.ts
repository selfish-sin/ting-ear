/**
 * ASR 上传队列测试：限并发 / 退避重试 / 429 冷却 / 致命错误不重试 / drain。
 * Run: npx tsx tests/asrUploadQueue.test.ts
 */
import { AsrUploadQueue, classifyAsrError } from '../src/utils/asrUploadQueue'

let passed = 0
let failed = 0

async function check(label: string, fn: () => boolean | Promise<boolean>): Promise<void> {
  try {
    if (await fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function main(): Promise<void> {
  console.log('\nASR upload queue')

  await check('错误分类：限流/超时/网络/5xx 可重试，鉴权与参数不可重试', () => {
    return (
      classifyAsrError('请求过于频繁（HTTP 429，可能触发 TPM 限制）').kind === 'rate_limit' &&
      classifyAsrError('请求过于频繁（HTTP 429，可能触发 TPM 限制）').retryable &&
      classifyAsrError('timeout of 120000ms exceeded').kind === 'timeout' &&
      classifyAsrError('转写请求失败：socket hang up').kind === 'network' &&
      classifyAsrError('服务暂时过载（HTTP 503）').kind === 'server' &&
      classifyAsrError('API Key 无效（HTTP 401）').kind === 'fatal' &&
      !classifyAsrError('API Key 无效（HTTP 401）').retryable &&
      classifyAsrError('接口地址不存在（HTTP 404）').retryable === false
    )
  })

  await check('并发不超过 2', async () => {
    const queue = new AsrUploadQueue({ concurrency: 2, backoffMs: [5] })
    let active = 0
    let maxActive = 0
    const run = async (): Promise<{ success: boolean }> => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await sleep(10)
      active -= 1
      return { success: true }
    }
    await Promise.all(
      Array.from({ length: 6 }, (_, index) => queue.enqueue(`seg-${index}`, run))
    )
    return maxActive === 2 && queue.stats.succeeded === 6
  })

  await check('可重试错误重试一次后成功', async () => {
    const queue = new AsrUploadQueue({ backoffMs: [5], maxAttempts: 2 })
    const attempts: number[] = []
    const result = await queue.enqueue('seg-a', async (attempt) => {
      attempts.push(attempt)
      return attempt === 1
        ? { success: false, error: '服务暂时过载（HTTP 503）' }
        : { success: true }
    })
    return (
      result.success === true &&
      result.attempts === 2 &&
      attempts.join(',') === '1,2' &&
      queue.stats.retried === 1
    )
  })

  await check('重试耗尽后如实失败，drain 会等到重试结束', async () => {
    const queue = new AsrUploadQueue({ backoffMs: [15], maxAttempts: 2 })
    const result = await queue.enqueue('seg-b', async () => ({
      success: false,
      error: '服务暂时过载（HTTP 504）'
    }))
    await queue.drain()
    return (
      result.success === false &&
      result.attempts === 2 &&
      queue.stats.failed === 1 &&
      queue.pending === 0 &&
      String(result.error).includes('504')
    )
  })

  await check('鉴权/参数错误不重试，只尝试一次', async () => {
    const queue = new AsrUploadQueue({ backoffMs: [5], maxAttempts: 3 })
    let calls = 0
    const result = await queue.enqueue('seg-c', async () => {
      calls += 1
      return { success: false, error: '未填写 API Key，请在设置 → 模型 → 语音识别中配置' }
    })
    return result.success === false && calls === 1 && result.attempts === 1
  })

  await check('429 触发全局冷却：后续段等到冷却结束才上传', async () => {
    const queue = new AsrUploadQueue({
      concurrency: 1,
      backoffMs: [5],
      cooldownMs: 60,
      maxAttempts: 2
    })
    const starts: Array<{ id: string; at: number }> = []
    const first = queue.enqueue('seg-limit', async (attempt) => {
      starts.push({ id: `limit-${attempt}`, at: Date.now() })
      return attempt === 1
        ? { success: false, error: '请求过于频繁（HTTP 429，可能触发 TPM 限制）' }
        : { success: true }
    })
    const second = queue.enqueue('seg-next', async () => {
      starts.push({ id: 'next', at: Date.now() })
      return { success: true }
    })
    await Promise.all([first, second])
    const firstTry = starts.find((item) => item.id === 'limit-1')
    const limitRetry = starts.find((item) => item.id === 'limit-2')
    const next = starts.find((item) => item.id === 'next')
    if (!firstTry || !limitRetry || !next) return false
    // 冷却窗作用在「429 之后、重试之前」：重试要等够冷却，后续段排在重试之后
    return (
      queue.stats.cooldownHits === 1 &&
      limitRetry.at - firstTry.at >= 40 &&
      next.at >= limitRetry.at &&
      queue.pending === 0
    )
  })

  await check('drain 在没有任务时立即完成', async () => {
    const queue = new AsrUploadQueue()
    await queue.drain()
    return queue.pending === 0
  })

  console.log(`\nASR upload queue: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void main()
