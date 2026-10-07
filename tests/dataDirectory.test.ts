import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LibraryStorage } from '../electron/services/library-storage'
import { JsonAiHistoryRepository } from '../electron/services/ai/ai-history'
import { testBook } from './helpers/books'

test('saving a new directory keeps pending progress/history at the session root until restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-directories-'))
  const a = join(root, 'a'), b = join(root, 'b')
  mkdirSync(a); mkdirSync(b)
  const handlers = new Map<string, (...args: any[]) => any>()
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function (name: string, ...args: any[]) {
    if (name === 'electron') return { app: { getPath: () => root }, ipcMain: { handle: (channel: string, handler: any) => handlers.set(channel, handler) } }
    return originalLoad.call(this, name, ...args)
  }
  let library: LibraryStorage | null = null
  let history: JsonAiHistoryRepository | null = null
  try {
    const fileHandlers = require('../electron/ipc/fileHandlers')
    const { SettingsService } = require('../electron/services/settings-service')
    const settings = new SettingsService()
    await settings.load()
    fileHandlers.setCustomDataDir(a)
    fileHandlers.registerFileHandlers({ info() {}, warn() {}, error() {}, reloadFromDisk() {} }, settings, {})
    library = fileHandlers.getLibraryStorage()
    library!.saveSingleBook(testBook('session-a'))
    const target = new LibraryStorage(() => b)
    target.saveSingleBook(testBook('target-b'))
    const targetHistory = new JsonAiHistoryRepository(b)
    targetHistory.save('target-b', [{ role: 'user', content: 'B 已有历史' }]); targetHistory.flushSync()
    const bHistoryBefore = readFileSync(join(b, 'ai-history.json'), 'utf8')
    const bProgressBefore = readFileSync(join(b, 'progress.json'), 'utf8')
    history = new JsonAiHistoryRepository(fileHandlers.getDataDir)
    history.save('session-a', [{ role: 'user', content: 'A 待写历史' }])
    library!.mergeBooksProgress([{ id: 'session-a', progressPercent: 75 }])
    const result = await handlers.get('file:saveSettings')!(null, { dataDir: b })
    assert.equal(result.success, true)
    assert.equal(fileHandlers.getDataDir(), a, 'current session root must stay A')
    history.flushSync(); library!.flushProgressSync()
    assert.equal(new LibraryStorage(() => a).loadSingleBook('session-a')?.progressPercent, 75)
    assert.equal(new JsonAiHistoryRepository(a).load('session-a')[0]?.content, 'A 待写历史')
    assert.equal(readFileSync(join(b, 'ai-history.json'), 'utf8'), bHistoryBefore)
    assert.equal(readFileSync(join(b, 'progress.json'), 'utf8'), bProgressBefore)
    // 已结束 A 会话；新启动不携带旧实例的缓存或待写 timer。
    library = null; history = null
    const restartedSettings = new SettingsService()
    await restartedSettings.load()
    assert.equal(restartedSettings.get().dataDir, b)
    fileHandlers.setCustomDataDir(restartedSettings.get().dataDir)
    assert.equal(fileHandlers.getDataDir(), b)
    assert.equal(new JsonAiHistoryRepository(b).load('target-b')[0]?.content, 'B 已有历史')
  } finally {
    library?.flushProgressSync(); history?.flushSync()
    Module._load = originalLoad
    rmSync(root, { recursive: true, force: true })
  }
})
