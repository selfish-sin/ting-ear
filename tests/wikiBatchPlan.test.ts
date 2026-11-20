import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WikiExportChapterPreview, WikiExportPreview } from '../src/global'
import { classifyWikiBatch, previewFingerprint } from '../src/utils/wikiBatchPlan'

function chapter(
  key: string,
  status: WikiExportChapterPreview['status'],
  options?: { sentenceCount?: number; contentHash?: string }
): WikiExportChapterPreview {
  return {
    chapterKey: key,
    chapterIndex: 0,
    chapterTitle: key,
    sentenceCount: options?.sentenceCount ?? 10,
    chars: (options?.sentenceCount ?? 10) * 5,
    status,
    contentHash: options?.contentHash ?? `hash-${key}`
  }
}

function preview(
  bookId: string,
  title: string,
  chapters: WikiExportChapterPreview[],
  filePaths = ['raw/sources/ting-ear/books/x/x.md']
): WikiExportPreview {
  return {
    ok: true,
    bookId,
    bookTitle: title,
    totalChars: 100,
    estimatedTokens: 66,
    chapters,
    alreadyExported: chapters.filter((c) => c.status === 'exported').length,
    stale: chapters.filter((c) => c.status === 'stale').length,
    fileParts: filePaths.length,
    filePaths,
    projectRoot: 'D:/wiki',
    destDir: 'raw/sources/ting-ear/books/x'
  }
}

test('已全部导出的书归入 unchanged', () => {
  const plan = classifyWikiBatch([preview('a', '已导出书', [chapter('c1', 'exported')])])
  assert.deepEqual(plan.exportIds, [])
  assert.deepEqual(plan.unchanged, ['已导出书'])
  assert.deepEqual(plan.duplicates, [])
  assert.deepEqual(plan.empty, [])
})

test('无句子章或无可写文件的书归入 empty', () => {
  const plan = classifyWikiBatch([
    preview('a', '空书', [chapter('c1', 'notExported', { sentenceCount: 0 })], []),
    preview('b', '全空章', [chapter('c1', 'notExported', { sentenceCount: 0 })])
  ])
  assert.deepEqual(plan.empty, ['空书', '全空章'])
  assert.deepEqual(plan.exportIds, [])
})

test('内容完全相同的重复副本只导出第一本', () => {
  const same = [chapter('c1', 'notExported', { contentHash: 'h1' }), chapter('c2', 'stale', { contentHash: 'h2' })]
  const plan = classifyWikiBatch([
    preview('a', '重复书副本A', same),
    preview('b', '重复书副本B', same)
  ])
  assert.deepEqual(plan.exportIds, ['a'])
  assert.deepEqual(plan.duplicates, ['重复书副本B'])
  assert.ok(previewFingerprint(preview('a', '重复书副本A', same)) === previewFingerprint(preview('b', '重复书副本B', same)))
})

test('两本重复副本都已是最新时都归入 unchanged，不报重复', () => {
  const same = [chapter('c1', 'exported', { contentHash: 'h1' })]
  const plan = classifyWikiBatch([
    preview('a', '已导出副本A', same),
    preview('b', '已导出副本B', same)
  ])
  assert.deepEqual(plan.unchanged, ['已导出副本A', '已导出副本B'])
  assert.deepEqual(plan.duplicates, [])
  assert.deepEqual(plan.exportIds, [])
})

test('无句子章不参与最新判定与指纹', () => {
  const plan = classifyWikiBatch([
    preview('a', '正常书', [
      chapter('c1', 'exported', { contentHash: 'h1' }),
      chapter('ref', 'notExported', { sentenceCount: 0, contentHash: 'h-ref' })
    ])
  ])
  assert.deepEqual(plan.unchanged, ['正常书'])
  assert.deepEqual(plan.exportIds, [])
  assert.equal(
    previewFingerprint(
      preview('a', '正常书', [
        chapter('c1', 'exported', { contentHash: 'h1' }),
        chapter('ref', 'notExported', { sentenceCount: 0, contentHash: 'h-ref' })
      ])
    ),
    'h1'
  )
})
