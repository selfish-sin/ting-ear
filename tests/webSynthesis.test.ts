/**
 * 联网搜索结果综合层单测：阈值判定 / 提示词结构 / 解析容错 / 超时降级 / 注入渲染双形态。
 * 纯函数为主；summarizeWebResults 的降级路径用「不可达 baseUrl」触发，不打真实网络。
 */
import assert from 'node:assert/strict'
import {
  WEB_SYNTHESIS_MIN_CHARS,
  buildSynthesisMessages,
  parseSynthesisDigests,
  shouldSynthesize,
  summarizeWebResults
} from '../electron/services/ai/web-synthesis'
import { webResultsPrompt } from '../electron/services/ai/chat-prompt'
import type { WebSearchResult } from '../electron/services/ai/web-search-service'
import type { AiLlmSettings } from '../src/global'

function makeResult(i: number, snippetLen: number): WebSearchResult {
  return {
    title: `来源${i}`,
    url: `https://example.com/${i}`,
    snippet: 'x'.repeat(snippetLen),
    provider: 'zhipu',
    sourceType: '智谱搜索'
  }
}

// ===== 阈值判定：空数组不触发、恰好等于阈值不触发、超阈值触发 =====
assert.equal(WEB_SYNTHESIS_MIN_CHARS, 6000)
assert.equal(shouldSynthesize([]), false, '空结果不综合')
assert.equal(shouldSynthesize([makeResult(1, 100)]), false, '短片段不综合')
assert.equal(
  shouldSynthesize([makeResult(1, WEB_SYNTHESIS_MIN_CHARS)]),
  false,
  '恰好等于阈值不综合（严格大于才触发）'
)
assert.equal(
  shouldSynthesize([makeResult(1, WEB_SYNTHESIS_MIN_CHARS + 1)]),
  true,
  '超阈值 1 字即触发'
)
assert.equal(
  shouldSynthesize([makeResult(1, 3000), makeResult(2, 3000), makeResult(3, 1)]),
  true,
  '多条累加超阈值触发'
)
assert.equal(shouldSynthesize([{ title: 'a', url: '', snippet: '' }]), false, '空 snippet 计 0')
console.log('  ok shouldSynthesize 阈值边界')

// ===== 提示词：编号与输入一一对应、条数写进指令 =====
const msgs = buildSynthesisMessages([makeResult(1, 10), makeResult(2, 10), makeResult(3, 10)])
assert.equal(msgs.length, 2)
assert.equal(msgs[0].role, 'system')
assert.equal(msgs[1].role, 'user')
assert.match(msgs[0].content, /共 3 条/, '指令里写明条数，降低模型增删条目的概率')
assert.match(msgs[0].content, /不编造/)
assert.match(msgs[1].content, /^\[1\] 来源1/, '用户消息按 [1] 开头编号')
assert.match(msgs[1].content, /\[3\] 来源3/)
console.log('  ok buildSynthesisMessages 编号与指令')

// ===== 解析：正常 / 缺号 / 乱序 / 空 / 越界 / 换行正文 =====
assert.deepEqual(parseSynthesisDigests('[1] 甲\n[2] 乙', 2), { 1: '甲', 2: '乙' })
assert.deepEqual(parseSynthesisDigests('[2] 乙\n[3] 丙', 3), { 2: '乙', 3: '丙' }, '缺号只取存在的')
assert.deepEqual(parseSynthesisDigests('[2] 乙\n[1] 甲', 2), { 1: '甲', 2: '乙' }, '乱序按编号归位')
assert.deepEqual(parseSynthesisDigests('[9] 越界', 2), {}, '越界编号丢弃')
assert.deepEqual(parseSynthesisDigests('没有任何编号的废话', 2), {}, '无编号解析为空')
assert.deepEqual(parseSynthesisDigests('', 2), {}, '空文本')
assert.deepEqual(
  parseSynthesisDigests('[1] 第一行\n第二行\n[2] 乙', 2),
  { 1: '第一行 第二行', 2: '乙' },
  '多行正文合并为一条，不串到下一编号'
)
assert.deepEqual(parseSynthesisDigests('[1]   \n[2] 乙', 2), { 2: '乙' }, '空正文条目丢弃')
console.log('  ok parseSynthesisDigests 容错')

// ===== 注入渲染：有 digest 时「要点 + 原文」，无 digest 保持原样 =====
const withDigest: WebSearchResult[] = [
  { ...makeResult(1, 20), digest: '这是第一条要点' },
  { ...makeResult(2, 20) }
]
const rendered = webResultsPrompt(withDigest)[0].content
assert.match(rendered, /要点: 这是第一条要点/)
assert.match(rendered, /原文: x{20}/, '原文附后保溯源')
assert.match(rendered, /链接: https:\/\/example.com\/1/)
assert.equal(rendered.includes('要点: undefined'), false)
// 第二条无要点 → 只渲染原文，不出现空的「要点:」
const secondBlock = rendered.split('来源2').slice(1).join('来源2')
assert.equal(secondBlock.includes('要点:'), false, '缺号条目退回只渲染原文')

const plain = webResultsPrompt([makeResult(1, 20)])[0].content
assert.equal(plain.includes('要点:'), false, '无 digest 时不插入要点行（不回归）')
assert.match(plain, /^<web-results>\n\[W1\] 来源1（智谱搜索）\nx{20}\n链接: /)
assert.deepEqual(webResultsPrompt([]), [], '空结果不产生消息')
console.log('  ok webResultsPrompt 双形态渲染')

// ===== 降级路径：不可达地址 → 3s 内 applied:false，结果集保持原样 =====
const auxConfig = {
  provider: 'openai',
  baseUrl: 'http://127.0.0.1:9/v1',
  apiKey: 'test-key',
  model: 'test-model',
  // 真实设置由深合并补默认值；stub 缺这个字段会让 llm-caller 的 Math.max(1, undefined) 变成 NaN
  timeoutMs: 300
} as unknown as AiLlmSettings

async function testDegrade(): Promise<void> {
  const longResults = [makeResult(1, 4000), makeResult(2, 4000)]
  const outcome = await summarizeWebResults(
    longResults,
    auxConfig,
    new AbortController().signal,
    300
  )
  assert.equal(outcome.applied, false, '连不上时降级，不抛错')
  assert.equal(outcome.digested, 0)
  assert.match(outcome.reason, /降级原文/, '降级原因必须可读（不静默）')
  assert.equal(longResults[0].digest, undefined, '降级时不得污染原结果')
  assert.equal(longResults[1].digest, undefined)

  const emptyOutcome = await summarizeWebResults([], auxConfig, new AbortController().signal, 300)
  assert.equal(emptyOutcome.applied, false)
  assert.equal(emptyOutcome.reason, '无搜索结果')
  console.log('  ok summarizeWebResults 降级不静默')

  console.log('webSynthesis result: ok')
}

testDegrade().catch((error) => {
  console.error(error)
  process.exit(1)
})