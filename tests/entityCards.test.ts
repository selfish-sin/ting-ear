import assert from 'node:assert/strict'
import { entityCardsPrompt } from '../electron/services/ai/chat-prompt'
import type { AiChatPayload } from '../src/global'

console.log('\nEntity cards layer')

function payload(entityCards: AiChatPayload['entityCards']): AiChatPayload {
  return { bookId: 'book-1', bookTitle: '测试书', messages: [], entityCards }
}

assert.equal(entityCardsPrompt(payload(undefined)).length, 0, 'no cards means no layer')
assert.equal(entityCardsPrompt(payload([])).length, 0, 'empty cards means no layer')
console.log('  ok skips the layer when the index has no cards')

const layer = entityCardsPrompt(
  payload([
    { name: '张三', kind: 'person', aliases: ['老张'], definition: '绸缎商之子' },
    { name: '空定义', kind: 'concept', aliases: [], definition: '   ' }
  ])
)
assert.equal(layer.length, 2)
assert.ok(String(layer[1].content).includes('<entity-cards>'))
assert.ok(String(layer[1].content).includes('- 张三（又称：老张）：绸缎商之子'))
assert.ok(!String(layer[1].content).includes('空定义'), 'drops cards without a definition')
assert.ok(String(layer[0].content).includes('不是原文'), 'policy says cards are not source text')
console.log('  ok renders cards with aliases and drops empty ones')

const many = Array.from({ length: 12 }, (_, index) => ({
  name: `实体${index}`,
  kind: 'concept' as const,
  aliases: [],
  definition: '定义'
}))
const capped = entityCardsPrompt(payload(many))
const itemCount = String(capped[1].content)
  .split('\n')
  .filter((line) => line.startsWith('- ')).length
assert.equal(itemCount, 8, 'caps the number of cards sent to the model')
console.log('  ok caps cards per request')
