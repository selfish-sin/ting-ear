import assert from 'node:assert/strict'
import { useBookmarkStore } from '../src/stores/bookmarkStore'

console.log('\nBookmark notes')

const originalWindow = (globalThis as Record<string, unknown>).window
let saved: unknown[] | null = null
let shouldFail = false

function installApi(): void {
  ;(globalThis as Record<string, unknown>).window = {
    api: {
      saveBookmarks: async (list: unknown[]) => {
        if (shouldFail) throw new Error('模拟写盘失败')
        saved = list
      },
      loadBookmarks: async () => saved ?? []
    }
  }
}

const baseNote = {
  bookId: 'book-1',
  bookTitle: '测试书',
  sentenceIndex: 12,
  chapterIndex: 1,
  chapterKey: '1:100:40',
  content: '第十二句所在的整句原文，用于定位与展示上下文。',
  quote: '所在的整句'
}

async function run(): Promise<void> {
  installApi()
  useBookmarkStore.setState({ bookmarks: [] })
  try {
    const first = await useBookmarkStore.getState().addNote(baseNote)
    assert.equal(first, 'added')
    const afterFirst = useBookmarkStore.getState().bookmarks
    assert.equal(afterFirst.length, 1)
    assert.equal(afterFirst[0].kind, 'note')
    assert.equal(afterFirst[0].quote, '所在的整句')
    assert.equal(afterFirst[0].note, '')
    assert.equal(afterFirst[0].chapterKey, '1:100:40')
    assert.equal((saved as unknown[] | null)?.length, 1)
    console.log('  ok saves a selection note with sentence and chapter anchors')

    const dup = await useBookmarkStore.getState().addNote({ ...baseNote, quote: '  所在的整句  ' })
    assert.equal(dup, 'duplicate')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 1)
    console.log('  ok dedupes the same trimmed quote on the same sentence')

    const second = await useBookmarkStore.getState().addNote({ ...baseNote, quote: '另一段选中文字' })
    assert.equal(second, 'added')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 2)
    console.log('  ok allows multiple notes on one sentence (unlike bookmarks)')

    const empty = await useBookmarkStore.getState().addNote({ ...baseNote, quote: '   ' })
    assert.equal(empty, 'failed')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 2)
    console.log('  ok rejects an empty quote')

    shouldFail = true
    const failed = await useBookmarkStore.getState().addNote({ ...baseNote, quote: '写盘会失败的片段' })
    assert.equal(failed, 'failed')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 2)
    console.log('  ok rolls the optimistic insert back when persistence fails')
  } finally {
    shouldFail = false
    ;(globalThis as Record<string, unknown>).window = originalWindow
    useBookmarkStore.setState({ bookmarks: [] })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
