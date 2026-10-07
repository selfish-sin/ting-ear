import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { LibraryStorage } from '../electron/services/library-storage'
import { BookTaskService } from '../electron/services/book-task-service'
import { splitSentences } from '../electron/services/parsers/textPreprocessor'
import { stripProofreadMarkup } from '../electron/utils/proofreadText'
import { testBook } from './helpers/books'

process.env.NODE_PATH = resolve('node_modules')

test('proofread IPC reads the latest book after the picker and serializes import with metadata writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-proofread-worker-'))
  const workerPath = join(root, 'worker.cjs')
  const storage = new LibraryStorage(() => root)
  const book = testBook()
  storage.saveSingleBook(book)
  const bookPath = join(root, 'library/books', book.id + '.json')
  const service = new BookTaskService(storage, root, { workerPath })
  const handlers = new Map<string, (...args: any[]) => Promise<any>>()
  let resolvePicker: ((result: any) => void) | undefined
  let focused = true
  const importPath = join(root, '校对.md'), exportPath = join(root, '导出.txt')
  const corrected = '<a id="first"></a>这是经过外部校对后的第一句，包含足够多的中文正文来保持完整的朗读单元。\n这是经过外部校对后的第二句，必须替换当前正文而保留用户刚刚修改的标题。'
  writeFileSync(importPath, corrected)
  const require = createRequire(import.meta.url), Module = require('node:module')
  const originalLoad = Module._load
  Module._load = function(name: string, ...args: any[]) {
    if (name === 'electron') return {
      ipcMain: { handle: (channel: string, handler: any) => handlers.set(channel, handler) },
      BrowserWindow: { getFocusedWindow: () => focused ? {} : null }, app: { getPath: () => root },
      dialog: {
        showOpenDialog: () => new Promise(resolve => { resolvePicker = resolve }),
        showSaveDialog: async () => ({ canceled: false, filePath: exportPath })
      }
    }
    return originalLoad.call(this, name, ...args)
  }
  try {
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
    // A proofread handler must never parse/normalize/save full books on the main thread.
    storage.loadSingleBook = () => { throw new Error('synchronous full load is forbidden') }
    storage.saveSingleBook = () => { throw new Error('synchronous full save is forbidden') }
    require('../electron/ipc/proofreadHandlers').registerProofreadHandlers({ libraryStorage: storage, bookTasks: service, logService: { info() {}, error() {} } })
    const pendingImport = handlers.get('file:importProofread')!(null, book.id)
    if (!resolvePicker) {
      const early = await pendingImport
      assert.equal(early.success, true, `handler must reach the picker without a full read: ${early.error}`)
    }
    const latest = { ...book, sentences: book.sentences.map(s => s.replace('测试', '刚编辑')) }
    await service.save(latest)
    await service.patch(book.id, { kind: 'chapter-titles', titles: [{ index: 0, title: '刚改章名' }] })
    storage.mergeBooksProgress([{ id: book.id, currentSentenceIndex: 3, progressPercent: 75 }])
    resolvePicker!({ canceled: false, filePaths: [importPath] })
    const nextPatch = service.patch(book.id, { kind: 'rename-book', title: '新书名' })
    const result = await pendingImport
    assert.equal(result.success, true, result.error)
    await nextPatch
    const loaded = (await service.load(book.id))!
    assert.equal(loaded.title, '新书名')
    assert.equal(loaded.chapters[0].title, '刚改章名')
    assert.deepEqual(loaded.sentences, splitSentences(stripProofreadMarkup(corrected)))
    assert.deepEqual(loaded.originalSentences, book.originalSentences)
    assert.deepEqual(loaded.editHistory?.find(r => r.type === 'external')?.sentences, latest.sentences)
    assert.equal(loaded.currentSentenceIndex, loaded.sentences.length - 1)
    assert.equal(result.book.currentSentenceIndex, result.book.sentences.length - 1)
    assert.equal(loaded.structureMeta?.sourceFormat, 'proofread')
    assert.ok(readFileSync(bookPath + '.bak', 'utf8').length > 0)
    const before = readFileSync(bookPath, 'utf8')
    const exportPreview = await handlers.get('file:exportProofreadPreview')!(null, book.id)
    assert.equal(exportPreview.charCount, loaded.sentences.join('').length)
    assert.deepEqual(exportPreview.preview, loaded.sentences)
    const pendingPreview = handlers.get('file:proofreadPreview')!(null, book.id)
    resolvePicker!({ canceled: false, filePaths: [importPath] })
    const preview = await pendingPreview
    assert.equal(preview.stats.unchanged, loaded.sentences.length)
    assert.equal(readFileSync(bookPath, 'utf8'), before, 'preview never writes a book')
    assert.equal((await handlers.get('file:exportProofread')!(null, book.id)).success, true)
    assert.equal(readFileSync(exportPath, 'utf8'), loaded.sentences.join('\n'))
    focused = false // 预览确认后窗口可能暂时失焦，已选好的路径无需再打开对话框。
    writeFileSync(importPath, '<a id="empty"></a>')
    const failed = await handlers.get('file:importProofread')!(null, book.id, importPath)
    assert.equal(failed.success, false)
    assert.match(failed.error, /没有可朗读文本/)
    assert.equal(readFileSync(bookPath, 'utf8'), before)
  } finally {
    Module._load = originalLoad
    await service.close()
    rmSync(root, { recursive: true, force: true })
  }
})
