import assert from 'node:assert/strict'
import { shouldShowEvidenceChips } from '../src/utils/evidenceChips'

console.log('\nEvidence chips guard')

const base = { sourceCount: 0, webSourceCount: 0, toolTraceCount: 0, webSearchUsed: false }

// 有书内命中 → 显示
assert.equal(shouldShowEvidenceChips({ ...base, sourceCount: 2 }), true)
// 有网页命中 → 显示
assert.equal(shouldShowEvidenceChips({ ...base, webSourceCount: 1 }), true)
// 有工具痕迹 → 显示
assert.equal(shouldShowEvidenceChips({ ...base, toolTraceCount: 1 }), true)
// 调用了联网搜索（即使 0 命中）→ 显示
assert.equal(shouldShowEvidenceChips({ ...base, webSearchUsed: true }), true)
// 检索中 → 显示
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: 'searching' }), true)
// 检索异常 → 显示
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: 'error' }), true)
// 全 0、无状态（纯闲聊）→ 隐藏
assert.equal(shouldShowEvidenceChips(base), false)
console.log('  ok shows when book/web/tool/webSearch or searching/error; hides on all-zero casual chat')

// 补充：offline 也要显示；done/skipped/null + 全 0 隐藏
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: 'offline' }), true)
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: 'done' }), false)
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: 'skipped' }), false)
assert.equal(shouldShowEvidenceChips({ ...base, retrievalStatus: null }), false)
console.log('  ok offline shows; done/skipped/null with all-zero hides')

console.log('Evidence chips guard result: 1 passed')
