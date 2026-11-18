import assert from 'node:assert/strict'
import { noteEvidencePrompt, normalizedNotes } from '../electron/services/ai/chat-prompt'
import { withCitationLinks } from '../src/utils/aiCitations'
import type { AiChatPayload } from '../src/global'

console.log('\nNote evidence layer')

function payload(notes: AiChatPayload['notes']): AiChatPayload {
  return { bookId: 'book-1', bookTitle: '测试书', messages: [], notes }
}

assert.equal(noteEvidencePrompt(payload(undefined)).length, 0, 'no notes means no layer')
assert.equal(noteEvidencePrompt(payload([])).length, 0, 'empty list means no layer')
console.log('  ok skips the layer when there are no notes')

const layer = noteEvidencePrompt(
  payload([
    { quote: '选中的第一段', note: '这里和第三章冲突', sentenceIndex: 12, chapterIndex: 1 },
    { quote: '   ', sentenceIndex: 13, chapterIndex: 1 },
    { quote: '选中的第一段', sentenceIndex: 12, chapterIndex: 1 }
  ])
)
assert.equal(layer.length, 2, 'policy + content')
assert.equal(layer[0].role, 'system')
assert.equal(layer[1].role, 'user')
assert.ok(String(layer[1].content).startsWith('<my-notes>\n'), 'wraps notes in a tagged block')
assert.ok(String(layer[1].content).includes('[M1] 第 13 句：选中的第一段'), 'numbers notes and keeps sentence index')
assert.ok(String(layer[1].content).includes('我的批注：这里和第三章冲突'), 'keeps the user annotation')
assert.ok(!String(layer[1].content).includes('[M2]'), 'drops blank and duplicate notes')
assert.equal(normalizedNotes(payload([{ quote: '', sentenceIndex: 0, chapterIndex: 0 }])).length, 0)
console.log('  ok builds [M1] entries, drops blanks and dedupes')

assert.ok(
  String(layer[0].content).includes('[M1]'),
  'policy tells the model how to cite notes'
)

const cited = withCitationLinks('见 [M1] 与 [M2]，另见 [1]', [], [], 1)
assert.ok(cited.includes('[M1](#ting-ear-note-M1)'), 'links notes inside range')
assert.ok(cited.includes('[M2]'), 'keeps out-of-range note markers as plain text')
assert.ok(!cited.includes('#ting-ear-note-M2'), 'never fabricates an out-of-range note link')
assert.equal(withCitationLinks('[M1]', [], [], 0), '[M1]', 'no link when no notes were injected')
console.log('  ok links only the notes actually injected')
