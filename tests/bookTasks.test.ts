import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { LibraryStorage } from '../electron/services/library-storage'
import { testBook } from './helpers/books'

test('real worker supports ordered read/save/patch, rejects invalid updates and survives worker exit', async () => {
  const { BookTaskService } = await import('../electron/services/book-task-service')
  const root = mkdtempSync(join(tmpdir(), 'tingear-book-tasks-'))
  let service: InstanceType<typeof BookTaskService> | undefined
  try {
    const workerPath = join(root, 'worker.cjs')
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs' })
    const storage = new LibraryStorage(() => root)
    service = new BookTaskService(storage, root, { workerPath: process.env.TINGEAR_TEST_WORKER_PATH || workerPath })
    const book = testBook()
    await service.save(book)
    await Promise.all([
      service.patch(book.id, { kind: 'rename-book', title: '新书名' }),
      service.patch(book.id, { kind: 'chapter-titles', titles: [{ index: 0, title: '新章名' }] }),
      service.patch(book.id, { kind: 'delete-edit-record', recordId: 'record-a' })
    ])
    const loaded = await service.load(book.id)
    assert.equal(loaded?.title, '新书名')
    assert.equal(loaded?.chapters[0].title, '新章名')
    assert.equal(loaded?.structure?.[0].title, '新章名')
    assert.equal(loaded?.editHistory?.length ?? 0, 0)
    assert.deepEqual(loaded?.sentences, book.sentences)
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.chapters[0].title, '新章名')
    await assert.rejects(service.patch(book.id, { kind: 'chapter-titles', titles: [{ index: 99, title: '越界' }] }), /章节|越界/)
    await assert.rejects(service.patch(book.id, { kind: 'chapter-titles', titles: [{ index: 0, title: '甲' }, { index: 0, title: '乙' }] }), /重复/)
    await assert.rejects(service.save({ ...book, id: '../escape' }), /非法/)
    assert.equal(await service.load('missing-book'), null)
    const lastWrite = service.patch(book.id, { kind: 'chapter-titles', titles: [{ index: 1, title: '收尾' }] })
    storage.mergeBooksProgress([{ id: book.id, progressPercent: 99 }])
    await service.close()
    await lastWrite
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.chapters[1].title, '收尾', 'close drains accepted writes')
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.progressPercent, 99, 'worker does not restore stale progress')
    await assert.rejects(service.load(book.id), /退出/)
    service = undefined
    writeFileSync(workerPath, 'process.exit(7)')
    const crashing = new BookTaskService(storage, root, { workerPath })
    service = crashing
    await assert.rejects(crashing.load(book.id), /退出|worker|线程/)
    // 崩溃后下一个请求可创建新线程，不能同步读取假装成功。
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs' })
    assert.equal((await crashing.load(book.id))?.title, '新书名')
  } finally {
    await service?.close()
    rmSync(root, { recursive: true, force: true })
  }
})
