import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WikiSyncStore } from '../electron/services/wiki/wiki-sync-store'

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'tingear-wiki-sync-'))
  const store = new WikiSyncStore(() => dir, () => undefined)
  return {
    dir,
    store,
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}

test('空账本与原子写入后可重新读取', async (t) => {
  const { store, cleanup } = makeStore()
  t.after(cleanup)
  const empty = store.load('D:/wiki')
  assert.deepEqual(empty.file.books, {})

  await store.update('D:/wiki', (file) => {
    file.books['b1'] = {
      bookId: 'b1',
      bookTitle: '书',
      projectRoot: 'D:/wiki',
      exportedAt: '2026-11-20T00:00:00.000Z',
      chapters: {}
    }
  })
  const reloaded = store.load('D:/wiki')
  assert.equal(reloaded.file.books['b1'].bookTitle, '书')
  assert.equal(reloaded.file.projectRoot, 'D:/wiki')
})

test('损坏账本会隔离为 .bak 并以空账本继续', (t) => {
  const { dir, store, cleanup } = makeStore()
  t.after(cleanup)
  writeFileSync(store.getPath(), '{not json', 'utf-8')
  const loaded = store.load('D:/wiki')
  assert.deepEqual(loaded.file.books, {})
  assert.ok(loaded.warning)
  const backups = readdirSync(dir).filter((name) => name.includes('.corrupt-'))
  assert.equal(backups.length, 1)
})

test('未来版本只读，不覆盖原文件', async (t) => {
  const { store, cleanup } = makeStore()
  t.after(cleanup)
  const payload = JSON.stringify({ schemaVersion: 2, projectRoot: 'D:/wiki', books: { keep: true } })
  writeFileSync(store.getPath(), payload, 'utf-8')
  const loaded = store.load('D:/wiki')
  assert.equal(loaded.readOnly, true)
  const result = await store.update('D:/wiki', (file) => {
    file.books.b1 = { bookId: 'b1' } as never
  })
  assert.equal(result.readOnly, true)
  assert.equal(JSON.parse(readFileSync(store.getPath(), 'utf-8')).schemaVersion, 2)
})

test('并发更新串行执行，不丢记录', async (t) => {
  const { store, cleanup } = makeStore()
  t.after(cleanup)
  await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      store.update('D:/wiki', (file) => {
        file.books[`b${index}`] = {
          bookId: `b${index}`,
          bookTitle: `书${index}`,
          projectRoot: 'D:/wiki',
          exportedAt: '2026-11-20T00:00:00.000Z',
          chapters: {}
        }
      })
    )
  )
  const loaded = store.load('D:/wiki')
  assert.equal(Object.keys(loaded.file.books).length, 8)
  assert.ok(existsSync(store.getPath()))
})
