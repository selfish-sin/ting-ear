import assert from 'node:assert/strict'
import { formatBookProgress, resolveShelfEmptyKind } from '../src/utils/shelfCopy'

assert.equal(resolveShelfEmptyKind({ displayCount: 3, searchKeyword: '', activeAlbumId: null }), null)
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: 'xyz', activeAlbumId: null }), 'search')
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: '', activeAlbumId: 'alb-1' }), 'album')
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: '', activeAlbumId: null }), 'library')
assert.equal(formatBookProgress('第十二章', 12.4), '第十二章 · 12%')
assert.equal(formatBookProgress(undefined, 0), '已读 0%')
assert.equal(formatBookProgress('', 100).includes('句'), false)
console.log('ok shelfCopy')
