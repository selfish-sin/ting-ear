/**
 * 全库检索（侧栏「对话」页，无书上下文）：
 * nmem 全局检索（/memories/search 本就无 bookId 过滤，覆盖全部已同步书）
 * ‖ 全部本地向量库（每库一个 rank list；与当前嵌入模型不兼容的库由 vector-store 报 VectorCompatError，跳过）
 * → RRF 倒数排名融合（跨源分数不可比，只用排名；同内容前 100 字跨源叠加）。
 */
import type { NmemMemory } from './nmem-bridge'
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
}

/** 从来源标签（`[bookId=..][ch=N] 章名` / `书名 [bookId=..]`）提取 bookId */
export function extractSourceBookId(source: string): string | null {
  const match = /\[bookId=([^\]]+)\]/.exec(source)
  return match ? match[1] : null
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
  const perBookTopK = Math.max(1, Math.min(env.perBookTopK ?? 6, limit))
  const maxChars = env.maxChars ?? 12000
  const bookFilter = env.bookFilter

  // 指定书时 nmem 是「全局取回后过滤」：不过量取回的话，全局 top-N 可能几乎全来自圈外书，
  // 过滤后所剩无几（269 本里圈 3 本 ≈ 98% 命中被丢）。放大取回窗口，融合截断仍由 limit 把关。
  const nmemFetchLimit = bookFilter ? Math.min(limit * 8, 200) : limit

  const nmemPromise = env.nmemEnabled
    ? env.nmemSearch(query, nmemFetchLimit, signal).then(
        (memories) =>
          memories
            .map(
              (m): GlobalMemory => ({
                id: m.id,
                content: m.content,
                source: m.source,
                score: m.score
              })
            )
            // 指定书：nmem 无 bookId 过滤参数，按来源标签后过滤
            .filter((m) => !bookFilter || bookFilter.has(extractSourceBookId(m.source) ?? '')),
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
      if (results.length > 0) {
        lists.push(
          results.map((r, i) => ({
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
  const fused = rrfFuse([nmem, ...local], limit)
  // 指定书 = 用户手动圈定，只过滤不聚焦；未指定时按书自动聚焦到最相关前 K 本
  return bookFilter ? fused : focusBooksByRelevance(fused, env.maxBooks ?? 6)
}