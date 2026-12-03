import assert from 'node:assert/strict'
import { looksLikeEmbeddingModel } from '../src/aiProvider'
import { filterSettingsNav, firstMatchingAnchor, SETTINGS_NAV } from '../src/components/settings/catalog'

function run(): void {
  console.log('\nsettings catalog')

  assert.equal(
    SETTINGS_NAV.map((i) => i.id).join(','),
    'appearance,models,chat,memory,tools,kb,wiki,clean,system'
  )
  assert.ok(SETTINGS_NAV.find((i) => i.id === 'models')?.anchors.some((a) => a.id === 'tts'))
  assert.ok(
    SETTINGS_NAV.every((i) => i.icon && typeof i.icon.render === 'function'),
    '每个导航项都有 lucide 图标'
  )
  console.log('  ok 9 pages, 朗读是模型页锚点, 全部导航项带图标')

  const empty = filterSettingsNav('   ')
  assert.equal(empty.length, SETTINGS_NAV.length)
  console.log('  ok empty query keeps all')

  const ding = filterSettingsNav('置顶')
  assert.deepEqual(ding.map((i) => i.id), ['appearance'])
  assert.equal(firstMatchingAnchor(ding[0], '置顶'), 'window')
  console.log('  ok 置顶 → 外观/窗口')

  const yinse = filterSettingsNav('音色')
  assert.deepEqual(yinse.map((i) => i.id), ['models'])
  assert.equal(firstMatchingAnchor(yinse[0], '音色'), 'tts')
  console.log('  ok 音色 → 模型/朗读')

  const dream = filterSettingsNav('做梦')
  assert.deepEqual(dream.map((i) => i.id), ['memory'])
  assert.equal(firstMatchingAnchor(dream[0], '跨书'), 'memory-cross')
  console.log('  ok 做梦 → 记忆/跨书洞见')

  const nmem = filterSettingsNav('Nowledge')
  assert.deepEqual(nmem.map((i) => i.id), [], '远程 nmem 已停用，不应有搜索锚点')
  console.log('  ok Nowledge → 无远程 nmem 入口')

  const embed = filterSettingsNav('嵌入')
  assert.deepEqual(embed.map((i) => i.id), ['models'])
  assert.equal(firstMatchingAnchor(embed[0], '嵌入'), 'embedding')
  console.log('  ok 嵌入 → 模型/嵌入模型')

  const none = filterSettingsNav('zzzz-not-a-setting')
  assert.equal(none.length, 0)
  console.log('  ok unknown query empty')

  assert.equal(looksLikeEmbeddingModel('text-embedding-3-small'), true)
  assert.equal(looksLikeEmbeddingModel('BAAI/bge-m3'), true)
  assert.equal(looksLikeEmbeddingModel('gpt-4o-mini'), false)
  console.log('  ok embedding name heuristic')

  console.log('settings catalog result: 9 passed')
}

run()
