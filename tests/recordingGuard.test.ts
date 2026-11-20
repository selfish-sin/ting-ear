/**
 * 全局快捷键开录音的准入判定（隐私边界回归）。
 * Run: npx tsx tests/recordingGuard.test.ts
 */
import assert from 'node:assert/strict'
import {
  RECORDING_DENY_HIDDEN,
  RECORDING_DENY_NOT_AI_READING,
  RECORDING_DENY_UNFOCUSED,
  decideRecordingShortcut
} from '../src/utils/recordingGuard'

console.log('\nRecording shortcut guard')

const ok = { isRecording: false, readerMode: 'ai-reading', visible: true, focused: true }

assert.equal(decideRecordingShortcut(ok).allow, true, 'AI 阅读页 + 可见 + 前台应允许开麦')
console.log('  ok starts only on ai-reading page when visible and focused')

for (const readerMode of ['listening', 'shelf', '']) {
  const decision = decideRecordingShortcut({ ...ok, readerMode })
  assert.equal(decision.allow, false, `${readerMode} 模式不得开麦`)
  assert.equal(decision.reason, RECORDING_DENY_NOT_AI_READING)
}
console.log('  ok listening mode / other pages are rejected')

assert.deepEqual(decideRecordingShortcut({ ...ok, visible: false }).allow, false)
assert.equal(decideRecordingShortcut({ ...ok, visible: false }).reason, RECORDING_DENY_HIDDEN)
assert.equal(decideRecordingShortcut({ ...ok, focused: false }).allow, false)
assert.equal(decideRecordingShortcut({ ...ok, focused: false }).reason, RECORDING_DENY_UNFOCUSED)
console.log('  ok hidden or unfocused window is rejected')

// 停录永远放行：即使窗口隐藏/失焦/已切到别的模式
for (const state of [
  { ...ok, isRecording: true },
  { ...ok, isRecording: true, readerMode: 'listening' },
  { ...ok, isRecording: true, visible: false, focused: false }
]) {
  assert.equal(decideRecordingShortcut(state).allow, true, '停止录音不能被守卫拦住')
}
console.log('  ok stopping is always allowed')

console.log('Recording shortcut guard result: 4 passed')
