/**
 * 全库检索（侧栏「对话」页，无书上下文）：
 * nmem 全局检索（/memories/search 本就无 bookId 过滤，覆盖全部已同步书）
 * ‖ 全部本地向量库（每库一个 rank list；与当前嵌入模型不兼容的库由 vector-store 报 VectorCompatError，跳过）
 * → RRF 倒数排名融合（跨源分数不可比，只用排名；同内容前 100 字跨源叠加）。
 */
import { extractNmemSourceId, type NmemMemory } from './nmem-bridge'
import { listVectorBookIds, searchBookVectors, VectorCompatError } from './vector-store'

export interface GlobalMemory {
  id: string
  content: string
  source: string
  score: number
}

/**
 * RRF（Reciprocal Rank Fusion）：把若干「按 score 降序」的候选列表融合为一条最终列表。
 * 与书内双源 RRF 同参数（k=60）；同内容（前 100 字）跨列表叠加——共识加权。
 */
export function rrfFuse(lists: GlobalMemory[][], limit: number, k = 60): GlobalMemory[] {
  const fused = new Map<string, GlobalMemory>()
  for (const items of lists) {
    const sorted = [...items].sort((a, b) => b.score - a.score)
    sorted.forEach((item, rank) => {
      const key = item.content.slice(0, 100)
      const contribution = 1 / (k + rank + 1)
      const existing = fused.get(key)
      if (existing) existing.score += contribution
      else fused.set(key, { ...item, score: contribution })
    })
  }
  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit)
}

export interface GlobalRetrieveEnv {
  /** nmem 开关（settings.nmem.enabled） */
  nmemEnabled: boolean
  nmemSearch: (query: string, limit: number, signal: AbortSignal) => Promise<NmemMemory[]>
  /** 当前 embedding 是否已配置（远程或本地） */
  embedReady: boolean
  /** 对查询文本生成一条查询向量 */
  embedText: (query: string, signal: AbortSignal) => Promise<number[]>
  getDataDir: () => string
  /** 每库 topK（默认 6）；最终结果条数仍由 limit 决定 */
  perBookTopK?: number
  maxChars?: number
  minScoreRatio?: number | null
  expectedModel?: string
  onRetrievalError?: (message: string) => void
  /** 指定书过滤（用户圈定范围）：nmem 结果按标签后过滤，本地只遍历这些库 */
  bookFilter?: Set<string>
  /** 自动选书按书聚焦：融合后按书聚合只保留最相关前 K 本（bookFilter 存在时不生效——已手动圈定） */
  maxBooks?: number
  /**
   * 书源索引 srcId → original_name（含 `[bookId=`），由 nmem.loadBookSourceIndex 提供。
   * 非空 = 启用「仅书」白名单（用户拍板）：非书源排除并计数；null/缺省 = 不启用，降级为标签文本过滤。
   */
  bookSourceIndex?: ReadonlyMap<string, string> | null
  /** 非书源被排除后回调（透明：计数 + 示例来源），供 trace/日志展示 */
  onExcluded?: (info: { count: number; sampleSource?: string }) => void
  /** 本地向量绝对 cosine 地板（列表级硬过滤 + 透传 searchVectors），全库缺省 0.45 */
  minAbsoluteScore?: number
}

/** 从来源标签（`[bookId=..][ch=N] 章名` / `书名 [bookId=..]`）提取 bookId */
export function extractSourceBookId(source: string): string | null {
  const match = /\[bookId=([^\]]+)\]/.exec(source)
  return match ? match[1] : null
}

/**
 * 「仅书」分类：来源是否属于书源（含 `[bookId=` 标签，或经 bookSourceIndex 由 srcId 解析）。
 * 非书源（AI 笔记/知识卡片等，占 nmem 源约 70%）返回 null——全库检索时排除并计数（用户拍板「仅书」）。
 */
export function classifyNmemSource(
  source: string,
  index: ReadonlyMap<string, string> | null | undefined
): { bookId: string } | null {
  const viaLabel = extractSourceBookId(source)
  if (viaLabel) return { bookId: viaLabel }
  const sourceId = extractNmemSourceId(source)
  if (sourceId && index) {
    const label = index.get(sourceId)
    if (!label) return null
    const bookId = extractSourceBookId(label)
    // 索引只收含 [bookId= 的源；label 解析不出 bookId 属异常，宁排除不混入
    return bookId ? { bookId } : null
  }
  return null
}

/**
 * 按书聚焦：融合列表（已按分数降序）里按首次出现顺序收集 bookId，
 * 只保留最相关前 K 本的条目；无 bookId 的条目（非书源）始终保留。
 */
export function focusBooksByRelevance(items: GlobalMemory[], maxBooks: number): GlobalMemory[] {
  if (!Number.isFinite(maxBooks) || maxBooks < 1) return items
  const kept = new Set<string>()
  const out: GlobalMemory[] = []
  for (const item of items) {
    const bookId = extractSourceBookId(item.source)
    if (!bookId || kept.has(bookId)) {
      out.push(item)
      continue
    }
    if (kept.size >= maxBooks) continue
    kept.add(bookId)
    out.push(item)
  }
  return out
}

/**
 * 全库检索编排：nmem 全局 + 全部本地向量库并行，RRF 融合。
 * - 任一源失败不阻断另一源（降级走 onRetrievalError 记录）；
 * - nmem 命中带 resolveMemorySourceLabels 解析后的 `书名 [bookId=..]` 标签；
 * - 本地命中标签 `[bookId=..][ch=N] 章名`（parseSourceMetadata 可解析），引用展示书名/章名。
 */
export async function retrieveGlobal(
  query: string,
  limit: number,
  signal: AbortSignal,
  env: GlobalRetrieveEnv
): Promise<GlobalMemory[]> {
  const perBookTopK = Math.max(1, Math.min(env.perBookTopK ?? 3, limit))
  const maxChars = env.maxChars ?? 12000
  const bookFilter = env.bookFilter
  const bookSourceIndex = env.bookSourceIndex
  const minAbsoluteScore = env.minAbsoluteScore ?? 0.45

  // 无书语境默认 limit=topK(6)：nmem「全局 top-N」几乎全来自最先被索引的书，本地每书又只有 3 槽——
  // 窗口太窄是「第一步选的书与问题不相关」的根因之一。取回与融合都用更大候选池，最终按 limit 截回，
  // 让多本书公平竞争。指定书时保留 8 倍窗口（全局 top-N 可能全来自圈外书，过滤后所剩无几）。
  const nmemFetchLimit = Math.min(Math.max(limit * 6, 40), bookFilter ? 200 : 120)
  const excluded: { count: number; sampleSource?: string } = { count: 0 }

  const nmemPromise = env.nmemEnabled
    ? env.nmemSearch(query, nmemFetchLimit, signal).then(
        (memories) =>
          memories.flatMap((m): GlobalMemory[] => {
            const base: GlobalMemory = {
              id: m.id,
              content: m.content,
              source: m.source,
              score: m.score
            }
            // 「仅书」白名单：索引在场时按分类剔除非书源（计数可见）；缺席降级为标签文本过滤（aiHandlers 会提示）
            if (bookSourceIndex) {
              const cls = classifyNmemSource(base.source, bookSourceIndex)
              if (!cls) {
                excluded.count += 1
                if (!excluded.sampleSource) excluded.sampleSource = base.source.slice(0, 80)
                return []
              }
              // 白名单判定为书源但 source 仍是 src_id（resolve 未命中）：用索引 original_name 改写，
              // 否则下游 buildSourceRefs 的 parseSourceMetadata 解析不出 [bookId= 又会整条丢弃——
              // 正是「trace 说命中 N 条、模型实际 0 证据」的最后一环。
              if (!base.source.includes('[bookId=')) {
                const sourceId = extractNmemSourceId(base.source)
                const label = sourceId ? bookSourceIndex.get(sourceId) : undefined
                if (label) base.source = label.trim()
              }
              return !bookFilter || bookFilter.has(cls.bookId) ? [base] : []
            }
            return !bookFilter || bookFilter.has(extractSourceBookId(base.source) ?? '')
              ? [base]
              : []
          }),
        (error) => {
          env.onRetrievalError?.(error instanceof Error ? error.message : String(error))
          return [] as GlobalMemory[]
        }
      )
    : Promise.resolve([] as GlobalMemory[])

  const localPromise = (async (): Promise<GlobalMemory[][]> => {
    if (!env.embedReady || signal.aborted) return []
    let bookIds = listVectorBookIds(env.getDataDir)
    if (bookFilter) bookIds = bookIds.filter((id) => bookFilter.has(id))
    if (bookIds.length === 0) return []
    let queryVec: number[]
    try {
      queryVec = await env.embedText(query, signal)
    } catch (error) {
      env.onRetrievalError?.(`嵌入失败：${error instanceof Error ? error.message : String(error)}`)
      return []
    }
    const lists: GlobalMemory[][] = []
    // 顺序遍历：进程内 cosine，且各库向量已有缓存；信号中断即停
    for (const bookId of bookIds) {
      if (signal.aborted) break
      const results = await searchBookVectors(
        env.getDataDir,
        bookId,
        queryVec,
        perBookTopK,
        maxChars,
        {
          minScoreRatio: env.minScoreRatio ?? undefined,
          minAbsoluteScore,
          expectedModel: env.expectedModel
        }
      ).catch((error) => {
        // 模型/维度不兼容或库文件损坏：跳过该库，不阻断全库检索（不静默：错误可见）
        env.onRetrievalError?.(
          error instanceof VectorCompatError
            ? `本地向量库跳过（不兼容）：${error.message}`
            : error instanceof Error
              ? `本地向量库 ${bookId} 检索失败：${error.message}`
              : String(error)
        )
        return []
      })
      // 列表级绝对地板：弱相关书直接踢出融合池（searchVectors 的地板只能滤 top-1 之后的条数）
      const kept = results.filter((r) => r.score >= minAbsoluteScore)
      if (kept.length > 0) {
        lists.push(
          kept.map((r, i) => ({
            id: `vec-${bookId}-${i}`,
            content: r.text,
            source: `[bookId=${bookId}][ch=${r.chapter}] ${r.chapterTitle}`,
            score: r.score
          }))
        )
      }
    }
    return lists
  })()

  const [nmem, local] = await Promise.all([nmemPromise, localPromise])
  // 融合窗口 ≥ max(limit*2,12)：候选池大于最终条数，按书聚焦时多本书才都有机会
  const fused = rrfFuse([nmem, ...local], Math.max(limit * 2, 12))
  if (excluded.count > 0) {
    env.onExcluded?.({
      count: excluded.count,
      ...(excluded.sampleSource ? { sampleSource: excluded.sampleSource } : {})
    })
  }
  // 指定书 = 用户手动圈定，只过滤不聚焦；未指定时按书自动聚焦到最相关前 K 本，再按 limit 截回
  const focused = bookFilter ? fused : focusBooksByRelevance(fused, env.maxBooks ?? 6)
  return focused.slice(0, limit)
}