/**
 * progress.json 的空值与容错（F-数据错误回归）：类型必须是对象，数组要被挡掉。
 * Run: npx tsx tests/dataScopeProgress.test.ts
 */
import assert from 'node:assert/strict'
import { DATA_DIR_JSON_FILES } from '../src/dataScope'
import { normalizeProgressMap } from '../electron/utils/progress-map'

console.log('\nProgress map shape')

// 清空时必须写对象而不是 []：[] 会被后续 `{...map, [id]: p}` 写成 {"0":...} 之类的垃圾键
const progressFile = DATA_DIR_JSON_FILES.find((f) => f.name === 'progress.json')
assert.ok(progressFile, 'progress.json 必须在数据清单里')
assert.equal(progressFile?.empty, '{}', 'progress.json 是映射，必须清成 {}')
console.log('  ok progress.json is cleared to an empty object')

// 已经受影响的文件（[]、字符串、null）在读取处收敛成空映射
assert.deepEqual(normalizeProgressMap([]), {})
assert.deepEqual(normalizeProgressMap(null), {})
assert.deepEqual(normalizeProgressMap(undefined), {})
assert.deepEqual(normalizeProgressMap('[]'), {})
assert.deepEqual(normalizeProgressMap(0), {})
console.log('  ok array / null / string are normalized to an empty map')

// 正常映射原样返回
const map = { 'book-1': { sentenceIndex: 3, updatedAt: '2026-11-21' } }
assert.deepEqual(normalizeProgressMap(map), map)
console.log('  ok a real progress map passes through')

// 清单里不允许重复条目（重复会让「删除全部」重复删同一项）
const names = DATA_DIR_JSON_FILES.map((f) => f.name)
assert.equal(new Set(names).size, names.length, '数据清单存在重复文件名')
console.log('  ok data scope has no duplicate entries')

console.log('Progress map shape result: 4 passed')
