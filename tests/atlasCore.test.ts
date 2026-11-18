import assert from 'node:assert/strict'
import {
  ATLAS_MAX_ENTITIES_PER_CHAPTER,
  createEmptyAtlas,
  isAtlasStale,
  mergeEntities,
  normalizeAtlasFile,
  parseEntityLines
} from '../electron/services/ai/atlas-types'
import {
  buildCooccurrence,
  entitiesForChapter,
  expandQuery,
  findEntities
} from '../electron/services/ai/atlas-index'

console.log('\nAtlas core')

// --- 行式解析 ---
const parsed = parseEntityLines(
  [
    '```',
    'P|张三|老张, 张先生|城中绸缎商之子',
    '1. C|熵|熵增|系统无序程度的量度',
    'T|红移||光谱向长波方向移动',
    'X|坏行|因为类型前缀不合法',
    'P|只有两段',
    'P|张三|三哥|',
    '```'
  ].join('\n')
)
assert.equal(parsed.entities.length, 3, 'parses three valid entities')
assert.equal(parsed.dropped, 2, 'counts unparsable lines instead of failing the chapter')
assert.ok(
  parsed.entities[0].aliases.includes('老张') && parsed.entities[0].aliases.includes('张先生'),
  'keeps aliases'
)
assert.equal(parsed.entities[0].kind, 'person')
assert.equal(parsed.entities[1].name, '熵', 'strips leading numbering')
assert.deepEqual(parsed.entities[0].aliases, ['老张', '张先生', '三哥'], 'merges duplicate names inside one chapter')
console.log('  ok parses the line DSL and drops only broken lines')

const capped = parseEntityLines(
  Array.from({ length: ATLAS_MAX_ENTITIES_PER_CHAPTER + 3 }, (_, i) => `C|概念${i}||`)
    .join('\n')
)
assert.equal(capped.entities.length, ATLAS_MAX_ENTITIES_PER_CHAPTER)
assert.equal(capped.dropped, 3, 'counts entities over the per-chapter cap')
console.log('  ok caps entities per chapter')

// --- 归并 ---
const target = { chapterIndex: 0, chapterKey: '0:0:10' }
let pool = mergeEntities(parsed.entities, [], target)
assert.equal(pool.length, 3)
assert.ok(pool.every((entity) => /^e_\d{4}$/.test(entity.id)), 'assigns stable ids')
console.log('  ok creates entities with stable ids')

const second = parseEntityLines('P|老张|三哥|').entities
pool = mergeEntities(second, pool, { chapterIndex: 1, chapterKey: '1:10:10' })
const zhang = pool.find((entity) => entity.name === '张三')
assert.ok(zhang, 'alias match folds into the existing entity')
assert.equal(
  zhang?.mentions.length,
  2,
  'records one mention per chapter instead of duplicating the entity'
)
assert.equal(pool.length, 3)
console.log('  ok folds aliases into the existing entity across chapters')

// 裸子串不合并：「张三」与「张三丰」必须是两个实体
const lookalike = parseEntityLines('P|张三丰||武当掌门').entities
const merged = mergeEntities(lookalike, pool, { chapterIndex: 2, chapterKey: '2:20:10' })
assert.equal(merged.length, 4, 'does not merge on bare substring')
console.log('  ok refuses substring-only merges')

// 别名交叉导致已有池里两个实体指向同一对象 → 合并成一个
const forkPool = mergeEntities(
  parseEntityLines('P|李四|四哥|').entities.concat(parseEntityLines('P|李四|李老四|').entities),
  [],
  target
)
assert.equal(forkPool.length, 1)

// --- 文件归一化 ---
assert.equal(normalizeAtlasFile({ entities: 'nope' }, 'b'), null, 'rejects a malformed file')
const normalized = normalizeAtlasFile(
  {
    version: 1,
    entities: [
      { name: '张三', kind: 'person', aliases: ['老张'], mentions: [{ chapterIndex: 0, chapterKey: 'k', count: 2 }] },
      { name: '坏实体', kind: 'unknown' },
      { name: '' }
    ]
  },
  'book-1'
)
assert.equal(normalized?.entities.length, 1, 'drops entities with unknown kind or empty name')
assert.equal(normalized?.bookId, 'book-1')
assert.equal(normalized?.entities[0].mentions[0].count, 2)
console.log('  ok normalizes partial files')

const atlas = createEmptyAtlas('book-1', 'hash-a')
assert.equal(isAtlasStale(atlas, 'hash-a'), false)
assert.equal(isAtlasStale({ ...atlas, contentHash: 'hash-a' }, 'hash-b'), true, 'content change marks the atlas stale')
console.log('  ok detects stale indexes')

// --- 检索与查询 ---
const full = {
  ...atlas,
  entities: [
    {
      ...merged[0],
      name: '张三',
      aliases: ['老张'],
      firstChapter: 0,
      mentions: [
        { chapterIndex: 0, chapterKey: 'k0', count: 5 },
        { chapterIndex: 2, chapterKey: 'k2', count: 1 }
      ]
    },
    {
      ...merged[1],
      name: '熵',
      aliases: [],
      firstChapter: 2,
      mentions: [{ chapterIndex: 2, chapterKey: 'k2', count: 3 }]
    }
  ]
}
assert.equal(findEntities(full, '老张').length, 1, 'finds by alias')
assert.ok(expandQuery(full, '老张是什么人').includes('张三'), 'expands alias queries with the canonical name')
assert.ok(expandQuery(full, '张三是什么人').includes('老张'), 'expands canonical queries with an alias')
assert.equal(expandQuery(full, '无关问题'), '无关问题', 'leaves unrelated queries untouched')

const inChapter0 = entitiesForChapter(full, 0)
assert.deepEqual(inChapter0.map((entity) => entity.name), ['张三'], 'hides entities that first appear later')
const inChapter2 = entitiesForChapter(full, 2, { avoidSpoiler: false })
assert.equal(inChapter2.length, 2, 'avoidSpoiler=false shows everything in the chapter')
console.log('  ok queries by alias and respects spoiler boundaries')

// --- 共现 ---
const relations = buildCooccurrence(
  [
    { chapterIndex: 0, chapterKey: 'k0', sentences: ['张三走进屋子。'] },
    { chapterIndex: 1, chapterKey: 'k1', sentences: ['张三与熵。'] }
  ],
  full.entities
)
assert.ok(relations.length >= 1, 'creates a relation when two entities share a chapter')
const pair = relations[0]
assert.ok(pair.chapters.includes(1), 'records the co-occurring chapter')
assert.ok(pair.weight > 0 && pair.weight <= 1)
console.log('  ok builds co-occurrence relations from chapters')
