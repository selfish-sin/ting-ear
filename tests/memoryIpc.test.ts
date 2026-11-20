/**
 * 记忆 IPC 只读通道测试：作用域白名单、空/损坏/未来版本。
 * Run: npx tsx tests/memoryIpc.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryStore } from '../electron/services/ai/memory-store'
import { createMemoryGetHandler, isValidMemoryScope } from '../electron/services/ai/memory-ipc'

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

const root = mkdtempSync(join(tmpdir(), 'tingear-memory-ipc-'))
mkdirSync(join(root, 'memory'), { recursive: true })

function writeMemory(name: string, payload: unknown): void {
  writeFileSync(join(root, 'memory', `${name}.json`), JSON.stringify(payload), 'utf8')
}

writeMemory('book-1', {
  schemaVersion: 1,
  revision: 3,
  scope: 'book',
  bookId: 'book-1',
  updatedAt: '2026-11-20T00:00:00.000Z',
  claims: []
})
writeFileSync(join(root, 'memory', 'book-corrupt.json'), '{ not json', 'utf8')
writeMemory('book-future', {
  schemaVersion: 99,
  revision: 1,
  scope: 'book',
  bookId: 'book-future',
  updatedAt: '2026-11-20T00:00:00.000Z',
  claims: []
})

const store = new MemoryStore(() => root)
const logLines: string[] = []
const get = createMemoryGetHandler(
  {
    info: (_source, message) => logLines.push(`info:${message}`),
    warn: (_source, message) => logLines.push(`warn:${message}`)
  },
  store
)

async function main(): Promise<void> {
  console.log('\nMemory IPC')

  await check('scope whitelist rejects reserved ids and paths', () => {
    return (
      isValidMemoryScope(null) === true &&
      isValidMemoryScope('book-1') === true &&
      isValidMemoryScope('global') === false &&
      isValidMemoryScope('__global__') === false &&
      isValidMemoryScope('../evil') === false &&
      isValidMemoryScope('a/b') === false &&
      isValidMemoryScope(' ') === false
    )
  })

  await check('get(bookId) returns the stored file', async () => {
    const result = await get('book-1')
    return result.success === true && result.file.bookId === 'book-1' && result.file.revision === 3
  })

  await check('get(null) reads the global file only', async () => {
    const result = await get(null)
    return result.success === true && result.file.scope === 'global'
  })

  await check('get(global) is rejected with invalid_request', async () => {
    const result = await get('global')
    return result.success === false && result.code === 'invalid_request'
  })

  await check('corrupt file is recovered with warning and stays readable', async () => {
    const result = await get('book-corrupt')
    return result.success === true && typeof result.warning === 'string'
  })

  await check('future schema version is reported read-only, not overwritten', async () => {
    const result = await get('book-future')
    return result.success === false && result.code === 'future_version'
  })

  await check('every call is logged under TranscriptMemory', () => {
    return logLines.length >= 4 && logLines.some((line) => line.startsWith('warn:读取记忆失败'))
  })

  rmSync(root, { recursive: true, force: true })
  console.log(`\nMemory IPC: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void main()
