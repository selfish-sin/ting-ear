import { stripProofreadMarkup, diffSentenceStats } from '../electron/utils/proofreadText'

let passed = 0
let failed = 0

function assert(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label}`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} (${String(error)})`)
  }
}

// === stripProofreadMarkup ===
assert('剥掉 <a id="…"> 锚点标记（外部 Agent MD 校对稿常见）', () => {
  return stripProofreadMarkup('<a id="二根蝇发病类型分类"></a>\n第二章') === '\n第二章'
})

assert('带内容的锚点保留内部文字', () => {
  return stripProofreadMarkup('<a id="sec1">标题文字</a>') === '标题文字'
})

assert('剥掉 HTML 注释与全部标签，保留标签内文字', () => {
  return stripProofreadMarkup('<!-- 批注 --><b>重要</b>内容<p>段落</p>') === '重要内容段落'
})

assert('剥掉 pandoc 风格标题属性 {#id}', () => {
  return stripProofreadMarkup('## 小节 {#sec-2 .class}') === '## 小节 '
})

assert('普通正文不受影响', () => {
  return stripProofreadMarkup('第一句。第二句，第三句？') === '第一句。第二句，第三句？'
})

// === diffSentenceStats ===
assert('完全相同时 unchanged 等于总数、无增删', () => {
  const oldList = ['一。', '二。', '三。']
  const stats = diffSentenceStats(oldList, [...oldList])
  return (
    stats.oldCount === 3 &&
    stats.newCount === 3 &&
    stats.unchanged === 3 &&
    stats.added === 0 &&
    stats.removed === 0
  )
})

assert('新增与删除分别计数', () => {
  const stats = diffSentenceStats(['一。', '二。', '三。'], ['一。', '三。', '四。', '五。'])
  return (
    stats.unchanged === 2 && // 一。/三。
    stats.added === 2 && // 四。/五。
    stats.removed === 1 // 二。
  )
})

assert('重复句按多重集取小（不重复计数）', () => {
  const stats = diffSentenceStats(['哈。', '哈。', '嘿。'], ['哈。', '哈。', '哈。'])
  return stats.unchanged === 2 && stats.added === 1 && stats.removed === 1
})

console.log(`\nProofread text tests: ${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
