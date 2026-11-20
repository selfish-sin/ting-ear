/**
 * 书签 / 片段笔记类型隔离：同一句的笔记不能被书签切换误删，也不能阻塞新增书签。
 * Run: npx tsx tests/bookmarkKind.test.ts
 */
import assert from 'node:assert/strict'
import { isBookmarkEntry, useBookmarkStore } from '../src/stores/bookmarkStore'

console.log('\nBookmark kind isolation')

const originalWindow = (globalThis as Record<string, unknown>).window
let saved: unknown[] | null = null

function installApi(): void {
  ;(globalThis as Record<string, unknown>).window = {
    api: {
      saveBookmarks: async (list: unknown[]) => {
        saved = list
      },
      loadBookmarks: async () => saved ?? []
    }
  }
}

const noteSeed = {
  bookId: 'book-1',
  bookTitle: '测试书',
  sentenceIndex: 12,
  chapterIndex: 1,
  content: '第十二句所在的整句原文。',
  quote: '所在的整句'
}

const bookmarkSeed = {
  bookId: 'book-1',
  bookTitle: '测试书',
  sentenceIndex: 12,
  chapterIndex: 1,
  content: '第十二句所在的整句原文。',
  note: ''
}

async function run(): Promise<void> {
  installApi()
  try {
    useBookmarkStore.setState({ bookmarks: [] })
    assert.equal(await useBookmarkStore.getState().addNote(noteSeed), 'added')
    const noteId = useBookmarkStore.getState().bookmarks[0].id

    // 同一句切换书签：必须新增书签，而不是把笔记当书签删掉
    assert.equal(await useBookmarkStore.getState().toggleBookmark(bookmarkSeed), 'added')
    let list = useBookmarkStore.getState().bookmarks
    assert.equal(list.length, 2)
    const note = list.find((b) => b.id === noteId)
    assert.ok(note, '笔记必须仍在')
    assert.equal(note?.kind, 'note')
    assert.equal(note?.quote, '所在的整句')
    assert.equal((saved as unknown[] | null)?.length, 2)
    console.log('  ok note on the same sentence survives adding a bookmark')

    // 再次切换：只删除书签，笔记原样保留
    assert.equal(await useBookmarkStore.getState().toggleBookmark(bookmarkSeed), 'removed')
    list = useBookmarkStore.getState().bookmarks
    assert.equal(list.length, 1)
    assert.equal(list[0].id, noteId)
    assert.equal(list[0].note, '')
    console.log('  ok toggling off removes only the bookmark')

    // 有笔记时新增书签不能被当成「已有书签」
    const added = await useBookmarkStore.getState().addBookmark(bookmarkSeed)
    assert.ok(added, '有笔记时仍应能新增书签')
    assert.equal(added?.kind, 'bookmark')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 2)
    console.log('  ok an existing note does not block a new bookmark')

    // 书签自身的句级去重仍然有效
    assert.equal(await useBookmarkStore.getState().addBookmark(bookmarkSeed), null)
    assert.equal(useBookmarkStore.getState().bookmarks.length, 2)
    console.log('  ok bookmarks still dedupe per sentence')

    // 旧记录没有 kind：按书签处理，切换时被删除，笔记不受影响
    useBookmarkStore.setState({
      bookmarks: [
        {
          id: 'legacy-bookmark',
          ...bookmarkSeed,
          createdAt: new Date().toISOString()
        },
        {
          id: 'kept-note',
          ...noteSeed,
          kind: 'note',
          note: '保留我',
          createdAt: new Date().toISOString()
        }
      ]
    })
    assert.equal(isBookmarkEntry(useBookmarkStore.getState().bookmarks[0]), true)
    assert.equal(await useBookmarkStore.getState().toggleBookmark(bookmarkSeed), 'removed')
    list = useBookmarkStore.getState().bookmarks
    assert.equal(list.length, 1)
    assert.equal(list[0].id, 'kept-note')
    assert.equal(list[0].note, '保留我')
    console.log('  ok legacy records without kind are still treated as bookmarks')

    // 多条笔记 + 书签反复切换，笔记正文与备注保持不变
    useBookmarkStore.setState({ bookmarks: [] })
    await useBookmarkStore.getState().addNote({ ...noteSeed, quote: '第一段选中' , note: '备注一' })
    await useBookmarkStore.getState().addNote({ ...noteSeed, quote: '第二段选中', note: '备注二' })
    for (let i = 0; i < 3; i += 1) {
      await useBookmarkStore.getState().toggleBookmark(bookmarkSeed)
    }
    const notes = useBookmarkStore.getState().bookmarks.filter((b) => b.kind === 'note')
    assert.equal(notes.length, 2)
    assert.deepEqual(
      notes.map((n) => [n.quote, n.note]),
      [
        ['第一段选中', '备注一'],
        ['第二段选中', '备注二']
      ]
    )
    console.log('  ok repeated bookmark toggles leave every note untouched')
  } finally {
    ;(globalThis as Record<string, unknown>).window = originalWindow
    useBookmarkStore.setState({ bookmarks: [] })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
