import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import RangeSelector from '../src/components/RangeSelector'
import { versionSentenceCount } from '../src/utils/bookData'

const original = ['导入之前的第一句完整正文。', '导入之前的第二句完整正文。']
const current = ['校对之后的第一句完整正文。', '校对之后的第二句完整正文。']
const chapters = [{ title: '用户命名章节', customTitle: '用户命名章节', startIndex: 0, sentenceCount: 2 }]
const props = {
  chapters, sentenceCount: 2, originalSentences: original,
  currentSentences: current,
  editHistory: [{ id: 'backup', type: 'external' as const, label: '导入校对稿前', timestamp: '2026-10-07', sentenceCount: 2, sentences: original }],
  onConfirm: () => undefined, onCancel: () => undefined
}

test('same-count proofreading defaults to current text rather than its external backup', () => {
  const markup = renderToStaticMarkup(createElement(RangeSelector, props))
  assert.match(markup, /当前正文/)
  const checkedLabel = markup.match(/<label[^>]*><input[^>]*checked=""[^>]*>[\s\S]*?<\/label>/)?.[0]
  assert.ok(checkedLabel?.includes('当前正文'), 'the default radio must refer to the persisted current text')
  assert.ok(!checkedLabel?.includes('导入校对稿前'))
})

test('unchanged current chapter mode preserves user chapter titles on the real selector', () => {
  const markup = renderToStaticMarkup(createElement(RangeSelector, { ...props, initialPage: 1, chapterMode: 'original' }))
  assert.match(markup, /用户命名章节/)
})

test('preference validation counts normalized versions without visiting every sentence', () => {
  let reads = 0
  const sentences = new Proxy(current, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads++
    return Reflect.get(target, key, receiver)
  } })
  assert.equal(versionSentenceCount(null, { sentences }), 2)
  assert.equal(versionSentenceCount('backup', { sentences, editHistory: [{ ...props.editHistory[0], sentences }] }), 2)
  assert.equal(reads, 0, 'version count is metadata; scanning normalized text blocks the reader unnecessarily')
})

test('reselecting chapters retains the active original or edit version instead of guessing a base snapshot', () => {
  for (const [initialRecordId, label] of [['__original__', '原始版本'], ['backup', '导入校对稿前']]) {
    const markup = renderToStaticMarkup(createElement(RangeSelector, { ...props, initialRecordId }))
    const checkedLabel = markup.match(/<label[^>]*><input[^>]*checked=""[^>]*>[\s\S]*?<\/label>/)?.[0]
    assert.ok(checkedLabel?.includes(label), `active ${initialRecordId} should remain selected on range reselect`)
  }
})
