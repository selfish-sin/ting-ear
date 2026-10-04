/**
 * 适配器公共工具：容错提取 + 统一映射 + 低信息量判定。
 *
 * 「低信息量」的必要性（2026-10 实测）：Firecrawl 的 `description` 常只有 80~150 字符，
 * 秘塔实测 3 条里 2 条 `snippet` 为空。这类结果灌进上下文会**白占 `text-budget` 配额**
 * 却没带来信息，所以全空时让编排层换源。
 */
import type { WebSearchResult } from '../ai/web-search-service'
import type { AdapterParseOutput } from './types'

/** 单条 snippet 注入上限（与旧实现一致，防止单条吃掉上下文） */
export const SNIPPET_MAX = 3000

/** 低于此长度视为「信息量不足」，用标题兜底并打标记 */
export const LOW_INFO_THRESHOLD = 120

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function dig(root: unknown, path: string[]): unknown {
  let cur = root
  for (const key of path) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

/** 多候选字段路径提取数组（防服务商改结构）；按优先级取第一个命中的数组 */
export function pickArray(raw: unknown, paths: string[][]): unknown[] {
  for (const path of paths) {
    const value = dig(raw, path)
    if (Array.isArray(value)) return value
  }
  return []
}

/** 同上，但区分「命中了空数组」与「完全没这个字段」（编排层据此判 0 条 vs parse-failed） */
export function pickArrayFound(
  raw: unknown,
  paths: string[][]
): { list: unknown[]; found: boolean } {
  for (const path of paths) {
    const value = dig(raw, path)
    if (Array.isArray(value)) return { list: value, found: true }
  }
  return { list: [], found: false }
}

/** 多候选字段路径提取标量 */
export function pickString(raw: unknown, paths: string[][]): string {
  for (const path of paths) {
    const value = textOf(dig(raw, path))
    if (value) return value
  }
  return ''
}

/** 多候选字段路径提取数字（如额度消耗） */
export function pickNumber(raw: unknown, paths: string[][]): number | undefined {
  for (const path of paths) {
    const value = dig(raw, path)
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
      return Number(value)
    }
  }
  return undefined
}

/** 字段名候选表（各源响应结构不同，共用一个映射器即可） */
export interface EntryFieldPaths {
  title: string[][]
  url: string[][]
  snippet: string[][]
}

export interface MapEntriesOptions {
  raw: unknown
  fields: EntryFieldPaths
  maxResults: number
  /** 结果数组的候选路径（默认 `results`，各源可覆盖） */
  listPaths?: string[][]
  provider: string
  /** 统一来源类型标签；缺省按 URL 域名分类 */
  sourceType?: string
  /** 附加静态字段（如 providerDetail） */
  extra?: Partial<WebSearchResult>
}

/**
 * 通用条目映射（脏值过滤 + 摘要截断 + 低信息量判定 + 条数截断）。
 * 空摘要用标题兜底；若**所有**条目都低信息量 → `allLowInformation: true`。
 */
export function mapEntries(options: MapEntriesOptions): AdapterParseOutput {
  const { raw, fields, maxResults, listPaths = [['results']], provider, sourceType, extra } = options
  const { list, found } = pickArrayFound(raw, listPaths)
  const results: WebSearchResult[] = []
  let lowInfoCount = 0

  for (const item of list) {
    if (results.length >= maxResults) break
    const title = pickString(item, fields.title)
    const url = pickString(item, fields.url)
    const rawSnippet = pickString(item, fields.snippet)
    if (!title && !url && !rawSnippet) continue

    if (rawSnippet.length < LOW_INFO_THRESHOLD) lowInfoCount += 1

    results.push({
      title: title || url || '未命名来源',
      url,
      snippet: (rawSnippet || title).slice(0, SNIPPET_MAX),
      provider: provider as WebSearchResult['provider'],
      sourceType: sourceType || classifyUrlType(url) || '网页',
      ...extra
    })
  }

  return {
    results,
    listFound: found,
    allLowInformation: results.length > 0 && lowInfoCount === results.length
  }
}

/**
 * 根据域名粗分类型，便于 UI 标签展示。
 * 原先在 `web-search-service.ts`，为避免「两处分类逻辑分叉」迁到这里单点；
 * 旧路径由 `web-search-service.ts` re-export 保持兼容。
 */
export function classifyUrlType(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (host.includes('pubmed') || host.includes('nih.gov')) return '学术数据库'
    if (host.includes('arxiv.org')) return '学术预印本'
    if (host.includes('wikipedia') || host.includes('wiki')) return '百科'
    if (
      host.includes('xinhua') ||
      host.includes('people.com.cn') ||
      host.includes('bbc.') ||
      host.includes('reuters') ||
      host.includes('nytimes')
    ) {
      return '权威新闻'
    }
    if (host.includes('github.com') || host.includes('stackoverflow')) return '技术社区'
    if (host.endsWith('.gov') || host.endsWith('.gov.cn')) return '政府网站'
    if (host.endsWith('.edu') || host.endsWith('.edu.cn')) return '教育机构'
    return '网页'
  } catch {
    return '网页'
  }
}
