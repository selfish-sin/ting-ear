/**
 * 待整理记忆队列测试：幂等、并发、损坏隔离、未来版本、裁剪。
 * Run: npm run test:one -- tests/memoryDreamQueue.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryDreamQueue, type DreamQueueFile } from '../electron/services/ai/memory-dream-queue'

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

const root = mkdtempSync(join(tmpdir(), 'tingear-dream-queue-'))
mkdirSync(join(root, 'memory'), { recursive: true })
const filePath = join(root, 'memory', 'pending.json')
const logs: string[] = []
const queue = new MemoryDreamQueue(() => root, (level, message, detail) => {
  logs.push(`${level}:${message}:${detail || ''}`)
})

const base = {
  bookId: 'book-1',
  sessionId: 'session-1',
  inputFingerprint: 'fp-1',
  chars: 120,
  segments: 2,
  chapterKeys: ['ch-1']
}

async function main(): Promise<void> {
await check('首次入队 added=true', async () => {
  const result = await queue.enqueue(base)
  const loaded = await queue.load()
  return result.ok && result.added && loaded.ok && loaded.file.items.length === 1
})

await check('同键重复入队幂等且取较大指标', async () => {
  const result = await queue.enqueue({ ...base, chars: 150, segments: 3, chapterKeys: ['ch-2'] })
  const loaded = await queue.load()
  if (!result.ok || result.added || !loaded.ok) return false
  const item = loaded.file.items[0]
  return item.chars === 150 && item.segments === 3 && item.chapterKeys.length === 2
})

await check('不同指纹视为新会话', async () => {
  await queue.enqueue({ ...base, inputFingerprint: 'fp-2' })
  const loaded = await queue.load()
  return loaded.ok && loaded.file.items.length === 2
})

await check('并发入队不丢数据', async () => {
  await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      queue.enqueue({ ...base, sessionId: `parallel-${index}`, inputFingerprint: `parallel-fp-${index}` })
    )
  )
  const loaded = await queue.load()
  return loaded.ok && loaded.file.items.length === 7
})

await check('状态计数包含待处理/失败/运行中', async () => {
  await queue.updateStatus('book-1', 'session-1', 'fp-1', { status: 'done' })
  await queue.updateStatus('book-1', 'session-1', 'fp-2', { status: 'failed', attempts: 1, lastError: 'boom' })
  const status = await queue.status(true, false)
  return (
    status.queueCount === 6 &&
    status.queueChars > 0 &&
    status.enabled &&
    !status.running &&
    status.pendingItems?.length === 6
  )
})

await check('done 后重复入队不复活', async () => {
  const result = await queue.enqueue(base)
  const loaded = await queue.load()
  if (!result.ok || !loaded.ok) return false
  const item = loaded.file.items.find((entry) => entry.sessionId === 'session-1' && entry.inputFingerprint === 'fp-1')
  return result.added === false && item?.status === 'done'
})

await check('removeBook 清理该书全部条目', async () => {
  const result = await queue.removeBook('book-1')
  const loaded = await queue.load()
  return result.ok && result.removed === 7 && loaded.ok && loaded.file.items.length === 0
})

await check('recoverInterrupted 把 running 复位为 failed 并计数', async () => {
  await queue.enqueue({ ...base, sessionId: 'crash', inputFingerprint: 'crash' })
  await queue.updateStatus('book-1', 'crash', 'crash', { status: 'running', attempts: 1 })
  const recovered = await queue.recoverInterrupted()
  const loaded = await queue.load()
  if (!recovered.ok || !loaded.ok) return false
  const item = loaded.file.items.find((entry) => entry.sessionId === 'crash')
  return (
    recovered.recovered === 1 &&
    item?.status === 'failed' &&
    item.attempts === 2 &&
    item.lastError === '上次整理中断'
  )
})

await check('retryFailed 重置失败项的尝试次数与错误', async () => {
  const result = await queue.retryFailed()
  const loaded = await queue.load()
  if (!result.ok || !loaded.ok) return false
  const item = loaded.file.items.find((entry) => entry.sessionId === 'crash')
  return (
    result.reset === 1 &&
    item?.status === 'pending' &&
    item.attempts === 0 &&
    item.lastError === undefined
  )
})

await check('clearPending 保留已完成和运行中记录', async () => {
  await queue.updateStatus('book-1', 'crash', 'crash', { status: 'done' })
  await queue.enqueue({ ...base, sessionId: 'drop-me', inputFingerprint: 'drop-me' })
  await queue.enqueue({ ...base, sessionId: 'running-keep', inputFingerprint: 'running-keep' })
  await queue.updateStatus('book-1', 'running-keep', 'running-keep', { status: 'running' })
  const result = await queue.clearPending()
  const loaded = await queue.load()
  if (!result.ok || !loaded.ok) return false
  return (
    result.removed === 1 &&
    loaded.file.items.length === 2 &&
    loaded.file.items.some((item) => item.status === 'done') &&
    loaded.file.items.some((item) => item.status === 'running')
  )
})

await check('损坏文件隔离后 status 暴露提示', async () => {
  writeFileSync(filePath, '{ not json', 'utf8')
  const status = await queue.status(true, false)
  return status.lastError?.includes('损坏') === true
})

await check('损坏文件隔离并重建', async () => {
  writeFileSync(filePath, '{ not json', 'utf8')
  const loaded = await queue.load()
  return loaded.ok && !!loaded.warning && loaded.file.items.length === 0
})

await check('未来 schema 只读且不覆盖', async () => {
  const future = JSON.stringify({ schemaVersion: 99, revision: 1, updatedAt: '', items: [] })
  writeFileSync(filePath, future, 'utf8')
  const loaded = await queue.load()
  const result = await queue.enqueue({ ...base, sessionId: 'future', inputFingerprint: 'future' })
  return !loaded.ok && loaded.code === 'future_version' && !result.ok && readFileSync(filePath, 'utf8') === future
})

await check('done 超过 200 条时裁剪最旧', async () => {
  const items = Array.from({ length: 205 }, (_, index) => ({
    ...base,
    sessionId: `done-${index}`,
    inputFingerprint: `done-fp-${index}`,
    status: 'done' as const,
    createdAt: new Date(2026, 0, 1, 0, index).toISOString()
  }))
  const file: DreamQueueFile = {
    schemaVersion: 1,
    revision: 1,
    updatedAt: new Date().toISOString(),
    items
  }
  writeFileSync(filePath, JSON.stringify(file), 'utf8')
  await queue.enqueue({ ...base, sessionId: 'trigger', inputFingerprint: 'trigger' })
  const loaded = await queue.load()
  if (!loaded.ok) return false
  const done = loaded.file.items.filter((item) => item.status === 'done')
  return done.length === 200 && !done.some((item) => item.sessionId === 'done-0')
})

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} passed, ${failed} failed (logs: ${logs.length})`)
if (failed > 0) process.exit(1)
}

void main()
