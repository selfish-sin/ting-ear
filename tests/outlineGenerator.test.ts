import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OutlineGenerator,
  isShortChapter,
  chooseSummaryLength
} from '../electron/services/ai/outline-generator'

assert.equal(isShortChapter(0), true)
assert.equal(isShortChapter(10), true)
assert.equal(isShortChapter(11), false)

// === chooseSummaryLength 边界测试 ===
assert.equal(chooseSummaryLength(0), 0, '0 字 → 不生成')
assert.equal(chooseSummaryLength(2000), 0, '2000 字 → 不生成（短章边界）')
assert.equal(chooseSummaryLength(2001), 100, '2001 字 → 100')
assert.equal(chooseSummaryLength(4000), 100, '4000 字 → 100（短中章边界）')
assert.equal(chooseSummaryLength(4001), 500, '4001 字 → 500')
assert.equal(chooseSummaryLength(8000), 500, '8000 字 → 500（中短章边界）')
assert.equal(chooseSummaryLength(8001), 1000, '8001 字 → 1000')
assert.equal(chooseSummaryLength(20000), 1000, '20000 字 → 1000（中章边界）')
assert.equal(chooseSummaryLength(20001), 2000, '20001 字 → 2000')
assert.equal(chooseSummaryLength(50000), 2000, '50000 字 → 2000（长章边界）')
assert.equal(chooseSummaryLength(50001), 5000, '50001 字 → 5000（超长章）')

void (async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ting-ear-outline-generator-'))
  try {
    let settingsCalls = 0
    const generator = new OutlineGenerator({
      getSettings: () => {
        settingsCalls++
        throw new Error('short chapter must not request settings')
      },
      getDataDir: () => dataDir
    })
    // 短章（≤10 句）：不请求 settings，返回 summary=undefined
    const shortResult = await generator.generateChapter(
      'book-short',
      Array.from({ length: 10 }, (_, index) => `第 ${index + 1} 句`),
      [{ title: '短章', startIndex: 0, sentenceCount: 10 }],
      0
    )
    assert.equal(shortResult.summary, undefined, '短章应不返回 summary')
    assert.equal(shortResult.error, undefined, '短章不应有 error')
    assert.equal(settingsCalls, 0, '短章不应请求 settings')
    console.log('  ok 短章跳过生成')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }

  // === 请求失败时应透传真实错误 ===
  // 真实案例：模型 API 返回 HTTP 402（额度耗尽）时，旧代码吞掉请求错误，
  // 用户完全看不出是额度/鉴权/网络问题。这里用必然连接失败的端口验证透传。
  const failDir = mkdtempSync(join(tmpdir(), 'ting-ear-outline-fail-'))
  try {
    const generator = new OutlineGenerator({
      getSettings: () => ({
        baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'test-key',
        model: 'test-model',
        fallbackModel: '',
        temperature: 0.3,
        timeoutMs: 2000
      }),
      getDataDir: () => failDir
    })
    // 需要 >2000 字才触发生成（chooseSummaryLength ≤2000 返回 0）。
    // 用 30 句长文本确保总字符数远超 2000 阈值，从而真正触发模型请求。
    const longSentence = '这是一段足够长的正文内容用于测试内容简述生成功能，需要确保总字符数超过两千字的短章阈值，从而真正触发模型请求并验证错误透传逻辑，不能因为字符数不足而被当作短章跳过。'
    const result = await generator.generateChapter(
      'book-fail',
      Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 句 ${longSentence}`),
      [{ title: '测试章', startIndex: 0, sentenceCount: 30 }],
      0
    )
    assert.ok(
      result.error,
      '请求失败时 result.error 应存在'
    )
    assert.ok(
      /连接|HTTP|请求|网络|失败|unreachable|refused|ECONN/i.test(result.error || ''),
      `error 应透传真实请求错误原因，实际：${result.error}`
    )
    console.log('  ok 请求失败时透传真实错误')
  } finally {
    rmSync(failDir, { recursive: true, force: true })
  }

  console.log('Outline generator result: chooseSummaryLength + short chapter + error passthrough passed')
})()
