/**
 * 持久化契约：主进程用返回值表达失败，渲染层必须据此回滚并报错，不能「假成功」。
 * Run: npx tsx tests/persistContract.test.ts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Bookmark } from '../src/global'
import {
  getBookmarksFilePath,
  loadBookmarksFrom,
  persistBookmarksTo
} from '../electron/services/bookmark-file'
import { useBookmarkStore } from '../src/stores/bookmarkStore'
import { useSettingsStore } from '../src/stores/settingsStore'

console.log('\nPersistence contract')

const originalWindow = (globalThis as Record<string, unknown>).window

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  return {
    id: 'bm-1',
    bookId: 'book-1',
    bookTitle: '测试书',
    sentenceIndex: 3,
    chapterIndex: 0,
    content: '第三句原文。',
    note: '',
    kind: 'bookmark',
    createdAt: new Date().toISOString(),
    ...overrides
  }
}

const noteSeed = {
  bookId: 'book-1',
  bookTitle: '测试书',
  sentenceIndex: 3,
  chapterIndex: 0,
  content: '第三句原文。',
  quote: '第三句'
}

const bookmarkSeed = {
  bookId: 'book-1',
  bookTitle: '测试书',
  sentenceIndex: 3,
  chapterIndex: 0,
  content: '第三句原文。',
  note: ''
}

async function run(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'tingear-persist-'))
  try {
    // === 真实文件层：成功路径 ===
    const list = [makeBookmark()]
    assert.deepEqual(persistBookmarksTo(dir, list), { success: true })
    assert.deepEqual(loadBookmarksFrom(dir), list)
    console.log('  ok real file layer round-trips bookmarks')

    // === 真实文件层：写盘失败必须返回 success:false，且原文件不被破坏 ===
    const tmpPath = `${getBookmarksFilePath(dir)}.tmp`
    rmSync(tmpPath, { force: true })
    mkdirSync(tmpPath, { recursive: true })
    const failed = persistBookmarksTo(dir, [makeBookmark({ id: 'bm-2' })])
    assert.equal(failed.success, false)
    assert.ok(failed.error && failed.error.length > 0, '必须带失败原因')
    assert.deepEqual(loadBookmarksFrom(dir), list, '失败时不能覆盖已有内容')
    rmSync(tmpPath, { recursive: true, force: true })
    console.log('  ok a blocked write returns success:false and keeps the old file')

    // === 损坏文件按空列表处理，不抛 ===
    writeFileSync(getBookmarksFilePath(dir), '{ not json', 'utf-8')
    assert.deepEqual(loadBookmarksFrom(dir), [])
    console.log('  ok corrupted bookmarks.json loads as an empty list')

    // === 渲染层：handler 返回 success:false 时不能再报成功 ===
    let saveResult: { success: boolean; error?: string } | void = {
      success: false,
      error: '磁盘只读'
    }
    ;(globalThis as Record<string, unknown>).window = {
      api: {
        saveBookmarks: async () => saveResult,
        loadBookmarks: async () => []
      }
    }

    useBookmarkStore.setState({ bookmarks: [] })
    assert.equal(await useBookmarkStore.getState().addNote(noteSeed), 'failed')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 0, '失败必须回滚')
    console.log('  ok addNote reports failed and rolls back when the handler returns success:false')

    await assert.rejects(
      () => useBookmarkStore.getState().addBookmark(bookmarkSeed),
      /磁盘只读/
    )
    assert.equal(useBookmarkStore.getState().bookmarks.length, 0)
    console.log('  ok addBookmark throws and rolls back instead of reporting added')

    assert.equal(await useBookmarkStore.getState().toggleBookmark(bookmarkSeed), 'failed')
    assert.equal(useBookmarkStore.getState().bookmarks.length, 0)
    console.log('  ok toggleBookmark returns failed when the write fails')

    // 已有记录时删除失败：记录必须回到列表里
    useBookmarkStore.setState({ bookmarks: [makeBookmark({ note: '要保留我' })] })
    await assert.rejects(() => useBookmarkStore.getState().deleteBookmark('bm-1'))
    assert.equal(useBookmarkStore.getState().bookmarks.length, 1)
    assert.equal(useBookmarkStore.getState().bookmarks[0].note, '要保留我')
    console.log('  ok deleteBookmark rolls back and throws on a failed write')

    // 抛异常路径（旧式 handler）同样算失败
    ;(globalThis as Record<string, unknown>).window = {
      api: {
        saveBookmarks: async () => {
          throw new Error('EPERM')
        },
        loadBookmarks: async () => []
      }
    }
    useBookmarkStore.setState({ bookmarks: [] })
    assert.equal(await useBookmarkStore.getState().addNote(noteSeed), 'failed')
    console.log('  ok a throwing handler is still treated as failure')

    // === 设置：handler 返回 success:false 时必须一并回传失败 ===
    saveResult = { success: false, error: '设置目录不可写' }
    ;(globalThis as Record<string, unknown>).window = {
      api: {
        saveSettings: async () => saveResult
      }
    }
    const settingsFailed = await useSettingsStore.getState().saveSettings()
    assert.equal(settingsFailed.success, false)
    assert.equal(settingsFailed.error, '设置目录不可写')
    const viaSetSettings = await useSettingsStore.getState().setSettings({})
    assert.equal(viaSetSettings.success, false)
    console.log('  ok settings save surfaces handler failures to the caller')

    saveResult = { success: true }
    const settingsOk = await useSettingsStore.getState().saveSettings()
    assert.equal(settingsOk.success, true)
    console.log('  ok settings save reports success only on a successful handler result')

    // 原文件仍是可读 JSON（上面损坏测试写入的坏文件已被本轮成功写覆盖或保持）
    assert.doesNotThrow(() => readFileSync(getBookmarksFilePath(dir), 'utf-8'))
  } finally {
    ;(globalThis as Record<string, unknown>).window = originalWindow
    useBookmarkStore.setState({ bookmarks: [] })
    rmSync(dir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
