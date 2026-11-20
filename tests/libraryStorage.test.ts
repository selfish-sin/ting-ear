import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { LibraryStorage, bookContentFingerprint } from '../electron/services/library-storage'
import { useBookStore } from '../src/stores/bookStore'
import { applyBookPatch } from '../src/utils/bookPatches'
import { testBook } from './helpers/books'

test('older asynchronous progress writes cannot overwrite a newer synchronous flush', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-progress-race-'))
  const storage = new LibraryStorage(() => root)
  const fs = createRequire(import.meta.url)('fs/promises')
  const originalWrite = fs.writeFile
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let entered!: () => void
  const writing = new Promise<void>(resolve => { entered = resolve })
  fs.writeFile = async (...args: unknown[]) => { entered(); await gate; return originalWrite(...args) }
  try {
    storage.saveSingleBook(testBook('progress-race'))
    storage.mergeBooksProgress([{ id: 'progress-race', progressPercent: 30 }])
    const oldFlush = storage.flushProgress()
    await writing
    storage.mergeBooksProgress([{ id: 'progress-race', progressPercent: 80 }])
    storage.flushProgressSync()
    release()
    await oldFlush
    assert.equal(new LibraryStorage(() => root).loadShelf()[0].progressPercent, 80)
    assert.ok(existsSync(join(root, 'progress.json.bak')))
  } finally {
    release(); fs.writeFile = originalWrite
    storage.flushProgressSync()
    rmSync(root, { recursive: true, force: true })
  }
})

function temporaryLibrary(run: (storage: LibraryStorage, root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'tingear-storage-'))
  try { run(new LibraryStorage(() => root), root) } finally { rmSync(root, { recursive: true, force: true }) }
}

test('metadata edits and record deletion survive reopening without changing ingest identity', () => temporaryLibrary((storage, root) => {
  const book = testBook()
  storage.saveSingleBook(book)
  const edited = { ...book, chapters: book.chapters.map(c => ({ ...c, title: '新标题', customTitle: '新标题', originalTitle: c.title })), editHistory: [] }
  assert.equal(bookContentFingerprint(edited), bookContentFingerprint(book))
  storage.saveLibrary([edited])
  const reopened = new LibraryStorage(() => root).loadSingleBook(book.id)!
  assert.equal(reopened.chapters[0].title, '新标题')
  assert.equal(reopened.chapters[0].customTitle, '新标题')
  assert.deepEqual(reopened.editHistory ?? [], [])
  assert.deepEqual(reopened.sentences, book.sentences)
  assert.ok(existsSync(join(root, 'library/books', book.id + '.json.bak')))
}))

test('partial merge and stubs preserve absent books, complete text and progress', () => temporaryLibrary((storage, root) => {
  const a = testBook(), b = testBook('book-b')
  storage.saveLibrary([a, b])
  storage.saveLibrary([{ ...a, title: 'A 改名' }])
  assert.equal(new LibraryStorage(() => root).loadShelf().length, 2)
  assert.equal(new LibraryStorage(() => root).loadSingleBook(b.id)?.progressPercent, 25)
  storage.saveLibrary([{ ...a, sentences: [], chapters: [], editHistory: [] }])
  assert.equal(storage.loadSingleBook(a.id)?.sentences.length, 4)
  assert.equal(storage.loadSingleBook(a.id)?.title, 'A 改名', 'stub cannot revert indexed metadata')
  assert.equal(storage.loadSingleBook(a.id)?.editHistory?.length, 1)
}))

test('invalid collections are rejected before any file changes, even on trusted save', () => temporaryLibrary((storage, root) => {
  const a = testBook()
  storage.saveSingleBook(a)
  const before = readFileSync(join(root, 'library/books/book-a.json'), 'utf8')
  for (const trusted of [false, true]) {
    for (const bad of [[{ ...a, title: 'changed' }, a], [{ ...a, title: 'changed' }, { id: '../escape', sentences: [] }], [{ ...a, title: 'changed' }, null], [{ ...a, sentences: [123] }]]) {
      assert.throws(() => storage.saveLibrary(bad as never, trusted), /无效|重复|非法/)
      assert.equal(readFileSync(join(root, 'library/books/book-a.json'), 'utf8'), before)
      assert.equal(storage.loadShelf().length, 1)
    }
  }
}))

test('corrupt existing index is reported without overwriting book data', () => temporaryLibrary((storage, root) => {
  const a = testBook()
  storage.saveSingleBook(a)
  const indexPath = join(root, 'library/index.json')
  writeFileSync(indexPath, '{broken')
  assert.throws(() => storage.saveLibrary([{ ...a, title: 'changed' }]), /损坏|读取/)
  assert.equal(readFileSync(indexPath, 'utf8'), '{broken')
}))

test('progress-only changes do not rewrite book content', () => temporaryLibrary((storage, root) => {
  const a = testBook()
  storage.saveSingleBook(a)
  const before = readFileSync(join(root, 'library/books/book-a.json'), 'utf8')
  const result = storage.saveLibrary([{ ...a, currentSentenceIndex: 2, progressPercent: 50, lastReadAt: '2026-02-01T00:00:00Z', isCompleted: true }])
  assert.equal(result.writtenBooks, 0)
  assert.equal(readFileSync(join(root, 'library/books/book-a.json'), 'utf8'), before)
  assert.equal(new LibraryStorage(() => root).loadSingleBook(a.id)?.progressPercent, 50)
}))

test('backup write failure reports an error and keeps the previous book readable', () => temporaryLibrary((storage, root) => {
  const a = testBook()
  storage.saveSingleBook(a)
  mkdirSync(join(root, 'library/books/book-a.json.bak'))
  assert.throws(() => storage.saveLibrary([{ ...a, title: 'cannot save' }]))
  assert.equal(new LibraryStorage(() => root).loadSingleBook(a.id)?.title, a.title)
}))

test('resetCaches drops in-memory progress so cleared data cannot resurrect', () => temporaryLibrary((storage, root) => {
  storage.saveSingleBook(testBook())
  assert.ok(Object.keys(storage.loadProgressMap()).length > 0)
  // 外部「删除全部」把 progress.json 清成 {}
  writeFileSync(join(root, 'progress.json'), '{}')
  storage.resetCaches()
  assert.deepEqual(storage.loadProgressMap(), {})
  storage.flushProgressSync()
  assert.equal(readFileSync(join(root, 'progress.json'), 'utf8'), '{}')
}))

test('real store save bridge persists batch chapter titles across restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-store-disk-'))
  const originalWindow = globalThis.window
  const storage = new LibraryStorage(() => root)
  try {
    const book = testBook()
    storage.saveSingleBook(book)
    Object.assign(globalThis, { window: { api: {
      loadShelf: async () => storage.loadShelf(),
      bookSave: async (book: never) => { storage.saveSingleBook(book); return { success: true } },
      bookPatch: async (id: string, patch: never) => { storage.saveSingleBook(applyBookPatch(storage.loadSingleBook(id)!, patch)); return { success: true } }
    } } })
    await useBookStore.getState().loadBooks()
    useBookStore.getState().setBooks([book])
    assert.equal(await useBookStore.getState().renameChaptersBatch(book.id, new Map([[0, '启程']])), true)
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.chapters[0].title, '启程')
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.structure?.[0].title, '启程')
    const renamed = useBookStore.getState().books[0]
    assert.equal(await useBookStore.getState().updateBookAndPersist({ ...renamed, editHistory: [] }), true)
    assert.equal(new LibraryStorage(() => root).loadSingleBook(book.id)?.editHistory?.length ?? 0, 0)
  } finally {
    Object.assign(globalThis, { window: originalWindow })
    useBookStore.setState({ books: [], currentBook: null, sentences: [], chapters: [] })
    rmSync(root, { recursive: true, force: true })
  }
})
