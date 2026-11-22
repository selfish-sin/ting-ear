/**
 * 知识库对账纯函数：比较 nmem 远程源 ↔ 本地账本 ↔ 向量库，
 * 产出每本书的真实同步状态 + 孤儿源列表。
 *
 * 纯函数设计：所有 IO 数据由调用方传入，便于单元测试。
 */
import type { NmemSourceInfo } from './nmem-bridge'
import type { BookSyncState, SyncStatusV2 } from './ingest-service'
import { parseBookIdFromSourceName, pickPreferredSource } from './source-name-utils'

/** 向量库元信息（从 vectors/{bookId}.json 提取，不加载全文） */
export interface KbVectorMeta {
  exists: boolean
  model?: string
  dimension?: number
  chunkCount?: number
  createdAt?: string
}

/** 每本书的知识库行（UI 渲染用） */
export interface KbBookRow {
  bookId: string
  title: string
  /** 远程真实状态：以 nmem listSources 为准 */
  remoteStatus: 'ready' | 'indexing' | 'failed' | 'missing' | 'unknown'
  /** 远程保留源（pickPreferredSource 选出）的 sourceId；missing/unknown 时无 */
  remoteSourceId?: string
  /** nmem 源版本号 */
  remoteVersion?: number
  /** failed 时的原因 */
  remoteError?: string
  /** 同 bookId 远程源数量 - 1（>0 表示有重复） */
  duplicateCount: number
  /** 本地账本（离线时作为参考） */
  local: BookSyncState | null
  /** 内容已变更：双边都有 fingerprint 且不等 → true */
  contentChanged: boolean
  /** 本地向量库元信息 */
  vector: KbVectorMeta
}

/** 对账结果 */
export interface KbReconcileResult {
  online: boolean
  checkedAt: string
  /** 离线时的错误信息 */
  error?: string
  /** 书架现存书的行 */
  rows: KbBookRow[]
  /** 远程有 [bookId=] 但书架无此书的源（孤儿） */
  orphans: NmemSourceInfo[]
  /** 远程源里 parseBookIdFromSourceName 解析不出 bookId 的（游离源）：用户在 nmem web 手动添加、未带 [bookId=] 标签的源。听伴识别不了、不会代管；仅展示 + 提示用户去 nmem 处理。 */
  unrecognized: NmemSourceInfo[]
}

/** buildReconcileModel 的输入 */
export interface ReconcileInput {
  online: boolean
  /** nmem 远程全量源（online 时） */
  sources: NmemSourceInfo[]
  /** 本地账本 */
  status: SyncStatusV2
  /** 书架索引（轻量，不含全文） */
  bookIndex: Array<{ id: string; fingerprint: string; sentenceCount: number; title?: string }>
  /** 书名查找（bookId → title） */
  bookTitles: Map<string, string>
  /** 向量库元信息（bookId → meta） */
  vectors: Map<string, KbVectorMeta>
  /** 离线时的错误信息 */
  error?: string
}

/**
 * 纯函数对账：根据远程源 + 本地账本 + 书架索引 + 向量元信息，
 * 产出每本书的真实状态和孤儿源列表。
 */
export function buildReconcileModel(input: ReconcileInput): KbReconcileResult {
  const { online, sources, status, bookIndex, bookTitles, vectors, error } = input
  const checkedAt = new Date().toISOString()

  // 离线：所有书远程状态 = unknown
  if (!online) {
    const rows: KbBookRow[] = bookIndex.map((entry) => {
      const bookId = entry.id
      const local = status[bookId] ?? null
      return {
        bookId,
        title: bookTitles.get(bookId) || entry.title || '未命名书籍',
        remoteStatus: 'unknown',
        duplicateCount: 0,
        local,
        contentChanged: false,
        vector: vectors.get(bookId) ?? { exists: false }
      }
    })
    return { online: false, checkedAt, error, rows, orphans: [], unrecognized: [] }
  }

  // 远程源按 bookId 分组
  const remoteGroups = new Map<string, NmemSourceInfo[]>()
  const orphanSources: NmemSourceInfo[] = []
  const unrecognizedSources: NmemSourceInfo[] = []
  const bookIdSet = new Set(bookIndex.map((e) => e.id))

  for (const src of sources) {
    const bookId = parseBookIdFromSourceName(src.name)
    if (!bookId) {
      // 源名里没有 [bookId=] 标签 → 不是听伴写入的源（用户在 nmem web 手动加的）
      unrecognizedSources.push(src)
      continue
    }
    if (!bookIdSet.has(bookId)) {
      // 书架无此书 → 孤儿
      orphanSources.push(src)
      continue
    }
    if (!remoteGroups.has(bookId)) remoteGroups.set(bookId, [])
    remoteGroups.get(bookId)!.push(src)
  }

  // 每本书一行
  const rows: KbBookRow[] = bookIndex.map((entry) => {
    const bookId = entry.id
    const local = status[bookId] ?? null
    const group = remoteGroups.get(bookId)
    const vector = vectors.get(bookId) ?? { exists: false }

    // 远程状态判断
    let remoteStatus: KbBookRow['remoteStatus'] = 'missing'
    let remoteSourceId: string | undefined
    let remoteVersion: number | undefined
    let remoteError: string | undefined
    let duplicateCount = 0

    if (group && group.length > 0) {
      duplicateCount = group.length - 1
      const preferred = pickPreferredSource(group, local?.sourceId)
      remoteSourceId = preferred.id
      switch (preferred.status) {
        case 'ready':
          remoteStatus = 'ready'
          break
        case 'processing':
        case 'pending':
          remoteStatus = 'indexing'
          break
        case 'failed':
          remoteStatus = 'failed'
          remoteError = preferred.error
          break
        default:
          remoteStatus = 'indexing'
      }
      remoteVersion = preferred.version
    }

    // 内容变更检测：双边都有 fingerprint 才判断
    const localFp = local?.fingerprint
    const shelfFp = entry.fingerprint
    const contentChanged = !!(localFp && shelfFp && localFp !== shelfFp)

    return {
      bookId,
      title: bookTitles.get(bookId) || entry.title || '未命名书籍',
      remoteStatus,
      remoteSourceId,
      remoteVersion,
      remoteError,
      duplicateCount,
      local,
      contentChanged,
      vector
    }
  })

  return {
    online: true,
    checkedAt,
    rows,
    orphans: orphanSources,
    unrecognized: unrecognizedSources
  }
}

/**
 * 账本自愈（reconcile 回写）：
 * 上传后 `ingestWholeBook` 只做一次性getSource核对——大书在 nmem 侧尚未索引完时，
 * 账本被写成 indexing 且再无机制更新（无轮询）；doSyncBook 又把 indexing 视为有效直接跳过，
 * 状态永久卡死。reconcile 拿到远程真相后在此计算修正项：
 *
 * - 远程 ready + 账本 indexing/submitting → 升级 searchable（sourceId 对齐远程保留源）；
 * - 远程 indexing/failed/missing → **不动**（missing 交 UI 提示 force 重传，不自动判死）；
 * - 账本无记录 → 不动（bookNeedsSync 已会判需同步）。
 */
export function computeLedgerCorrections(
  rows: KbBookRow[],
  now = new Date().toISOString()
): Record<string, BookSyncState> {
  const corrections: Record<string, BookSyncState> = {}
  for (const row of rows) {
    const local = row.local
    if (!local) continue
    if (local.status !== 'indexing' && local.status !== 'submitting') continue
    if (row.remoteStatus !== 'ready' || !row.remoteSourceId) continue
    corrections[row.bookId] = {
      ...local,
      sourceId: row.remoteSourceId,
      status: 'searchable',
      error: undefined,
      updatedAt: now
    }
  }
  return corrections
}
