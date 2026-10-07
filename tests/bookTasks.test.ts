import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { LibraryStorage } from '../electron/services/library-storage'
import { testBook } from './helpers/books'
import { parseMarkdown } from '../electron/services/parsers/mdParser'
import { enhancedClean, preprocessText, splitSentences } from '../electron/services/parsers/textPreprocessor'
import { DEFAULT_CLEAN_RULES } from '../src/cleanRules'

// 测试 worker 位于系统 Temp，外部解析依赖从项目 node_modules 解析。
process.env.NODE_PATH = resolve('node_modules')

test('real worker supports ordered read/save/patch, rejects invalid updates and survives worker exit', async () => {
  const { BookTaskService } = await import('../electron/services/book-task-service')
  const root = mkdtempSync(join(tmpdir(), 'tingear-book-tasks-'))
  let service: InstanceType<typeof BookTaskService> | undefined
  try {
    const workerPath = join(root, 'worker.cjs')
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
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
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
    assert.equal((await crashing.load(book.id))?.title, '新书名')
  } finally {
    await service?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('worker import and reprocess use the existing parsing/cleaning rules without changing sentence indices', async () => {
  const { BookTaskService } = await import('../electron/services/book-task-service')
  const root = mkdtempSync(join(tmpdir(), 'tingear-worker-import-'))
  const workerPath = join(root, 'worker.cjs')
  const previousNodePath = process.env.NODE_PATH
  process.env.NODE_PATH = resolve('node_modules')
  const storage = new LibraryStorage(() => root)
  const service = new BookTaskService(storage, root, { workerPath })
  try {
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
    const source = '# 第一章\n这是用于验证后台解析结果的足够长段落，句索引不应受到线程改变的影响。\n\n# 第二章\n这是一段用于验证章节边界和清洗结果的正文内容，保留用户规则和原文版本。'
    const filePath = join(root, '输入.md')
    writeFileSync(filePath, source)
    const phases: string[] = []
    const cleaned = await service.clean(source, DEFAULT_CLEAN_RULES)
    assert.equal(cleaned.text, enhancedClean(source, DEFAULT_CLEAN_RULES))
    const imported = await service.importFile(filePath, 'md', DEFAULT_CLEAN_RULES, undefined, phase => phases.push(phase))
    const reference = parseMarkdown(filePath)
    assert.deepEqual(imported.book.sentences, reference.sentences)
    assert.equal(imported.book.structureMeta?.contentHash, reference.structureMeta?.contentHash)
    assert.ok(phases.includes('parsing') && phases.includes('saving'))
    await service.patch(imported.book.id, { kind: 'rename-book', title: '用户书名' })
    const importedAgain = await service.importFile(filePath, 'md', DEFAULT_CLEAN_RULES)
    assert.equal(importedAgain.book.id, imported.book.id)
    assert.equal(importedAgain.book.title, '用户书名')
    assert.equal(storage.loadShelf().length, 1)
    const reprocessed = await service.reprocess(imported.book.id, DEFAULT_CLEAN_RULES)
    const expected = preprocessText(imported.book.sentences.join('\n'), DEFAULT_CLEAN_RULES)
    assert.deepEqual(reprocessed.book.sentences, splitSentences(expected.text))
    assert.deepEqual(reprocessed.stats, expected.stats)
    assert.equal(reprocessed.book.structureMeta?.sourceFormat, 'reprocessed')
    await assert.rejects(service.clean(source, null as never), /规则|无效/)
    await assert.rejects(service.importFile(filePath, 'unknown', DEFAULT_CLEAN_RULES), /格式/)
  } finally {
    await service.close()
    if (previousNodePath === undefined) delete process.env.NODE_PATH
    else process.env.NODE_PATH = previousNodePath
    rmSync(root, { recursive: true, force: true })
  }
})

test('worker tolerates a temporary Windows sharing lock and preserves the book when the lock persists', { skip: process.platform !== 'win32' }, async () => {
  const { BookTaskService } = await import('../electron/services/book-task-service')
  const root = mkdtempSync(join(tmpdir(), 'tingear-sharing-lock-'))
  const workerPath = join(root, 'worker.cjs')
  const storage = new LibraryStorage(() => root)
  const service = new BookTaskService(storage, root, { workerPath })
  const releasePath = join(root, 'release')
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  const lockBook = async () => {
    const script = "$taskStream=[System.IO.File]::Open($env:TINGEAR_LOCK_BOOK,'Open','ReadWrite','ReadWrite'); try { Write-Output 'READY'; while (!(Test-Path -LiteralPath $env:TINGEAR_LOCK_RELEASE)) { Start-Sleep -Milliseconds 10 } } finally { $taskStream.Dispose() }"
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, env: { ...process.env, TINGEAR_LOCK_BOOK: join(root, 'library/books/book-a.json'), TINGEAR_LOCK_RELEASE: releasePath }
    })
    const exited = new Promise<void>((resolve, reject) => { child.once('exit', code => code === 0 ? resolve() : reject(new Error(`lock fixture exit ${code}`))); child.once('error', reject) })
    await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject); child.once('exit', () => reject(new Error('lock fixture exited before ready'))) })
    return { child, exited }
  }
  let lock: Awaited<ReturnType<typeof lockBook>> | undefined
  try {
    await build({ entryPoints: [resolve('electron/workers/book-worker.ts')], outfile: workerPath, bundle: true, platform: 'node', format: 'cjs', packages: 'external' })
    await service.save(testBook())
    lock = await lockBook()
    releaseTimer = setTimeout(() => writeFileSync(releasePath, 'release'), 120)
    await service.patch('book-a', { kind: 'rename-book', title: '锁释放后保存成功' })
    await lock.exited; lock = undefined
    assert.equal((await service.load('book-a'))?.title, '锁释放后保存成功')
    const { unlinkSync } = await import('node:fs')
    unlinkSync(releasePath)
    lock = await lockBook()
    await assert.rejects(service.patch('book-a', { kind: 'rename-book', title: '不能覆盖旧书' }), /EPERM|EACCES|EBUSY/)
    assert.equal((await service.load('book-a'))?.title, '锁释放后保存成功')
  } finally {
    if (releaseTimer) clearTimeout(releaseTimer)
    if (lock) { writeFileSync(releasePath, 'release'); await lock.exited }
    await service.close()
    rmSync(root, { recursive: true, force: true })
  }
})
