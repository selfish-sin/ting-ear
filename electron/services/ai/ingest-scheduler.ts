import { existsSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import type { BookData } from '../../../src/global'
import { bookContentFingerprint } from '../library-storage'
import {
  IngestService,
  bookContentHash,
  bookFullContent,
  isLegacyChapterState,
  type BookSyncState,
  type BookSyncStatus,
  type SyncStatusV2
} from './ingest-service'
import type { NmemBridge, NmemSourceInfo } from './nmem-bridge'
import { buildReconcileModel, computeLedgerCorrections, type KbReconcileResult } from './kb-reconcile'
import { readVectorMeta, type VectorMeta } from './vector-store'

/** 旧格式：{ bookId: { ingestedAt } } → 视为待核验 */
interface LegacyStatus {
  [bookId: string]: { ingestedAt: string }
}

function isLegacyIngestedAtStatus(data: unknown): data is LegacyStatus {
  if (!data || typeof data !== 'object') return false
  return Object.values(data as Record<string, unknown>).every(
    (v) =>
      v &&
      typeof v === 'object' &&
      'ingestedAt' in (v as Record<string, unknown>) &&
      !('chapters' in (v as Record<string, unknown>)) &&
      !('contentHash' in (v as Record<string, unknown>))
  )
}

function normalizeBookState(raw: unknown): BookSyncState | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Partial<BookSyncState> & { chapters?: BookSyncState['chapters'] }
  // 旧按章：无顶层 sourceId/contentHash
  if (value.chapters && typeof value.chapters === 'object' && !value.contentHash) {
    return {
      sourceId: '',
      contentHash: '',
      status: 'failed',
      error: '旧版按章导入，需整本重新同步',
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
      chapters: value.chapters
    }
  }
  if (typeof value.contentHash !== 'string') return undefined
  return {
    sourceId: typeof value.sourceId === 'string' ? value.sourceId : '',
    contentHash: value.contentHash,
    status:
      value.status === 'searchable' ||
      value.status === 'indexing' ||
      value.status === 'submitting' ||
      value.status === 'failed'
        ? value.status
        : 'indexing',
    error: typeof value.error === 'string' ? value.error : undefined,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
    fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : undefined
  }
}

/**
 * 知识库同步调度器 V4（纯手动）：
 * - 一书一源（整本正文一次上传），不再按章/页拆分
 * - **无自动同步**：导入不触发、无定时探针；只有用户显式动作才同步
 *   （书架右键/批量栏 kb:sync-books、AI 面板「同步本书」ai:nmem:ingest、知识库 tab）
 * - 本地 contentHash 是唯一重传依据：hash 匹配且状态正常 → 绝不重传、不查远程
 * - 不因远程验证失败而重传（避免 nmem 抖动/重启导致全量重新导入）
 * - 手动同步只传需要更新的书；force 才强制重传（对账显示「远程缺失」时 UI 走 force）
 * - 手动「去重知识库」清理历史重复源（纯手动，不改本地状态，不会触发重传）
 * - reconcile() 为知识库 tab 提供远程对账（真实状态），见 kb-reconcile.ts
 */
/** 从 source 显示名解析听伴 bookId（`… [bookId=uuid]`） */
export function parseBookIdFromSourceName(name: string): string | null {
  if (!name) return null
  const m = name.match(/\[bookId=([^\]]+)\]/)
  return m ? m[1] : null
}

/**
 * 同 bookId 多源时选保留哪一个：
 * 1) status=ready 优先
 * 2) version 更高优先（nmem v2/v3）
 * 3) 与 preferSourceId 一致的优先（本地状态记录的那条）
 * 4) id 字典序兜底（稳定）
 */
export function pickPreferredSource(
  list: NmemSourceInfo[],
  preferSourceId?: string
): NmemSourceInfo {
  const ranked = [...list].sort((a, b) => {
    const readyA = a.status === 'ready' ? 0 : 1
    const readyB = b.status === 'ready' ? 0 : 1
    if (readyA !== readyB) return readyA - readyB
    const verA = typeof a.version === 'number' ? a.version : 0
    const verB = typeof b.version === 'number' ? b.version : 0
    if (verA !== verB) return verB - verA
    if (preferSourceId) {
      if (a.id === preferSourceId && b.id !== preferSourceId) return -1
      if (b.id === preferSourceId && a.id !== preferSourceId) return 1
    }
    return a.id.localeCompare(b.id)
  })
  return ranked[0]
}

export class IngestScheduler {
  /**
   * per-book in-flight 锁：同一本书正在上传时，并发的 syncBook/tryIngest
   * 直接复用同一个 Promise，绝不重复向 nmem 提交。
   * 解决多条手动入口（书架/批量/AI 面板）并发导致的重复源。
   */
  private inflight = new Map<string, Promise<BookSyncState>>()
  /**
   * ingest-status.json 串行写队列：批量并行同步时若各自 load→改→save，
   * 后写会覆盖先写，导致「状态丢了 → 重传一遍 → nmem 升 v2」。
   */
  private statusWriteChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly getDataDir: () => string,
    private readonly nmem: NmemBridge,
    private readonly ingest: IngestService,
    private readonly loadBookById: (bookId: string) => Promise<BookData | null>,
    private readonly log: (level: 'info' | 'error', msg: string) => void,
    /**
     * 轻量书架索引（不含全文）。reconcile 对账用它做「内容已变更」指纹对比，
     * 避免为对账加载全部书全文。返回 { id, title, fingerprint, sentenceCount }[]。
     */
    private readonly getBookIndex: () => Array<{ id: string; title: string; fingerprint: string; sentenceCount: number }>
  ) {}

  private statusPath(): string {
    return join(this.getDataDir(), 'ingest-status.json')
  }

  /** 看板对账缓存：上次 reconcile 的完整快照，重启后打开看板先读它秒现再后台刷新 */
  private reconcileCachePath(): string {
    return join(this.getDataDir(), 'kb-dashboard-cache.json')
  }

  /**
   * 读看板缓存（打开知识库 tab 时先调，零网络秒现）。
   * 缺失/损坏/结构不符 → 返回 null，调用方回退到 overview+reconcile。
   */
  async loadReconcileCache(): Promise<KbReconcileResult | null> {
    try {
      if (!existsSync(this.reconcileCachePath())) return null
      const raw = JSON.parse(await readFile(this.reconcileCachePath(), 'utf-8'))
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rows)) return null
      return raw as KbReconcileResult
    } catch {
      return null
    }
  }

  /** 落盘看板缓存；失败只记日志，绝不抛给调用方 */
  private async saveReconcileCache(result: KbReconcileResult): Promise<void> {
    try {
      await writeFile(this.reconcileCachePath(), JSON.stringify(result, null, 2), 'utf-8')
    } catch (e) {
      this.log('error', `看板缓存落盘失败: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  async loadStatus(): Promise<SyncStatusV2> {
    try {
      if (existsSync(this.statusPath())) {
        const raw = JSON.parse(await readFile(this.statusPath(), 'utf-8'))
        if (isLegacyIngestedAtStatus(raw)) {
          this.log('info', '检测到旧版导入状态，将在下次探针时整本核验')
          return {}
        }
        const status: SyncStatusV2 = {}
        for (const [bookId, value] of Object.entries(raw as Record<string, unknown>)) {
          const normalized = normalizeBookState(value)
          if (normalized) status[bookId] = normalized
        }
        return status
      }
    } catch {
      /* ignore */
    }
    return {}
  }

  private async saveStatus(status: SyncStatusV2): Promise<void> {
    // 落盘时去掉 chapters 兼容字段，避免状态文件继续膨胀
    const clean: SyncStatusV2 = {}
    for (const [bookId, state] of Object.entries(status)) {
      clean[bookId] = {
        sourceId: state.sourceId,
        contentHash: state.contentHash,
        status: state.status,
        error: state.error,
        updatedAt: state.updatedAt,
        fingerprint: state.fingerprint
      }
    }
    await writeFile(this.statusPath(), JSON.stringify(clean, null, 2), 'utf-8')
  }

  /**
   * 串行合并写入单本书状态，避免多书并行 tryIngest 时互相覆盖。
   * 队列内：重新 load → 写入 bookId → save，保证其它书的状态不会丢。
   */
  private async updateBookStatus(bookId: string, state: BookSyncState): Promise<void> {
    const run = this.statusWriteChain.then(async () => {
      const current = await this.loadStatus()
      current[bookId] = state
      await this.saveStatus(current)
    })
    // 后续任务继续排队；当前失败不阻断队列
    this.statusWriteChain = run.then(
      () => undefined,
      () => undefined
    )
    await run
  }

  /**
   * 在串行队列内对整本账本做一次读-改-写。
   * dedupeSources / removeFromRemote 曾绕过队列直接 saveStatus，
   * 会与排队中的状态更新基于旧快照互相覆盖（丢状态 → 重传 → nmem 升版本）。
   */
  private async mutateStatus(mutator: (status: SyncStatusV2) => void): Promise<void> {
    const run = this.statusWriteChain.then(async () => {
      const current = await this.loadStatus()
      mutator(current)
      await this.saveStatus(current)
    })
    this.statusWriteChain = run.then(
      () => undefined,
      () => undefined
    )
    await run
  }

  /**
   * 删除同一 bookId 下除 keepSourceId 以外的所有 nmem 源（含历史 v1 孤儿）。
   * listSources 失败时退回只删 knownOldSourceId。
   */
  private async deleteSiblingSources(
    bookId: string,
    keepSourceId: string,
    knownOldSourceId?: string
  ): Promise<number> {
    if (!bookId || !keepSourceId) return 0
    let removed = 0
    let sources: NmemSourceInfo[] | null
    try {
      sources = await this.nmem.listSources()
    } catch {
      sources = null
    }

    if (sources) {
      for (const s of sources) {
        if (s.id === keepSourceId) continue
        if (parseBookIdFromSourceName(s.name) !== bookId) continue
        const ok = await this.nmem.deleteSource(s.id)
        if (ok) {
          removed++
          this.log('info', `已清理重复知识库源 ${s.id}（bookId=${bookId}）`)
        }
      }
      return removed
    }

    // list 失败：至少尝试删本地记得的旧 sourceId
    if (knownOldSourceId && knownOldSourceId !== keepSourceId) {
      const ok = await this.nmem.deleteSource(knownOldSourceId)
      if (ok) {
        removed++
        this.log('info', `已清理旧知识库源 ${knownOldSourceId}`)
      }
    }
    return removed
  }

  private getBookState(status: SyncStatusV2, bookId: string): BookSyncState | undefined {
    return status[bookId]
  }

  /**
   * 查询单本书知识库同步状态（供对话侧提示）：
   * - 账本有 sourceId 且 nmem 可达 → 调 getSource 核对远程确实存在
   * - 远程核对不到（404/解析失败）→ status='unknown'（账本可能过期，提示重新同步）
   * - nmem 离线/超时 → 信任本地账本，不打网络、不报错
   * 本地无记录 → 'none'，不触发任何网络调用。
   */
  async getBookIngestStatus(bookId: string): Promise<{
    status: 'none' | BookSyncStatus | 'unknown'
    sourceId?: string
    error?: string
    updatedAt?: string
  }> {
    if (!bookId) return { status: 'none' }
    const status = await this.loadStatus()
    const state = this.getBookState(status, bookId)
    if (!state || isLegacyChapterState(state) || !state.sourceId) {
      return { status: 'none', error: state?.error }
    }
    const base = {
      sourceId: state.sourceId,
      error: state.error,
      updatedAt: state.updatedAt
    }
    try {
      const remote = await this.nmem.getSource(state.sourceId)
      if (!remote) {
        return {
          status: 'unknown',
          ...base,
          error: '远程未找到该书源，可能已被删除，建议重新同步'
        }
      }
    } catch {
      // nmem 离线/超时：不假装在线，也不打断本地账本状态
    }
    return { status: state.status, ...base }
  }

  /** 判断一本书是否需要向 MDM 提交（无记录 / 失败 / 内容变了 / 旧按章状态） */
  private bookNeedsSync(book: BookData, state: BookSyncState | undefined): boolean {
    if (!bookFullContent(book)) return false
    if (!state) return true
    if (isLegacyChapterState(state)) return true
    if (state.status === 'failed') return true
    if (!state.sourceId) return true
    if (state.contentHash !== bookContentHash(book)) return true
    return false
  }

  /** 与 library-storage 的书架 contentFingerprint 完全同口径（复用同一函数，保证缓存可比） */
  private fingerprintOf(book: BookData): string {
    return bookContentFingerprint(book)
  }

  /**
   * 同步单本书：
   * - 内容未变且本地状态有效 → 直接信任本地，不查远程、不重传
   * - 内容变化/无记录/force → 整本上传；上传成功后清理旧 source（保证只有一份）
   * - per-book in-flight 锁：同一本书并发调用复用同一 Promise，绝不重复上传
   */
  async syncBook(book: BookData, options: { force?: boolean } = {}): Promise<BookSyncState> {
    const existing = this.inflight.get(book.id)
    if (existing) return existing
    const promise = this.doSyncBook(book, options).finally(() => {
      this.inflight.delete(book.id)
    })
    this.inflight.set(book.id, promise)
    return promise
  }

  private async doSyncBook(
    book: BookData,
    options: { force?: boolean }
  ): Promise<BookSyncState> {
    const status = await this.loadStatus()
    const existing = this.getBookState(status, book.id)
    const hash = bookContentHash(book)

    if (
      !options.force &&
      existing &&
      !isLegacyChapterState(existing) &&
      existing.contentHash === hash &&
      existing.sourceId &&
      (existing.status === 'searchable' || existing.status === 'indexing')
    ) {
      // 内容未变且本地状态有效：直接信任本地，不查远程。
      // 远程验证（listSources/getSource）不可靠——nmem 抖动或重启会返回不全，
      // 一旦据此重传，会触发「删旧源→重新索引→下次又判失效→再重传」的恶性循环，
      // 表现为每次打开都全量重新导入。远程若真丢失，用户可在知识库 tab 对账后 force 同步补救。
      return {
        sourceId: existing.sourceId,
        contentHash: hash,
        status: existing.status,
        updatedAt: existing.updatedAt,
        fingerprint: this.fingerprintOf(book)
      }
    }

    // 上传新内容；成功后按 bookId 清理所有兄弟源（不只删本地记得的 oldSourceId）。
    // 先传后删：上传失败时旧源仍在，避免知识库缓存丢失。
    // 状态写丢时 oldSourceId 为空，仍会靠 listSources 扫到同 bookId 的 v1 孤儿并删掉。
    const oldSourceId = existing?.sourceId
    const state = await this.ingest.ingestWholeBook(book)

    if (state.sourceId && state.status !== 'failed') {
      await this.deleteSiblingSources(book.id, state.sourceId, oldSourceId || undefined)
    }

    if (state.status === 'failed') {
      this.log('error', `知识库整本导入失败: ${book.title} — ${state.error || '未知错误'}`)
    } else {
      this.log(
        'info',
        `知识库整本导入完成: ${book.title}（source=${state.sourceId || '?'}, status=${state.status}）`
      )
    }
    // 记录同步时刻的书架指纹，供 reconcile 对账判断「内容已变更」
    state.fingerprint = this.fingerprintOf(book)
    return state
  }

  /** 即时尝试导入单本书（导书时调用）；force=true 时忽略「内容未变」预判强制重传（远程源丢失/状态 unknown 时用） */
  async tryIngest(book: BookData, options: { force?: boolean } = {}): Promise<boolean> {
    try {
      // 已同步且内容未变 → 直接成功，绝不重复上传（除非 force）
      if (!options.force) {
        const status = await this.loadStatus()
        if (!this.bookNeedsSync(book, status[book.id])) {
          this.log('info', `知识库已同步，跳过: ${book.title}`)
          return true
        }
      }

      const state = await this.syncBook(book, { force: options.force })
      // 串行写状态：批量并行导书时不会互相覆盖
      await this.updateBookStatus(book.id, state)
      return state.status !== 'failed'
    } catch {
      return false
    }
  }

  /**
   * 手动同步：
   * - 默认只同步「需要更新」的书（防重复），已同步的跳过
   * - force=true 时强制整本重传全部书
   * - 不自动去重（去重单独由「去重知识库」按钮触发，避免误删本地记录的 source）
   */
  async syncAll(options: { force?: boolean } = {}): Promise<{ synced: number; failed: number; skipped: number }> {
    const ids = this.getBookIndex().filter(entry => entry.sentenceCount > 0).map(entry => entry.id)
    const { synced, failed, skipped } = await this.syncBooksById(ids, options)
    return { synced, failed, skipped }
  }

  /**
   * 去重：按 bookId（source name / original_name 中的 [bookId=xxx]）分组，
   * 每组只保留 1 个 source（优先 ready → 高 version → 本地记录的 sourceId），删除多余副本。
   * 只处理 ting-ear 创建的源，不动其它。纯手动触发（设置页按钮）。
   * 会同步把本地 ingest-status 的 sourceId 改成保留的那条（不改 contentHash，不触发重传）。
   */
  async dedupeSources(): Promise<{ removed: number; kept: number; groups: number; scanned: number }> {
    const sources = await this.nmem.listSources()
    const localStatus = await this.loadStatus()
    const groups = new Map<string, NmemSourceInfo[]>()
    for (const s of sources) {
      const key = parseBookIdFromSourceName(s.name)
      if (!key) continue
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(s)
    }
    let removed = 0
    let kept = 0
    // 只合并「sourceId 实际变更」的书；整表旧快照合并会覆盖队列中其他书的新状态
    const sourceIdUpdates = new Map<string, string>()
    for (const [bookId, list] of groups) {
      const preferId = localStatus[bookId]?.sourceId
      const winner = pickPreferredSource(list, preferId)
      kept++
      for (const s of list) {
        if (s.id === winner.id) continue
        const ok = await this.nmem.deleteSource(s.id)
        if (ok) removed++
      }
      // 本地 sourceId 指向已删副本时，改到保留的那条，避免后续误删唯一源
      const local = localStatus[bookId]
      if (local && local.sourceId && local.sourceId !== winner.id) {
        sourceIdUpdates.set(bookId, winner.id)
      } else if (local && !local.sourceId && winner.id) {
        sourceIdUpdates.set(bookId, winner.id)
      }
    }
    if (sourceIdUpdates.size > 0) {
      await this.mutateStatus((current) => {
        // 与排队中的状态更新串行合并，防止整表旧快照覆盖丢状态
        for (const [bookId, sourceId] of sourceIdUpdates) {
          const local = current[bookId]
          if (local) {
            current[bookId] = { ...local, sourceId, updatedAt: new Date().toISOString() }
          }
        }
      })
    }
    if (removed > 0) {
      this.log(
        'info',
        `知识库去重完成: 扫描 ${sources.length} 个源，${groups.size} 本听伴书，删除 ${removed} 个重复源，保留 ${kept} 本`
      )
    } else {
      this.log(
        'info',
        `知识库去重: 扫描 ${sources.length} 个源，${groups.size} 本听伴书，无重复源`
      )
    }
    return { removed, kept, groups: groups.size, scanned: sources.length }
  }

  // ── 知识库对账（供设置「知识库」tab） ──────────────────────────

  /**
   * 本地即时总览（不打网络，<50ms）：书架全部书 + 本地账本 + 向量库元信息。
   * 供知识库 tab 打开即渲染，随后再异步调 reconcile() 补远程真实状态。
   * 返回 online:false 与 reconcile 结构兼容，前端据此显示「远程状态检查中」。
   */
  async overview(): Promise<{
    online: false
    checkedAt: string
    rows: Array<{
      bookId: string
      title: string
      local: BookSyncState | null
      vector: VectorMeta
    }>
  }> {
    const bookIndex = this.getBookIndex()
    const status = await this.loadStatus()
    // 书名只走轻量索引：绝不为拿书名加载全部书全文（394MB 同步读，看板 10s 轮询会放大成周期性主进程阻塞）
    const bookTitles = new Map<string, string>()
    for (const e of bookIndex) {
      bookTitles.set(e.id, e.title)
    }
    // 并行读向量元信息：260 本书串行 ~186ms，并行 ~4ms，保证看板秒开
    const vectors = new Map<string, VectorMeta>()
    await Promise.all(
      bookIndex.map(async (entry) => {
        vectors.set(entry.id, await readVectorMeta(this.getDataDir, entry.id))
      })
    )
    return {
      online: false,
      checkedAt: new Date().toISOString(),
      rows: bookIndex.map((entry) => ({
        bookId: entry.id,
        title: bookTitles.get(entry.id) || '未命名书籍',
        local: status[entry.id] ?? null,
        vector: vectors.get(entry.id) ?? { exists: false }
      }))
    }
  }

  /**
   * 远程对账：查询 nmem 全量源 + 本地账本 + 向量库，产出每本书真实状态。
   * nmem 离线时返回 { online: false } 并附本地账本参考。
   */
  async reconcile(): Promise<KbReconcileResult> {
    const bookIndex = this.getBookIndex()
    const status = await this.loadStatus()
    // 书名只走轻量索引：绝不为拿书名加载全部书全文（394MB 同步读，看板 10s 轮询会放大成周期性主进程阻塞）
    const bookTitles = new Map<string, string>()
    for (const e of bookIndex) {
      bookTitles.set(e.id, e.title)
    }

    // 向量元信息（并行读，避免大书架时拖慢对账）
    const vectors = new Map<string, VectorMeta>()
    await Promise.all(
      bookIndex.map(async (entry) => {
        vectors.set(entry.id, await readVectorMeta(this.getDataDir, entry.id))
      })
    )

    // 远程源
    let online = false
    let sources: NmemSourceInfo[] = []
    let error: string | undefined

    try {
      const health = await this.nmem.checkHealth()
      if (health.status === 'online') {
        online = true
        sources = await this.nmem.listSources()
      }
    } catch (e) {
      online = false
      error = e instanceof Error ? e.message : String(e)
    }

    const result = buildReconcileModel({
      online,
      sources,
      status,
      bookIndex,
      bookTitles,
      vectors,
      error
    })

    // 账本自愈：远程已 ready 但账本卡在 indexing/submitting（上传时一次性核对太早）→ 回写 searchable。
    // 走串行队列防与在途状态更新互相覆盖；离线（unknown）不产生修正项。
    if (online) {
      const corrections = computeLedgerCorrections(result.rows)
      const count = Object.keys(corrections).length
      if (count > 0) {
        await this.mutateStatus((current) => {
          for (const [bookId, state] of Object.entries(corrections)) {
            current[bookId] = state
          }
        })
        // 回写后行内 local 同步刷新，看板/缓存读到的即是修正后的账本
        for (const row of result.rows) {
          const fixed = corrections[row.bookId]
          if (fixed) row.local = fixed
        }
        this.log('info', `知识库对账回写: ${count} 本 indexing→searchable`)
      }
    }

    // 落盘缓存，下次重启打开看板时先秒现再后台刷新（SWR）
    await this.saveReconcileCache(result)
    return result
  }

  /**
   * 移除某书在远程的全部源（按 [bookId=] 匹配），并清除本地账本条目。
   * 任一步失败不清账本（保留现场供重试）。
   */
  async removeFromRemote(bookId: string): Promise<{ removed: number; error?: string }> {
    if (!bookId) return { removed: 0, error: 'bookId is empty' }
    let sources: NmemSourceInfo[]
    try {
      sources = await this.nmem.listSources()
    } catch (e) {
      return { removed: 0, error: e instanceof Error ? e.message : String(e) }
    }

    let removed = 0
    for (const s of sources) {
      if (parseBookIdFromSourceName(s.name) !== bookId) continue
      const ok = await this.nmem.deleteSource(s.id)
      if (ok) removed++
    }

    // 清除本地账本条目（走串行队列，防止与排队中的状态更新互相覆盖）
    await this.mutateStatus((status) => {
      delete status[bookId]
    })

    this.log('info', `知识库移除: ${bookId} → 删除 ${removed} 个远程源`)
    return { removed }
  }

  /**
   * 按 sourceId 批量删除远程源（孤儿清理等）。不动本地账本。
   */
  async deleteSourcesById(sourceIds: string[]): Promise<{ removed: number; failed: number }> {
    let removed = 0
    let failed = 0
    for (const id of sourceIds) {
      try {
        const ok = await this.nmem.deleteSource(id)
        if (ok) removed++
        else failed++
      } catch {
        failed++
      }
    }
    this.log('info', `知识库批量删源: ${sourceIds.length} 个 → 成功 ${removed}, 失败 ${failed}`)
    return { removed, failed }
  }

  /**
   * 按 bookIds 批量同步到知识库（书架右键/批量栏/知识库 tab 入口）。
   * 串行执行，单本失败不阻断其余。每本完成回调 onProgress。
   * 结果 semantics：ok=true + skipped=true → 已是最新（未发起上传）；ok=true → 真上传成功。
   */
  async syncBooksById(
    bookIds: string[],
    options: { force?: boolean } = {},
    onProgress?: (done: number, total: number, bookId: string, title: string, ok: boolean) => void
  ): Promise<{ synced: number; failed: number; skipped: number; results: Array<{ bookId: string; title: string; ok: boolean; skipped?: boolean; error?: string }> }> {
    const ids = [...new Set(bookIds)]
    const index = new Map(this.getBookIndex().map(entry => [entry.id, entry]))
    const results: Array<{ bookId: string; title: string; ok: boolean; skipped?: boolean; error?: string }> = []
    let synced = 0
    let failed = 0
    let skipped = 0
    const status = await this.loadStatus()

    for (let i = 0; i < ids.length; i++) {
      const bookId = ids[i]
      const entry = index.get(bookId)
      let title = entry?.title || '(未找到)'
      if (!entry) {
        results.push({ bookId, title, ok: false, error: '书籍不存在' })
        failed++
        onProgress?.(i + 1, ids.length, bookId, title, false)
        continue
      }
      const state = this.getBookState(status, bookId)
      const indexedHash = entry.fingerprint.match(/^([a-f0-9]{16})\|/)?.[1]
      // 完整匹配的轻量身份可直接跳过；旧记录缺 fingerprint 时读目标书复核正文 hash。
      if (!options.force && entry.sentenceCount > 0 && state?.sourceId &&
        state.status !== 'failed' && !isLegacyChapterState(state) &&
        indexedHash && state.contentHash === indexedHash &&
        state.fingerprint && state.fingerprint === entry.fingerprint) {
        results.push({ bookId, title, ok: true, skipped: true })
        skipped++
        onProgress?.(i + 1, ids.length, bookId, title, true)
        continue
      }
      try {
        // 每次仅保留一本全文；本轮结束后释放引用，未选书完全不读。
        const book = await this.loadBookById(bookId)
        if (!book) throw new Error('书籍文件不存在')
        title = book.title
        if (!options.force && !this.bookNeedsSync(book, state)) {
          results.push({ bookId, title, ok: true, skipped: true })
          skipped++
          onProgress?.(i + 1, ids.length, bookId, title, true)
          continue
        }
        const bookState = await this.syncBook(book, { force: options.force })
        await this.updateBookStatus(book.id, bookState)
        status[book.id] = bookState
        const ok = bookState.status !== 'failed'
        results.push({ bookId, title, ok, error: ok ? undefined : bookState.error })
        if (ok) synced++
        else failed++
        onProgress?.(i + 1, ids.length, bookId, title, ok)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log('error', `知识库同步失败 ${bookId}：${message}`)
        await this.updateBookStatus(bookId, {
          sourceId: state?.sourceId ?? '', contentHash: state?.contentHash ?? '',
          status: 'failed', error: message, updatedAt: new Date().toISOString(),
          fingerprint: entry.fingerprint
        }).catch(ledgerError => this.log('error', `同步失败状态落盘失败 ${bookId}：${String(ledgerError)}`))
        results.push({ bookId, title, ok: false, error: message })
        failed++
        onProgress?.(i + 1, ids.length, bookId, title, false)
      }
    }

    return { synced, failed, skipped, results }
  }
}
