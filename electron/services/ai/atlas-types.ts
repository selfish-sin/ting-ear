/**
 * 书籍索引（atlas）的类型与纯函数内核。
 *
 * 设计要点（见 docs/atlas-notes-design-2026-11-18.md）：
 * - 抽取输出是**行式 DSL**，不是 JSON：单行坏了只丢一行，不整章失败；
 * - 实体池是**书级**的（不绑章），章覆盖表记录哪些章抽过，导入校对稿后只重抽变化章；
 * - 归并只用「标准名相等 / 别名交叉命中」，不用裸子串规则（防止「张三」吞掉「张三丰」）。
 */

export const ATLAS_CACHE_VERSION = 1
/** 单章实体上限：宁少勿多，超出直接丢弃并在 dropped 里计数 */
export const ATLAS_MAX_ENTITIES_PER_CHAPTER = 40

// 类型定义在 src/global.d.ts（渲染层与主进程共用），这里只做 re-export 与纯函数
import type {
  AtlasChapterStatus,
  AtlasEntity,
  AtlasEntityKind,
  AtlasFile,
  AtlasRelation
} from '../../../src/global'
export type {
  AtlasChapterStatus,
  AtlasEntity,
  AtlasEntityKind,
  AtlasFile,
  AtlasRelation
} from '../../../src/global'

const KIND_BY_PREFIX: Record<string, AtlasEntityKind> = {
  P: 'person',
  C: 'concept',
  T: 'term',
  L: 'place',
  O: 'org'
}

const VALID_KINDS = new Set<AtlasEntityKind>(['person', 'concept', 'term', 'place', 'org'])

/** 单章抽取结果（还没进池） */
export interface ParsedEntity {
  name: string
  kind: AtlasEntityKind
  aliases: string[]
  definition: string
}

export interface ChapterMentionTarget {
  chapterIndex: number
  chapterKey: string
}

/** 名称归一：去空白、全角空格、统一小写（不做繁简转换，避免误合并） */
export function normalizeEntityName(name: string): string {
  return name.replace(/[\s\u3000]+/g, '').toLowerCase()
}

function dedupeNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed) continue
    const key = normalizeEntityName(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

/**
 * 解析模型输出的行式 DSL：
 *   `P|张三|老张,张先生|绸缎商之子`
 * 字段不足、类型前缀未知、名字过长、超过条数上限 → 计 dropped。
 */
export function parseEntityLines(
  raw: string,
  maxItems = ATLAS_MAX_ENTITIES_PER_CHAPTER
): { entities: ParsedEntity[]; dropped: number } {
  const entities: ParsedEntity[] = []
  const byName = new Map<string, ParsedEntity>()
  let dropped = 0

  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (!line) continue
    // 容错：模型常包代码块围栏或加序号
    line = line.replace(/^```[a-zA-Z]*$/, '').replace(/^```$/, '').replace(/^\d+[.、)]\s*/, '')
    if (!line) continue
    const parts = line.split('|').map((part) => part.trim())
    // 至少 3 段（类型|标准名|别名）；别名/定义可留空但分隔符要在，
    // 这条规则同时挡掉模型漏写字段的残行（如 `P|只有两段`）。
    if (parts.length < 3) {
      dropped += 1
      continue
    }
    const kind = KIND_BY_PREFIX[(parts[0] || '').toUpperCase()]
    const name = parts[1] || ''
    if (!kind || !name || name.length > 40) {
      dropped += 1
      continue
    }
    const aliases = dedupeNames((parts[2] || '').split(/[,，、;；]/)).slice(0, 6)
    const definition = (parts[3] || '').slice(0, 80)
    const key = normalizeEntityName(name)
    // 同一章内重复出现：合并别名，不占条数
    const existing = byName.get(key)
    if (existing) {
      existing.aliases = dedupeNames([...existing.aliases, ...aliases])
      if (!existing.definition && definition) existing.definition = definition
      continue
    }
    if (entities.length >= maxItems) {
      dropped += 1
      continue
    }
    const entity: ParsedEntity = { name, kind, aliases, definition }
    byName.set(key, entity)
    entities.push(entity)
  }

  return { entities, dropped }
}

/** 两个实体是否同一对象：标准名相等，或别名交叉命中（不做裸子串） */
function isSameEntity(
  entity: AtlasEntity,
  parsed: { name: string; aliases: readonly string[] }
): boolean {
  const entityName = normalizeEntityName(entity.name)
  const entityAliases = new Set(entity.aliases.map(normalizeEntityName))
  const parsedName = normalizeEntityName(parsed.name)
  const parsedAliases = new Set(parsed.aliases.map(normalizeEntityName))

  if (entityName === parsedName) return true
  if (entityAliases.has(parsedName)) return true
  if (parsedAliases.has(entityName)) return true
  for (const alias of parsedAliases) {
    if (entityAliases.has(alias)) return true
  }
  return false
}

function nextEntityId(pool: readonly AtlasEntity[], offset: number): string {
  let max = offset
  for (const entity of pool) {
    const match = /^e_(\d+)$/.exec(entity.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `e_${String(max + 1).padStart(4, '0')}`
}

/**
 * 把单章解析结果并入书级实体池（纯函数，返回新数组）。
 * 匹配到已有实体 → 合并别名/补定义/累加 mention；匹配不到 → 新建。
 * 若同时匹配到多个已有实体（别名交叉造成的重复），合并到第一个并移除其余。
 */
export function mergeEntities(
  parsed: readonly ParsedEntity[],
  existing: readonly AtlasEntity[],
  target: ChapterMentionTarget
): AtlasEntity[] {
  const pool = existing.map((entity) => ({
    ...entity,
    aliases: [...entity.aliases],
    mentions: entity.mentions.map((mention) => ({ ...mention }))
  }))

  const addMention = (entity: AtlasEntity): void => {
    const current = entity.mentions.find(
      (mention) => mention.chapterKey === target.chapterKey
    )
    if (current) {
      current.count += 1
      return
    }
    entity.mentions.push({
      chapterIndex: target.chapterIndex,
      chapterKey: target.chapterKey,
      count: 1
    })
    entity.firstChapter = Math.min(entity.firstChapter, target.chapterIndex)
  }

  for (const item of parsed) {
    const matches = pool.filter((entity) => isSameEntity(entity, item))
    if (matches.length === 0) {
      const entity: AtlasEntity = {
        id: nextEntityId(pool, 0),
        name: item.name,
        kind: item.kind,
        aliases: [...item.aliases],
        definition: item.definition,
        firstChapter: target.chapterIndex,
        mentions: []
      }
      addMention(entity)
      pool.push(entity)
      continue
    }

    const [head, ...rest] = matches
    if (rest.length > 0) {
      // 别名交叉把多个已有实体指向同一对象：合并到第一个，其余从池中移除
      for (const other of rest) {
        head.aliases = dedupeNames([...head.aliases, other.name, ...other.aliases])
        head.definition = head.definition || other.definition
        head.firstChapter = Math.min(head.firstChapter, other.firstChapter)
        for (const mention of other.mentions) {
          const current = head.mentions.find((item2) => item2.chapterKey === mention.chapterKey)
          if (current) current.count += mention.count
          else head.mentions.push({ ...mention })
        }
        const index = pool.indexOf(other)
        if (index >= 0) pool.splice(index, 1)
      }
    }
    head.aliases = dedupeNames([...head.aliases, ...item.aliases])
    head.definition = head.definition || item.definition
    addMention(head)
  }

  return pool
}

/** 用确定性统计覆盖每章出现次数（模型不给次数） */
export function recountMentions(
  entities: readonly AtlasEntity[],
  counts: Map<string, Map<string, number>>
): AtlasEntity[] {
  return entities.map((entity) => ({
    ...entity,
    mentions: entity.mentions.map((mention) => {
      const chapterCounts = counts.get(mention.chapterKey)
      const count = chapterCounts?.get(entity.id)
      return typeof count === 'number' ? { ...mention, count } : mention
    })
  }))
}

function isKind(value: unknown): value is AtlasEntityKind {
  return typeof value === 'string' && VALID_KINDS.has(value as AtlasEntityKind)
}

/**
 * 容错归一化落盘文件：字段缺失补默认，非法实体丢弃；
 * 版本高于当前也尽量读（与大纲缓存同一策略：禁止因版本不等就整文件作废）。
 */
export function normalizeAtlasFile(raw: unknown, bookId: string): AtlasFile | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.entities)) return null

  const entities: AtlasEntity[] = []
  for (const item of record.entities) {
    if (!item || typeof item !== 'object') continue
    const entity = item as Record<string, unknown>
    const name = typeof entity.name === 'string' ? entity.name.trim() : ''
    if (!name || !isKind(entity.kind)) continue
    const aliases = Array.isArray(entity.aliases)
      ? dedupeNames(entity.aliases.filter((alias): alias is string => typeof alias === 'string'))
      : []
    const mentions = Array.isArray(entity.mentions)
      ? entity.mentions
          .filter((mention): mention is Record<string, unknown> => Boolean(mention) && typeof mention === 'object')
          .map((mention) => ({
            chapterIndex: typeof mention.chapterIndex === 'number' ? mention.chapterIndex : 0,
            chapterKey: typeof mention.chapterKey === 'string' ? mention.chapterKey : '',
            count: typeof mention.count === 'number' ? mention.count : 0
          }))
          .filter((mention) => mention.chapterKey !== '')
      : []
    entities.push({
      id: typeof entity.id === 'string' && entity.id ? entity.id : `e_${entities.length + 1}`,
      name,
      kind: entity.kind,
      aliases,
      definition: typeof entity.definition === 'string' ? entity.definition : '',
      firstChapter: typeof entity.firstChapter === 'number' ? entity.firstChapter : 0,
      mentions
    })
  }

  const relations: AtlasRelation[] = []
  if (Array.isArray(record.relations)) {
    for (const item of record.relations) {
      if (!item || typeof item !== 'object') continue
      const relation = item as Record<string, unknown>
      if (typeof relation.a !== 'string' || typeof relation.b !== 'string') continue
      relations.push({
        a: relation.a,
        b: relation.b,
        kind: 'cooccur',
        weight: typeof relation.weight === 'number' ? relation.weight : 0,
        chapters: Array.isArray(relation.chapters)
          ? relation.chapters.filter((value): value is number => typeof value === 'number')
          : []
      })
    }
  }

  const chapterStatus: Record<string, AtlasChapterStatus> = {}
  if (record.chapterStatus && typeof record.chapterStatus === 'object') {
    for (const [key, value] of Object.entries(record.chapterStatus as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const status = value as Record<string, unknown>
      if (status.status !== 'extracted' && status.status !== 'failed') continue
      chapterStatus[key] = {
        status: status.status,
        contentHash: typeof status.contentHash === 'string' ? status.contentHash : '',
        entityCount: typeof status.entityCount === 'number' ? status.entityCount : 0,
        extractedAt: typeof status.extractedAt === 'string' ? status.extractedAt : '',
        ...(typeof status.error === 'string' ? { error: status.error } : {})
      }
    }
  }

  return {
    version: typeof record.version === 'number' ? record.version : ATLAS_CACHE_VERSION,
    bookId: typeof record.bookId === 'string' && record.bookId ? record.bookId : bookId,
    contentHash: typeof record.contentHash === 'string' ? record.contentHash : '',
    generatedAt: typeof record.generatedAt === 'string' ? record.generatedAt : '',
    entities,
    relations,
    chapterStatus
  }
}

/** 正文变了（清洗重跑 / 校对稿导入 / 切除空格）→ 索引整体过期 */
export function isAtlasStale(file: AtlasFile, contentHash: string): boolean {
  if (!contentHash) return false
  return Boolean(file.contentHash) && file.contentHash !== contentHash
}

export function createEmptyAtlas(bookId: string, contentHash: string): AtlasFile {
  return {
    version: ATLAS_CACHE_VERSION,
    bookId,
    contentHash,
    generatedAt: new Date().toISOString(),
    entities: [],
    relations: [],
    chapterStatus: {}
  }
}
