import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useBookStore } from '../src/stores/bookStore'
import { applyBookPatch } from '../electron/services/book-operations'
import { testBook } from './helpers/books'
import type { BookData, BookPatch } from '../src/global'

test('single-book edits use small patches and full-book cache stays bounded across switches/reload', async () => {
  const originalWindow = globalThis.window
  const disk = new Map(Array.from({ length: 5 }, (_, i) => { const book = testBook('cache-' + i); return [book.id, book] }))
  const loads: string[] = [], saves: BookData[] = [], patches: Array<{ id: string; patch: BookPatch }> = []
  Object.assign(globalThis, { window: { api: {
    loadShelf: async () => [...disk.values()].map(book => ({ ...book, sentenceCount: book.sentences.length, chapterCount: book.chapters.length })),
    loadBookData: async (id: string) => { loads.push(id); return structuredClone(disk.get(id) ?? null) },
    bookSave: async (book: BookData) => { saves.push(book); disk.set(book.id, structuredClone(book)); return { success: true } },
    bookPatch: async (id: string, patch: BookPatch) => { patches.push({ id, patch }); disk.set(id, applyBookPatch(disk.get(id)!, patch)); return { success: true } },
    saveProgress: async () => { throw new Error('whole-library IPC is forbidden') },
    saveProgressOnly: async () => ({ success: true })
  } } })
  try {
    useBookStore.setState({ currentBook: null, currentVersionId: null })
    await useBookStore.getState().loadBooks()
    assert.equal(await useBookStore.getState().renameBook('cache-4', '修改书名'), true)
    assert.equal(patches[0].patch.kind, 'rename-book')
    assert.ok(!JSON.stringify(patches[0]).includes('sentences'))
    for (const id of disk.keys()) {
      const book = await useBookStore.getState().loadFullBook(id)
      assert.ok(book)
      useBookStore.getState().setCurrentBook(book)
      assert.ok(useBookStore.getState().books.filter(b => b.sentences.length > 0).length <= 3)
    }
    const evicted = useBookStore.getState().books.find(b => b.id === 'cache-0')!
    assert.equal(evicted.sentences.length, 0)
    assert.equal(evicted.sentenceCount, 4)
    assert.equal(evicted.chapterCount, 2)
    const reloaded = await useBookStore.getState().loadFullBook('cache-0')
    assert.deepEqual(reloaded?.sentences, disk.get('cache-0')?.sentences)
    const before = loads.length
    assert.equal(await useBookStore.getState().loadFullBook('cache-0'), reloaded, 'cache hit must reuse reference')
    assert.equal(loads.length, before)
    const transient = { ...reloaded!, sentences: ['当前正在阅读的编辑版本内容与主本文本不同。'] }
    useBookStore.getState().setCurrentBook(transient)
    useBookStore.getState().setCurrentVersionId('record-a')
    await useBookStore.getState().loadFullBook('cache-0')
    assert.deepEqual(useBookStore.getState().currentBook?.sentences, transient.sentences)
    assert.equal(await useBookStore.getState().deleteEditRecord('cache-0', 'record-a'), true)
    assert.equal(patches.at(-1)?.patch.kind, 'delete-edit-record')
    assert.deepEqual(useBookStore.getState().currentBook?.sentences, transient.sentences)
    assert.equal(await useBookStore.getState().updateBookAndPersist({ ...reloaded!, author: '新作者' }), true)
    assert.equal(saves.length, 1)
    assert.equal(saves[0].id, 'cache-0')
  } finally {
    Object.assign(globalThis, { window: originalWindow })
    useBookStore.setState({ books: [], currentBook: null, sentences: [], chapters: [], currentVersionId: null })
  }
})

test('opening a fourth book waits for protected saves and failure cannot overwrite another book', async () => {
  const originalWindow = globalThis.window
  const disk = new Map(Array.from({ length: 4 }, (_, i) => { const book = testBook('pending-' + i); return [book.id, book] }))
  const releases: Array<(result: { success: boolean; error?: string }) => void> = []
  const loads: string[] = []
  Object.assign(globalThis, { window: { api: {
    loadShelf: async () => [...disk.values()].map(book => ({ ...book, sentenceCount: 4, chapterCount: 2 })),
    loadBookData: async (id: string) => { loads.push(id); return structuredClone(disk.get(id) ?? null) },
    bookSave: async () => new Promise(resolve => releases.push(resolve)),
    bookPatch: async () => ({ success: true }),
    saveProgressOnly: async () => ({ success: true }),
    saveProgress: async () => { throw new Error('whole-library IPC is forbidden') }
  } } })
  try {
    await useBookStore.getState().loadBooks()
    for (const id of ['pending-0', 'pending-1', 'pending-2']) await useBookStore.getState().loadFullBook(id)
    useBookStore.getState().setCurrentBook(useBookStore.getState().books[0])
    const saves = ['pending-1', 'pending-2'].map(id => useBookStore.getState().updateBookAndPersist({ ...useBookStore.getState().books.find(b => b.id === id)!, title: '待写 ' + id }))
    await new Promise(resolve => setTimeout(resolve, 0))
    const opening = useBookStore.getState().loadFullBook('pending-3')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(!loads.includes('pending-3'), 'cannot load fourth while all possible evictions are pending')
    releases[0]({ success: false, error: '测试写入失败' })
    assert.equal(await saves[0], false)
    assert.ok(await opening)
    releases[1]({ success: true })
    assert.equal(await saves[1], true)
    assert.equal(useBookStore.getState().books.find(b => b.id === 'pending-2')?.title, '待写 pending-2')
    assert.ok(useBookStore.getState().books.filter(b => b.sentences.length).length <= 3)
  } finally {
    for (const release of releases) release({ success: true })
    Object.assign(globalThis, { window: originalWindow })
    useBookStore.setState({ books: [], currentBook: null, sentences: [], chapters: [], currentVersionId: null })
  }
})

test('failed metadata patch restores title while preserving progress written during IPC', async () => {
  const originalWindow = globalThis.window
  const book = testBook('patch-progress')
  let release!: (result: { success: boolean; error: string }) => void
  Object.assign(globalThis, { window: { api: {
    loadShelf: async () => [],
    bookPatch: async () => new Promise(resolve => { release = resolve }),
    saveProgressOnly: async () => ({ success: true })
  } } })
  try {
    await useBookStore.getState().loadBooks()
    useBookStore.getState().setBooks([book])
    const saving = useBookStore.getState().renameBook(book.id, '未保存标题')
    await new Promise(resolve => setTimeout(resolve, 0))
    useBookStore.getState().updateBookProgress(book.id, {
      currentSentenceIndex: 2, currentChapterIndex: 1, progressPercent: 50, lastReadAt: '2026-10-07'
    })
    release({ success: false, error: '预期 patch 失败' })
    assert.equal(await saving, false)
    const restored = useBookStore.getState().books[0]
    assert.equal(restored.title, book.title)
    assert.equal(restored.currentSentenceIndex, 2)
  } finally {
    // Flush the progress debounce while the test API still exists.
    await useBookStore.getState().flushPersist()
    Object.assign(globalThis, { window: originalWindow })
    useBookStore.setState({ books: [], currentBook: null })
  }
})
