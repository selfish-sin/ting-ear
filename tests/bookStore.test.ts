import assert from 'node:assert/strict'
import { useBookStore } from '../src/stores/bookStore'
import { usePlayerStore } from '../src/stores/playerStore'
import type { BookData } from '../src/global'

console.log('\nBook store')

const initialMode = useBookStore.getState().readerMode

try {
  useBookStore.getState().setReaderMode('listening')
  assert.equal(useBookStore.getState().readerMode, 'listening')
  console.log('  ok switches reader mode')
} finally {
  useBookStore.setState({ readerMode: initialMode })
}

const book: BookData = {
  id: 'reader-mode-book',
  title: '阅读模式测试',
  author: '测试作者',
  filePath: 'reader-mode.md',
  format: 'md',
  sentences: ['第一句有足够的内容用于测试阅读模式切换。', '第二句继续保持当前播放位置。'],
  chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 2 }],
  currentChapterIndex: 0,
  currentSentenceIndex: 0,
  progressPercent: 0,
  isCompleted: false,
  addedAt: '2026-07-25T00:00:00.000Z',
  lastReadAt: '2026-07-25T00:00:00.000Z'
}

useBookStore.setState({ readerMode: 'listening' })
usePlayerStore.setState({ playState: 'playing', currentSentenceIndex: 1 })

try {
  useBookStore.getState().setCurrentBook(book)
  assert.equal(useBookStore.getState().readerMode, 'ai-reading')
  assert.equal(usePlayerStore.getState().playState, 'playing')
  assert.equal(usePlayerStore.getState().currentSentenceIndex, 1)
  console.log('  ok opens each book in AI reading mode without resetting playback')
} finally {
  useBookStore.setState({ currentBook: null, sentences: [], chapters: [], readerMode: initialMode })
  usePlayerStore.getState().reset()
}

// ── renameChaptersBatch（AI 章节名批量落库）────────────────

void (async () => {
  const globalRef = globalThis as { window?: unknown }
  const originalWindow = globalRef.window
  let saveProgressCalls = 0
  try {
    // stub IPC：loadShelf 置 hydrated（persistBooks 前置条件），saveProgress 计数
    globalRef.window = {
      api: {
        loadShelf: async () => [],
        bookPatch: async () => {
          saveProgressCalls++
          return { success: true }
        }
      }
    }
    await useBookStore.getState().loadBooks()

    const batchBook: BookData = {
      id: 'batch-rename-book',
      title: '批量改名测试',
      author: '测试作者',
      filePath: 'batch.md',
      format: 'md',
      sentences: Array.from({ length: 6 }, (_, i) => `第${i + 1}章测试句子内容，足够长以通过分句校验。`),
      chapters: [
        { title: '第一章 起点', startIndex: 0, sentenceCount: 2 },
        { title: '未命名', startIndex: 2, sentenceCount: 2 },
        { title: '巨章（第二部分）', startIndex: 4, sentenceCount: 2 }
      ],
      structure: [
        { title: '第一章 起点', level: 1, blocks: [], sentenceRange: [0, 2] },
        { title: '未命名', level: 1, blocks: [], sentenceRange: [2, 4] },
        { title: '巨章（第二部分）', level: 1, blocks: [], sentenceRange: [4, 6] }
      ],
      currentChapterIndex: 0,
      currentSentenceIndex: 0,
      progressPercent: 0,
      isCompleted: false,
      addedAt: '2026-09-13T00:00:00.000Z',
      lastReadAt: '2026-09-13T00:00:00.000Z'
    }
    useBookStore.getState().setBooks([batchBook])
    useBookStore.getState().setCurrentBook(batchBook)

    const ok = await useBookStore
      .getState()
      .renameChaptersBatch('batch-rename-book', new Map([[1, '少年启程'], [2, '荒野求生'], [99, '越界']]))
    assert.equal(ok, true, 'batch rename should succeed')
    assert.equal(saveProgressCalls, 1, 'batch must persist exactly once')

    const updated = useBookStore.getState().books.find((b) => b.id === 'batch-rename-book')
    assert.ok(updated)
    assert.equal(updated.chapters[0].title, '第一章 起点', 'chapter 0 untouched')
    assert.equal(updated.chapters[1].title, '少年启程')
    assert.equal(updated.chapters[1].customTitle, '少年启程')
    assert.equal(updated.chapters[1].originalTitle, '未命名', 'originalTitle preserved for rollback')
    assert.equal(updated.chapters[2].title, '荒野求生')
    assert.equal(updated.chapters[2].originalTitle, '巨章（第二部分）')
    assert.equal(updated.structure?.[1].title, '少年启程', 'structure title synced')
    assert.equal(updated.structure?.[2].title, '荒野求生')

    // currentBook 同步（阅读页立即看到新标题）
    const current = useBookStore.getState().currentBook
    assert.equal(current?.chapters[1].title, '少年启程')

    // 全部无效 → false 且数据不变
    const before = useBookStore.getState().books.find((b) => b.id === 'batch-rename-book')
    const none = await useBookStore
      .getState()
      .renameChaptersBatch('batch-rename-book', new Map([[99, '越界'], [1, '   ']]))
    assert.equal(none, false, 'all-invalid batch returns false')
    const after = useBookStore.getState().books.find((b) => b.id === 'batch-rename-book')
    assert.equal(after?.chapters[1].title, before?.chapters[1].title, 'invalid batch changes nothing')

    console.log('  ok renameChaptersBatch applies map with one persist')
    console.log('  ok renameChaptersBatch skips invalid entries atomically')
    globalRef.window = {
      api: {
        deleteBook: async () => ({ success: false, error: '模拟磁盘失败' })
      }
    }
    const removed = await useBookStore.getState().removeBook(batchBook.id)
    assert.equal(removed, false)
    assert.ok(useBookStore.getState().books.some((item) => item.id === batchBook.id),
      'failed deletion must retain the shelf entry')
    assert.equal(useBookStore.getState().currentBook?.id, batchBook.id,
      'failed deletion must retain the reading session')
    let deleteCalls = 0
    globalRef.window = {
      api: {
        deleteBook: async () => {
          deleteCalls += 1
          return { success: true, warning: '书级记忆清理失败' }
        }
      }
    }
    const warnings: string[] = []
    assert.equal(await useBookStore.getState().removeBook(batchBook.id, (message) => warnings.push(message)), true)
    assert.equal(deleteCalls, 1)
    assert.equal(useBookStore.getState().books.length, 0)
    assert.deepEqual(warnings, ['书级记忆清理失败'])
    console.log('  ok book deletion retains failed entries and calls persistence once on success')
    console.log('Book store result: 5 passed')
  } catch (error) {
    console.error('Book store batch rename FAIL:', error)
    process.exitCode = 1
  } finally {
    globalRef.window = originalWindow
    useBookStore.setState({
      books: [],
      currentBook: null,
      sentences: [],
      chapters: [],
      sentenceRange: null,
      currentVersionId: null,
      readerMode: 'ai-reading'
    })
  }
})()
