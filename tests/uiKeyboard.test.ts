import assert from 'node:assert/strict'
import { nextFocusIndex, wrapIndex } from '../src/utils/uiKeyboard'

function run(): void {
  assert.equal(wrapIndex(0, 1, 3), 1)
  assert.equal(wrapIndex(2, 1, 3), 0)
  assert.equal(wrapIndex(0, -1, 3), 2)
  assert.equal(wrapIndex(1, 0, 3), 1)
  assert.equal(wrapIndex(0, 1, 0), 0)

  assert.equal(nextFocusIndex(0, 1, 3), 1)
  assert.equal(nextFocusIndex(2, 1, 3), 0)
  assert.equal(nextFocusIndex(0, -1, 3), 2)
  assert.equal(nextFocusIndex(-1, 1, 3), 0)
  assert.equal(nextFocusIndex(-1, -1, 3), 2)
  assert.equal(nextFocusIndex(0, 1, 0), 0)
  console.log('ok uiKeyboard')
}

run()
