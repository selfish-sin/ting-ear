import assert from 'node:assert/strict'
import { COMPOSER_MIN_PX, clampComposerHeight } from '../src/utils/composerHeight'

assert.equal(clampComposerHeight(10, 800), COMPOSER_MIN_PX)
assert.equal(clampComposerHeight(120, 800), 120)
assert.equal(clampComposerHeight(400, 800), 240)
assert.equal(clampComposerHeight(400, 200), 80) // 40% of 200
assert.equal(clampComposerHeight(50, 0), COMPOSER_MIN_PX)
console.log('ok composerHeight')
