import type { AiSourceRef, AiWebSourceRef } from '../global'

export function isAcademicWebSource(source: {
  provider?: string
  sourceType?: string
  kind?: string
}): boolean {
  if (source.kind === 'academic') return true
  if (source.provider === 'semantic-scholar' || source.provider === 'sciverse') return true
  const type = (source.sourceType || '').toLowerCase()
  return type.includes('学术') || type.includes('论文') || type.includes('scholar')
}

export function assignWebCiteKeys(sources: AiWebSourceRef[]): AiWebSourceRef[] {
  let web = 0
  let academic = 0
  return sources.map((source, index) => {
    const academicSource = isAcademicWebSource(source)
    const n = academicSource ? ++academic : ++web
    return {
      ...source,
      index: index + 1,
      kind: academicSource ? 'academic' : 'web',
      citeKey: `${academicSource ? 'A' : 'W'}${n}`
    }
  })
}

/**
 * 把 [1] / [W1] / [A1] / [M1] / [T1] / [K1] 变成可点 markdown 链接。
 * [T] 是本次口述、[K] 是认知记忆，各自独立命名空间，只有本轮带了材料才转换。
 */
export function withCitationLinks(
  content: string,
  sources: AiSourceRef[],
  webSources: AiWebSourceRef[] = [],
  /** 本轮注入的笔记条数；[M1]…[Mn] 之外的编号保持原文 */
  noteCount = 0,
  ask?: { transcriptCount?: number; memoryCount?: number }
): string {
  if (!content) return content
  const bookIndexes = new Set(sources.map((source) => source.index))
  const webKeys = new Set(
    webSources.map((source) => source.citeKey).filter((key): key is string => Boolean(key))
  )
  let next = content
  if (bookIndexes.size > 0) {
    next = next.replace(/\[(\d+)](?!\()/g, (match, value: string) => {
      const index = Number(value)
      return bookIndexes.has(index) ? `[${index}](#ting-ear-citation-${index})` : match
    })
  }
  if (webKeys.size > 0) {
    next = next.replace(/\[([WA]\d+)](?!\()/g, (match, key: string) => {
      return webKeys.has(key) ? `[${key}](#ting-ear-web-${key})` : match
    })
  }
  if (noteCount > 0) {
    next = next.replace(/\[M(\d+)](?!\()/g, (match, value: string) => {
      const index = Number(value)
      return index >= 1 && index <= noteCount ? `[M${index}](#ting-ear-note-M${index})` : match
    })
  }
  const transcriptCount = ask?.transcriptCount ?? 0
  if (transcriptCount > 0) {
    next = next.replace(/\[T(\d+)](?!\()/g, (match, value: string) => {
      const index = Number(value)
      return index >= 1 && index <= transcriptCount
        ? `[T${index}](#ting-ear-oral-T${index})`
        : match
    })
  }
  const memoryCount = ask?.memoryCount ?? 0
  if (memoryCount > 0) {
    next = next.replace(/\[K(\d+)](?!\()/g, (match, value: string) => {
      const index = Number(value)
      return index >= 1 && index <= memoryCount
        ? `[K${index}](#ting-ear-memory-K${index})`
        : match
    })
  }
  return next
}

export function findWebSource(
  webSources: AiWebSourceRef[] | undefined,
  citeKey: string
): AiWebSourceRef | undefined {
  return webSources?.find((source) => source.citeKey === citeKey)
}
