/**
 * 删书 / 删除全部 的清理闭环（真实 handler + 真实临时目录）：
 * 1) 删书必须同时删 vectors/<bookId>.json（否则全库问答仍能召回已删书正文）
 * 2) 删除全部必须丢掉主进程内存缓存（AI 历史、进度），否则下次写盘把已删数据写回
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testBook } from './helpers/books'

test('deleting a book drops its vectors and clearing all data drops in-memory caches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-cleanup-'))
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function (name: string, ...args: unknown[]) {
    if (name === 'electron') {
      return {
        app: { getPath: () => root },
        ipcMain: { handle: (channel: string, handler: (...a: unknown[]) => unknown) => handlers.set(channel, handler) }
      }
    }
    return originalLoad.call(this, name, ...args)
  }
  try {
    const fileHandlers = require('../electron/ipc/fileHandlers')
    const { saveVectors, hasVectors } = require('../electron/services/ai/vector-store')
    const { JsonAiHistoryRepository } = require('../electron/services/ai/ai-history')

    fileHandlers.setCustomDataDir(root)
    const logStub = { info() {}, warn() {}, error() {}, reloadFromDisk() {}, clearLogs() {} }
    const settingsStub = {
      get: () => ({ ai: {}, dataDir: root, dataDirHistory: [] }),
      save: async () => ({}),
      exportBundle: () => ({ version: 1, exportedAt: '', settings: {} }),
      importBundle: async () => ({ success: true })
    }
    fileHandlers.registerFileHandlers(logStub, settingsStub, {})

    const library = fileHandlers.getLibraryStorage()
    library.saveSingleBook(testBook('book-a'))
    await saveVectors(() => root, {
      bookId: 'book-a',
      model: 'embed-test',
      dimension: 3,
      createdAt: '2026-11-21T00:00:00.000Z',
      chunks: []
    })
    assert.equal(hasVectors(() => root, 'book-a'), true)

    const deleted = (await handlers.get('file:deleteBook')!(null, 'book-a')) as {
      success: boolean
      warning?: string
    }
    assert.equal(deleted.success, true)
    assert.equal(library.loadShelf().length, 0)
    assert.equal(hasVectors(() => root, 'book-a'), false, '删书必须删本地向量库')

    // 再建一本 + 一段 AI 历史 + 一条进度，验证「删除全部」同时清文件与内存缓存
    library.saveSingleBook(testBook('book-b'))
    const history = new JsonAiHistoryRepository(() => root)
    history.save('book-b', [{ role: 'user', content: '旧会话' }])
    history.flushSync()
    assert.equal(history.load('book-b').length, 1)
    library.mergeBooksProgress([{ id: 'book-b', progressPercent: 66 }])

    const cleared = (await handlers.get('data:clearCache')!(null, 'all')) as { success: boolean }
    assert.equal(cleared.success, true)
    assert.equal(existsSync(join(root, 'ai-history.json')), false)
    assert.equal(history.load('book-b').length, 0, '清空后不得从内存缓存读回旧会话')
    history.flushSync()
    // 允许重新落一个空文件（load 会把 {} 放回缓存），但绝不能带旧会话
    if (existsSync(join(root, 'ai-history.json'))) {
      const onDisk = JSON.parse(readFileSync(join(root, 'ai-history.json'), 'utf-8'))
      assert.deepEqual(onDisk, {}, '不得把旧会话写回磁盘')
    }
    assert.equal(library.loadProgressMap()['book-b'], undefined, '已清理的进度不得留在缓存')
    library.flushProgressSync()
    assert.equal(library.loadProgressMap()['book-b'], undefined, 'flush 不得写回已清理的进度')
  } finally {
    Module._load = originalLoad
    rmSync(root, { recursive: true, force: true })
  }
})
