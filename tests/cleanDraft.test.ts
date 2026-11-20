/**
 * 清洗规则草稿：切页不丢、保存后旧草稿自动作废、明确放弃才清空（F09）。
 * Run: npx tsx tests/cleanDraft.test.ts
 */
import assert from 'node:assert/strict'
import {
  clearCleanRulesDraft,
  stashCleanRulesDraft,
  takeCleanRulesDraft
} from '../src/cleanDraft'

console.log('\nClean rules draft')

const rule = {
  id: 'r1',
  name: '去星号',
  pattern: '\\*',
  replacement: '',
  flags: 'g',
  enabled: true
}

void (async () => {
  clearCleanRulesDraft()

  // 切页卸载 → 存草稿；回到清洗页（同快照）→ 取回未保存修改
  stashCleanRulesDraft({ rules: [rule], editingId: 'r1', savedSnapshot: 'snap-A' })
  const restored = takeCleanRulesDraft('snap-A')
  assert.ok(restored, '同一份已保存内容下应能取回草稿')
  assert.equal(restored?.editingId, 'r1')
  assert.equal(restored?.rules[0].pattern, '\\*')
  console.log('  ok draft survives leaving the page')

  // 已保存内容变了（别处保存/恢复默认）→ 旧草稿作废，不能盖回新设置
  stashCleanRulesDraft({ rules: [], editingId: null, savedSnapshot: 'snap-A' })
  assert.equal(takeCleanRulesDraft('snap-B'), null, '快照不一致时草稿必须作废')
  assert.equal(takeCleanRulesDraft('snap-A'), null, '作废后被清掉，不会再次冒出来')
  console.log('  ok a draft from an older snapshot is rejected and cleared')

  // 明确放弃 → 草稿清空
  stashCleanRulesDraft({ rules: [rule], editingId: null, savedSnapshot: 'snap-C' })
  clearCleanRulesDraft()
  assert.equal(takeCleanRulesDraft('snap-C'), null)
  console.log('  ok explicit discard clears the draft')

  console.log('Clean rules draft result: 3 passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
