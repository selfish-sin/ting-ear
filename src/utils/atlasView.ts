import type { AtlasEntity, AtlasFile } from '../global'

/**
 * 本章实体（渲染层单点）：主进程 `atlas-index` 也 re-export 这个函数，避免两份实现。
 * `avoidSpoiler`（默认开）只返回首次出现不晚于当前章的实体，与现有防剧透语义一致。
 */
export function entitiesForChapter(
  atlas: AtlasFile | null | undefined,
  chapterIndex: number,
  options: { avoidSpoiler?: boolean } = {}
): AtlasEntity[] {
  if (!atlas) return []
  const avoidSpoiler = options.avoidSpoiler !== false
  return atlas.entities
    .filter((entity) => entity.mentions.some((mention) => mention.chapterIndex === chapterIndex))
    .filter((entity) => !avoidSpoiler || entity.firstChapter <= chapterIndex)
    .sort((a, b) => {
      const countA = a.mentions.find((m) => m.chapterIndex === chapterIndex)?.count ?? 0
      const countB = b.mentions.find((m) => m.chapterIndex === chapterIndex)?.count ?? 0
      if (countB !== countA) return countB - countA
      return a.firstChapter - b.firstChapter
    })
}

const KIND_LABELS: Record<AtlasEntity['kind'], string> = {
  person: '人物',
  concept: '概念',
  term: '术语',
  place: '地点',
  org: '组织'
}

export function atlasKindLabel(kind: AtlasEntity['kind']): string {
  return KIND_LABELS[kind] || '其他'
}

/** 实体在全书出现过的章号（升序） */
export function chaptersOfEntity(entity: AtlasEntity): number[] {
  return [...new Set(entity.mentions.map((mention) => mention.chapterIndex))].sort((a, b) => a - b)
}

/**
 * 搜索词扩展：查询命中实体的标准名或别名时，把整组名称都作为候选词。
 * 「老张」也能搜到正文里只写「张三」的句子（返回小写候选，供逐句 includes）。
 */
export function expandSearchTerms(
  atlas: AtlasFile | null | undefined,
  query: string
): string[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return []
  const terms = new Set<string>([normalized])
  if (!atlas) return [...terms]
  for (const entity of atlas.entities) {
    const forms = [entity.name, ...entity.aliases].filter(Boolean)
    const hit = forms.some((form) => {
      const lower = form.toLowerCase()
      return lower.includes(normalized) || normalized.includes(lower)
    })
    if (!hit) continue
    for (const form of forms) terms.add(form.toLowerCase())
  }
  return [...terms]
}
