/**
 * 记忆 IPC 只读通道测试：作用域白名单、空/损坏/未来版本。
 * Run: npx tsx tests/memoryIpc.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryStore } from '../electron/services/ai/memory-store'
import {
  createMemoryChangeStatusHandler,
  createMemoryDeleteHandler,
  createMemoryGetHandler,
  createMemoryMergeHandler,
  createMemoryUpdateHandler,
  isValidMemoryScope
} from '../electron/services/ai/memory-ipc'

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

  // —— 写操作 ——
  const baseClaim = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    bookId: 'book-write',
    kind: 'understanding',
    text: `文本 ${id}`,
    status: 'active',
    origin: 'user_stated',
    confidence: 0.7,
    evidence: [
      {
        bookId: 'book-write',
        sessionId: 's-1',
        segmentIds: ['seg-1'],
        quote: '原话',
        quoteSource: 'raw'
      }
    ],
    premises: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    userEdited: false,
    ...overrides
  })
  const writeFileFor = (name: string, claims: unknown[]): void => {
    writeMemory(name, {
      schemaVersion: 1,
      revision: 1,
      scope: 'book',
      bookId: name,
      updatedAt: '2026-11-20T00:00:00.000Z',
      claims
    })
  }
  writeFileFor('book-write', [
    baseClaim('c-1', { premises: ['c-2'] }),
    baseClaim('c-2'),
    baseClaim('c-3', { kind: 'confusion', predecessor: 'c-2' })
  ])
  writeFileFor('book-merge', [
    baseClaim('c-1', { bookId: 'book-merge' }),
    baseClaim('c-2', {
      bookId: 'book-merge',
      evidence: [
        {
          bookId: 'book-merge',
          sessionId: 's-2',
          segmentIds: ['seg-2'],
          quote: '第二条原话',
          quoteSource: 'raw'
        }
      ]
    }),
    baseClaim('c-3', { bookId: 'book-merge', kind: 'confusion', predecessor: 'c-2' })
  ])

  const update = createMemoryUpdateHandler(
    { info: () => undefined, warn: () => undefined },
    store
  )
  const remove = createMemoryDeleteHandler(
    { info: () => undefined, warn: () => undefined },
    store
  )
  const changeStatus = createMemoryChangeStatusHandler(
    { info: () => undefined, warn: () => undefined },
    store
  )
  const merge = createMemoryMergeHandler(
    { info: () => undefined, warn: () => undefined },
    store
  )

  await check('update only changes text and marks userEdited', async () => {
    const result = await update('book-write', 'c-1', '  改写后的判断  ')
    const claim = result.success ? result.file.claims.find((item) => item.id === 'c-1') : undefined
    return (
      result.success &&
      claim?.text === '改写后的判断' &&
      claim?.userEdited === true &&
      claim?.status === 'active'
    )
  })

  await check('update rejects empty, oversized and unknown claims', async () => {
    const empty = await update('book-write', 'c-1', '   ')
    const oversized = await update('book-write', 'c-1', '字'.repeat(501))
    const missing = await update('book-write', 'c-404', '正常文本')
    return (
      !empty.success &&
      empty.code === 'invalid_request' &&
      !oversized.success &&
      oversized.code === 'invalid_request' &&
      !missing.success &&
      missing.code === 'not_found'
    )
  })

  await check('delete rewires successor predecessor and clears premises', async () => {
    const result = await remove('book-write', 'c-2')
    const successor = result.success
      ? result.file.claims.find((item) => item.id === 'c-3')
      : undefined
    const dependent = result.success
      ? result.file.claims.find((item) => item.id === 'c-1')
      : undefined
    return (
      result.success &&
      successor?.predecessor === undefined &&
      dependent?.premises.includes('c-2') === false
    )
  })

  await check('resolved is rejected for understanding claims', async () => {
    const result = await changeStatus('book-write', 'c-1', 'resolved')
    return !result.success && result.code === 'invalid_transition'
  })

  await check('resolved is accepted for confusion claims', async () => {
    const result = await changeStatus('book-write', 'c-3', 'resolved')
    return result.success && result.file.claims.find((item) => item.id === 'c-3')?.status === 'resolved'
  })

  await check('merge keeps target, merges evidence and rewires successor', async () => {
    const result = await merge('book-merge', 'c-1', 'c-2')
    const kept = result.success ? result.file.claims.find((item) => item.id === 'c-1') : undefined
    const successor = result.success
      ? result.file.claims.find((item) => item.id === 'c-3')
      : undefined
    return (
      result.success &&
      result.file.claims.length === 2 &&
      (kept?.evidence.length || 0) === 2 &&
      kept?.userEdited === true &&
      successor?.predecessor === 'c-1'
    )
  })

  await check('merge rejects same id and invalid scope', async () => {
    const same = await merge('book-merge', 'c-1', 'c-1')
    const badScope = await merge('global', 'c-1', 'c-3')
    return (
      !same.success &&
      same.code === 'invalid_request' &&
      !badScope.success &&
      badScope.code === 'invalid_request'
    )
  })

  rmSync(root, { recursive: true, force: true })
  console.log(`\nMemory IPC: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void main()
