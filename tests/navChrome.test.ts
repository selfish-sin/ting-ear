import assert from 'node:assert/strict'
import {
  NAV_EXPANDED_KEY,
  NAV_TOOLS_OPEN_KEY,
  isToolView,
  readBoolFlag,
  writeBoolFlag
} from '../src/utils/navChrome'

const mem = new Map<string, string>()
const storage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => {
    mem.set(k, v)
  }
}

function run(): void {
  assert.equal(NAV_EXPANDED_KEY, 'ting-ear.nav.expanded')
  assert.equal(NAV_TOOLS_OPEN_KEY, 'ting-ear.nav.toolsOpen')
  assert.equal(isToolView('logs'), true)
  assert.equal(isToolView('quicktext'), true)
  assert.equal(isToolView('textclean'), false)
  assert.equal(isToolView('shelf'), false)
  assert.equal(isToolView('player'), false)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, false, storage), false)
  writeBoolFlag(NAV_EXPANDED_KEY, true, storage)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, false, storage), true)
  writeBoolFlag(NAV_EXPANDED_KEY, false, storage)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, true, storage), false)
  assert.equal(readBoolFlag('missing', true, storage), true)
  assert.equal(readBoolFlag('x', false, null), false)
  console.log('ok navChrome')
}

run()
