import { normalizeEntityName } from './atlas-types'
import type { AtlasEntity, AtlasFile, AtlasRelation } from './atlas-types'

export interface AtlasChapterInput {
  chapterIndex: number
  chapterKey: string
  sentences: readonly string[]
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index >= 0) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/** 某实体在一章里的出现次数（名称 + 全部别名） */
export function countMentionsInChapter(
  entity: AtlasEntity,
  sentences: readonly string[]
): number {
  const forms = [entity.name, ...entity.aliases].filter(Boolean)
  if (forms.length === 0) return 0
  let total = 0
  for (const sentence of sentences) {
    for (const form of forms) total += countOccurrences(sentence, form)
  }
  return total
}

/** 逐章、逐实体的出现次数表：`chapterKey -> entityId -> count` */
export function buildChapterMentionCounts(
  chapters: readonly AtlasChapterInput[],
  entities: readonly AtlasEntity[]
): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>()
  for (const chapter of chapters) {
    const counts = new Map<string, number>()
    for (const entity of entities) {
      const count = countMentionsInChapter(entity, chapter.sentences)
      if (count > 0) counts.set(entity.id, count)
    }
    result.set(chapter.chapterKey, counts)
  }
  return result
}

/** 本章实体：实现放在 `src/utils/atlasView.ts`（渲染层同用），这里只 re-export */
export { entitiesForChapter } from '../../../src/utils/atlasView'

/** 按名称/别名查实体（包含匹配，用于搜索框与别名词典） */
export function findEntities(atlas: AtlasFile, query: string): AtlasEntity[] {
  const key = normalizeEntityName(query)
  if (!key) return []
  return atlas.entities.filter(
    (entity) =>
      normalizeEntityName(entity.name).includes(key) ||
      entity.aliases.some((alias) => normalizeEntityName(alias).includes(key))
  )
}

/**
 * 检索词扩展：问题里只出现别名时补标准名，只出现标准名时补一个别名。
 * 用于 `buildRetrievalQuery` 与正文搜索（「老张」也能命中「张三」）。
 */
export function expandQuery(atlas: AtlasFile, text: string, maxTerms = 4): string {
  if (!text.trim() || atlas.entities.length === 0) return text
  const additions: string[] = []
  for (const entity of atlas.entities) {
    const forms = [entity.name, ...entity.aliases].filter(Boolean)
    if (!forms.some((form) => text.includes(form))) continue
    if (!text.includes(entity.name)) {
      additions.push(entity.name)
    } else {
      const alias = entity.aliases.find((value) => value && !text.includes(value))
      if (alias) additions.push(alias)
    }
    if (additions.length >= maxTerms) break
  }
  if (additions.length === 0) return text
  const unique = [...new Set(additions)]
  return `${text} ${unique.join(' ')}`
}

/**
 * 共现关系：同章共同出现 → 一条边。
 * `weight = 共现章数 / min(两实体出现章数)`，低于 minWeight 丢弃。
 * 纯统计、可复算，不问模型（模型编造「师徒/因果」是幻觉高发区）。
 */
export function buildCooccurrence(
  chapters: readonly AtlasChapterInput[],
  entities: readonly AtlasEntity[],
  minWeight = 0.2
): AtlasRelation[] {
  const appears = new Map<string, Set<number>>()
  const pairs = new Map<string, Set<number>>()

  for (const chapter of chapters) {
    const present = entities.filter(
      (entity) => countMentionsInChapter(entity, chapter.sentences) > 0
    )
    for (const entity of present) {
      const set = appears.get(entity.id) ?? new Set<number>()
      set.add(chapter.chapterIndex)
      appears.set(entity.id, set)
    }
    for (let i = 0; i < present.length; i += 1) {
      for (let j = i + 1; j < present.length; j += 1) {
        const a = present[i].id
        const b = present[j].id
        const key = a < b ? `${a}|${b}` : `${b}|${a}`
        const set = pairs.get(key) ?? new Set<number>()
        set.add(chapter.chapterIndex)
        pairs.set(key, set)
      }
    }
  }

  const relations: AtlasRelation[] = []
  for (const [key, chapterSet] of pairs) {
    const [a, b] = key.split('|')
    const denominator = Math.min(appears.get(a)?.size ?? 0, appears.get(b)?.size ?? 0)
    if (denominator === 0) continue
    const weight = Math.round((chapterSet.size / denominator) * 100) / 100
    if (weight < minWeight) continue
    relations.push({
      a,
      b,
      kind: 'cooccur',
      weight,
      chapters: [...chapterSet].sort((x, y) => x - y)
    })
  }
  return relations.sort((x, y) => y.weight - x.weight)
}
