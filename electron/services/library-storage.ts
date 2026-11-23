/**
 * 书架分片存储：
 * - library/index.json     轻量目录（书架列表）
 * - library/books/{id}.json 单书全文（句子/结构，低频写）
 * - progress.json          阅读进度 + timeMap（高频、小文件）
 *
 * 兼容：若尚无 library/，首次加载从 books.json 迁移。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  unlinkSync,
  statSync,
  copyFileSync
} from 'fs'
import { writeFile, unlink, mkdir } from 'fs/promises'
import { join } from 'path'
import { createHash, randomUUID } from 'crypto'
import type { BookData } from '../../src/global'
import {
  normalizeAndHealBook,
  normalizeBookCollection,
  normalizeBookData
} from '../../src/utils/bookData'
import { bookContentFingerprint } from '../../src/utils/contentHash'
import { normalizeProgressMap } from '../utils/progress-map'

export interface BookProgressRecord {
  currentSentenceIndex: number
  currentChapterIndex: number
  progressPercent: number
  lastReadAt: string
  isCompleted?: boolean
  timeMap?: number[]
}

export interface LibraryIndexEntry {
  id: string
  title: string
  author: string
  coverPath?: string
  coverSource?: BookData['coverSource']
  format: string
  filePath: string
  sentenceCount: number
  chapterCount: number
  addedAt: string
  /** 知识库内容身份；不能作为完整持久化的变更判据 */
  contentFingerprint: string
  /** 全部非进度字段的持久化摘要；旧索引首次保存时补齐 */
  persistenceFingerprint?: string
}

/** 书架卡片展示的最小数据集（不含 sentences/chapters 重数据） */
export interface ShelfEntry {
  id: string
  title: string
  author: string
  coverPath?: string
  coverSource?: string
  format: string
  filePath: string
  sentenceCount: number
  chapterCount: number
  addedAt: string
  lastReadAt: string
  progressPercent: number
  isCompleted: boolean
  currentSentenceIndex: number
  currentChapterIndex: number
}

type ProgressMap = Record<string, BookProgressRecord>

export function atomicWrite(filePath: string, payload: string): void {
  const dir = join(filePath, '..')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.${randomUUID()}.tmp`
  writeFileSync(tmp, payload, 'utf-8')
  try {
    if (existsSync(filePath)) copyFileSync(filePath, `${filePath}.bak`)
    renameSync(tmp, filePath)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

/** 异步原子写（tmp+rename），不阻塞主进程 event loop；供高频进度落盘用 */
async function atomicWriteAsync(filePath: string, payload: string, isCurrent: () => boolean): Promise<void> {
  const dir = join(filePath, '..')
  if (!existsSync(dir)) await mkdir(dir, { recursive: true })
  const tmp = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, payload, 'utf-8')
    // Keep revision check and rename in one event-loop turn. An async rename can
    // complete after a newer synchronous quit/save and clobber its snapshot.
    if (!isCurrent()) return
    if (existsSync(filePath)) copyFileSync(filePath, `${filePath}.bak`)
    renameSync(tmp, filePath)
  } finally {
    try { await unlink(tmp) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[Storage] 进度临时文件清理失败:', error)
    }
  }
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T
  } catch (error) {
    throw new Error(`书架数据读取失败（${filePath}）：${String(error)}`, { cause: error })
  }
}

/** 内容指纹：进度字段不参与，避免进度更新触发整书重写（实现见 src/utils/contentHash.ts，渲染层同用） */
export { bookContentFingerprint }

function persistenceFingerprint(book: BookData): string {
  return createHash('sha256').update(JSON.stringify(stripProgress(book))).digest('hex')
}

export function assertSafeBookId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !id.trim() || id !== id.trim() ||
    id.length > 200 || /[\\/<>:"|?*]/.test(id) || [...id].some(c => c.charCodeAt(0) < 32) ||
    id.includes('..') || /[. ]$/.test(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id) ||
    ['__proto__', 'constructor', 'prototype'].includes(id)) {
    throw new Error('书籍 id 非法')
  }
}

/** 在任何写入之前校验整包；trusted 仅跳过昂贵规范化，不能跳过边界校验。 */
export function validateBooksForSave(books: unknown): asserts books is BookData[] {
  if (!Array.isArray(books)) throw new Error('书架数据无效')
  const ids = new Set<string>()
  for (const book of books) {
    if (!book || typeof book !== 'object') throw new Error('书籍数据无效')
    assertSafeBookId(book.id)
    if (ids.has(book.id)) throw new Error('书籍 id 重复')
    ids.add(book.id)
    if (!Array.isArray(book.sentences) || !book.sentences.every((s: unknown) => typeof s === 'string') ||
      !Array.isArray(book.chapters) ||
      typeof book.title !== 'string' || !book.title.trim()) throw new Error('书籍数据无效')
  }
}

export function toIndexEntry(book: BookData): LibraryIndexEntry {
  return {
    id: book.id,
    title: book.title,
    author: book.author || '',
    coverPath: book.coverPath,
    coverSource: book.coverSource,
    format: book.format,
    filePath: book.filePath,
    sentenceCount: book.sentences?.length || 0,
    chapterCount: book.chapters?.length || 0,
    addedAt: book.addedAt,
    contentFingerprint: bookContentFingerprint(book),
    persistenceFingerprint: persistenceFingerprint(book)
  }
}

export function stripProgress(book: BookData): BookData {
  // 单书文件不存高频进度，统一以 progress.json 为准（占位默认值满足类型）
  return {
    ...book,
    currentSentenceIndex: 0,
    currentChapterIndex: 0,
    progressPercent: 0,
    lastReadAt: new Date(0).toISOString(),
    isCompleted: false,
    timeMap: undefined
  }
}

export function applyProgress(book: BookData, progress: BookProgressRecord | undefined): BookData {
  if (!progress) return book
  return {
    ...book,
    currentSentenceIndex: progress.currentSentenceIndex ?? book.currentSentenceIndex ?? 0,
    currentChapterIndex: progress.currentChapterIndex ?? book.currentChapterIndex ?? 0,
    progressPercent: progress.progressPercent ?? book.progressPercent ?? 0,
    lastReadAt: progress.lastReadAt || book.lastReadAt,
    isCompleted: progress.isCompleted ?? book.isCompleted ?? false,
    timeMap: progress.timeMap ?? book.timeMap
  }
}

export function extractProgress(book: BookData): BookProgressRecord {
  return {
    currentSentenceIndex: book.currentSentenceIndex ?? 0,
    currentChapterIndex: book.currentChapterIndex ?? 0,
    progressPercent: book.progressPercent ?? 0,
    lastReadAt: book.lastReadAt || new Date().toISOString(),
    isCompleted: book.isCompleted ?? false,
    timeMap: book.timeMap
  }
}

export class LibraryStorage {
  constructor(private readonly getDataDir: () => string) {}

  /** 进度内存缓存：高频路径只改内存，防抖后异步落盘，避免每次同步整表读写 */
  private progressCache: ProgressMap | null = null
  private progressDirty = false
  private progressRevision = 0
  private progressFlushTimer: ReturnType<typeof setTimeout> | null = null
  private progressWriteInFlight: Promise<void> | null = null
  private static readonly PROGRESS_FLUSH_MS = 1500

  private libraryDir(): string {
    return join(this.getDataDir(), 'library')
  }

  private booksDir(): string {
    return join(this.libraryDir(), 'books')
  }

  private indexPath(): string {
    return join(this.libraryDir(), 'index.json')
  }

  private progressPath(): string {
    return join(this.getDataDir(), 'progress.json')
  }

  private bookPath(id: string): string {
    assertSafeBookId(id)
    return join(this.booksDir(), `${id}.json`)
  }

  private legacyBooksPath(): string {
    return join(this.getDataDir(), 'books.json')
  }

  hasLibraryLayout(): boolean {
    return existsSync(this.indexPath())
  }

  /** 按 filePath 查找索引条目（轻量，不读单书文件） */
  findByFilePath(filePath: string): LibraryIndexEntry | null {
    const index = this.loadIndex()
    return index.find((e) => e.filePath === filePath) ?? null
  }

  /**
   * 轻量书架索引（不含全文）：供知识库对账取书名/指纹，避免每 30s 全量 loadAll。
   * 含 title——对账看板只需要书名，绝不为拿书名加载全部书全文（394MB JSON.parse + heal）。
   */
  loadBookIndex(): Array<{ id: string; title: string; fingerprint: string; sentenceCount: number }> {
    return this.loadIndex().map((e) => ({
      id: e.id,
      title: e.title || '未命名书籍',
      fingerprint: e.contentFingerprint,
      sentenceCount: e.sentenceCount
    }))
  }

  /** 只读轻量上下文；全文规范化由后台任务处理。 */
  getBookContext(bookId: string): { entry?: LibraryIndexEntry; progress?: BookProgressRecord } {
    assertSafeBookId(bookId)
    return { entry: this.loadIndex().find(e => e.id === bookId), progress: this.loadProgressMap()[bookId] }
  }

  /** worker 完成单书原子替换后，基于最新索引合并，禁止回写整库快照。 */
  acceptWorkerBook(entry: LibraryIndexEntry, progress?: BookProgressRecord): void {
    assertSafeBookId(entry.id)
    const index = this.loadIndex()
    const at = index.findIndex(e => e.id === entry.id)
    if (at < 0) index.push(entry)
    else index[at] = entry
    this.saveIndex(index)
    if (progress) {
      const map = this.loadProgressMap()
      // worker 运行期间可能又收到了播放进度；已有进度优先，不写回旧快照。
      this.saveProgressMap({ ...map, [entry.id]: map[entry.id] ?? progress })
    }
  }

  /**
   * 只更新索引里的封面字段（不读/不写单书全文）。
   *
   * 为什么必须写索引：书架里的书多数是**未加载的 stub**，渲染层 `updateBook` 对
   * `!sentences.length` 的书只改内存不落盘。若不写索引，重启后 `coverSource`
   * 丢失 → `ai`/`custom` 封面会被「重新生成全部封面」当成 `auto` 覆盖掉。
   * 各加载路径都以 entry 字段优先（`entry.coverSource ?? file.coverSource`），
   * 所以只改索引即可生效。
   */
  updateBookCover(
    bookId: string,
    coverPath: string,
    coverSource: BookData['coverSource']
  ): boolean {
    assertSafeBookId(bookId)
    const index = this.loadIndex()
    const entry = index.find((e) => e.id === bookId)
    if (!entry) return false
    entry.coverPath = coverPath
    entry.coverSource = coverSource
    this.saveIndex(index)
    return true
  }

  /** 轻量读章数（只走索引，不读全文）：全书会话大纲缺口占比判定用 */
  getChapterCount(bookId: string): number {
    return this.loadIndex().find((e) => e.id === bookId)?.chapterCount ?? 0
  }

  /** 按 filePath 查找索引条目并加载完整书籍数据 */
  loadBookByFilePath(filePath: string): BookData | null {
    const entry = this.findByFilePath(filePath)
    if (!entry) return null
    const progress = this.loadProgressMap()
    const file = this.loadBookFile(entry.id)
    if (!file) return null
    const merged = applyProgress(
      {
        ...file,
        title: entry.title || file.title,
        author: entry.author ?? file.author,
        coverPath: entry.coverPath ?? file.coverPath,
        coverSource: entry.coverSource ?? file.coverSource,
        filePath: entry.filePath || file.filePath,
        format: entry.format || file.format,
        addedAt: entry.addedAt || file.addedAt
      },
      progress[entry.id]
    )
    // loadBookFile 已 heal；合并索引字段后保持 trusted，禁止再跑全量 block 校验
    return (
      normalizeAndHealBook(merged, {
        trusted: true,
        contentHash: merged.structureMeta?.contentHash
      }).book
    )
  }

  /** 只保存/更新单本书（导入时用，避免遍历全部书籍） */
  saveSingleBook(book: BookData): void {
    validateBooksForSave([book])
    this.ensureDirs()
    const index = this.loadIndex()
    const entry = toIndexEntry(book)
    const idx = index.findIndex((e) => e.id === book.id)
    if (idx >= 0) {
      index[idx] = entry
    } else {
      index.push(entry)
    }
    this.writeBookFile(book)
    this.saveIndex(index)
    // 更新进度
    const progress = this.loadProgressMap()
    progress[book.id] = extractProgress(book)
    this.saveProgressMap(progress)
  }

  private ensureDirs(): void {
    if (!existsSync(this.booksDir())) mkdirSync(this.booksDir(), { recursive: true })
  }

  loadProgressMap(): ProgressMap {
    if (this.progressCache) return this.progressCache
    // 历史版本/清理逻辑可能把文件写成 []（数组）：类型不对就当空映射，避免后续写回把索引键混进进度
    this.progressCache = normalizeProgressMap<BookProgressRecord>(readJson(this.progressPath(), {}))
    return this.progressCache
  }

  saveProgressMap(map: ProgressMap): void {
    atomicWrite(this.progressPath(), JSON.stringify(map))
    this.progressCache = map
    this.progressRevision++
    this.progressDirty = false
  }

  /**
   * 高频进度落盘：内存已更新，仅负责把缓存异步写回磁盘（防抖合并）。
   * 连续高频变化只触发一次真实写盘，且不阻塞主进程。
   */
  private scheduleProgressFlush(): void {
    this.progressRevision++
    this.progressDirty = true
    if (this.progressFlushTimer) return
    this.progressFlushTimer = setTimeout(() => {
      this.progressFlushTimer = null
      void this.flushProgress().catch(error => console.error('[Storage] 阅读进度保存失败:', error))
    }, LibraryStorage.PROGRESS_FLUSH_MS)
  }

  /**
   * 立即把进度缓存落盘（异步原子写）。退出/切书前调用，避免防抖窗口丢进度。
   * 并发的 flush 共享同一次 in-flight 写入。
   */
  async flushProgress(): Promise<void> {
    if (this.progressFlushTimer) {
      clearTimeout(this.progressFlushTimer)
      this.progressFlushTimer = null
    }
    if (this.progressWriteInFlight) {
      await this.progressWriteInFlight
      if (this.progressDirty) return this.flushProgress()
      return
    }
    if (!this.progressDirty || !this.progressCache) return
    const revision = this.progressRevision
    const payload = JSON.stringify(this.progressCache)
    this.progressDirty = false
    this.progressWriteInFlight = atomicWriteAsync(this.progressPath(), payload, () => revision === this.progressRevision)
      .catch(error => {
        this.progressDirty = true
        throw error
      })
      .finally(() => { this.progressWriteInFlight = null })
    await this.progressWriteInFlight
    if (this.progressDirty) await this.flushProgress()
  }

  /**
   * 同步落盘进度缓存——仅供进程退出前调用（will-quit），此时已无法可靠跑异步。
   */
  flushProgressSync(): void {
    if (this.progressFlushTimer) {
      clearTimeout(this.progressFlushTimer)
      this.progressFlushTimer = null
    }
    if ((!this.progressDirty && !this.progressWriteInFlight) || !this.progressCache) return
    atomicWrite(this.progressPath(), JSON.stringify(this.progressCache))
    this.progressRevision++
    this.progressDirty = false
  }

  /**
   * 复位内存缓存（数据目录被「删除全部/清除书架」或外部改写后调用）。
   * 不调用的话：下次 flush 会把已删的进度整表写回 progress.json，清掉的数据「复活」。
   * revision 自增让在途的旧异步写失败于校验，不会覆盖新内容。
   */
  resetCaches(): void {
    if (this.progressFlushTimer) {
      clearTimeout(this.progressFlushTimer)
      this.progressFlushTimer = null
    }
    this.progressCache = null
    this.progressDirty = false
    this.progressRevision++
  }

  /** 仅更新进度（高频路径，毫秒级）。整表覆盖——调用方须传完整书架进度。 */
  saveBooksProgress(books: BookData[]): void {
    const map: ProgressMap = {}
    for (const book of books) {
      map[book.id] = extractProgress(book)
    }
    this.saveProgressMap(map)
  }

  /**
   * 合并写入进度（不丢未列出的书）。
   * 渲染层高频路径只传轻量 progress 字段，避免整本 sentences 过 IPC。
   * 只改内存缓存（微秒级），落盘走防抖异步写——播放/翻页不再每次同步整表读写。
   */
  mergeBooksProgress(
    records: Array<{
      id: string
      currentSentenceIndex?: number
      currentChapterIndex?: number
      progressPercent?: number
      lastReadAt?: string
      isCompleted?: boolean
      timeMap?: number[]
    }>
  ): void {
    if (!records.length) return
    const map = this.loadProgressMap()
    for (const r of records) {
      if (!r?.id) continue
      const prev = map[r.id]
      map[r.id] = {
        currentSentenceIndex: r.currentSentenceIndex ?? prev?.currentSentenceIndex ?? 0,
        currentChapterIndex: r.currentChapterIndex ?? prev?.currentChapterIndex ?? 0,
        progressPercent: r.progressPercent ?? prev?.progressPercent ?? 0,
        lastReadAt: r.lastReadAt || prev?.lastReadAt || new Date().toISOString(),
        isCompleted: r.isCompleted ?? prev?.isCompleted ?? false,
        timeMap: r.timeMap ?? prev?.timeMap
      }
    }
    this.scheduleProgressFlush()
  }

  private loadIndex(): LibraryIndexEntry[] {
    const raw = readJson<unknown>(this.indexPath(), [])
    if (!Array.isArray(raw)) throw new Error('书架索引损坏')
    return raw as LibraryIndexEntry[]
  }

  private saveIndex(entries: LibraryIndexEntry[]): void {
    this.ensureDirs()
    atomicWrite(this.indexPath(), JSON.stringify(entries))
  }

  private loadBookFile(id: string): BookData | null {
    const raw = readJson<unknown>(this.bookPath(id), null)
    if (!raw) return null
    // 磁盘出口关口：trusted + 治愈超长章/巨 structure，禁止把病态布局原样灌进内存
    const contentHash =
      raw &&
      typeof raw === 'object' &&
      raw !== null &&
      'structureMeta' in raw &&
      (raw as { structureMeta?: { contentHash?: string } }).structureMeta?.contentHash
    const { book, changed } = normalizeAndHealBook(raw, {
      trusted: true,
      ...(typeof contentHash === 'string' ? { contentHash } : {})
    })
    if (book && changed) {
      // 静默瘦身写回：下次打开不再扛 19 万 block（fingerprint 会变，属预期）
      try {
        this.writeBookFile(book)
        const index = this.loadIndex()
        const idx = index.findIndex((e) => e.id === book.id)
        if (idx >= 0) {
          index[idx] = toIndexEntry(book)
          this.saveIndex(index)
        }
      } catch {
        /* 写回失败仍返回治愈后的内存副本 */
      }
    }
    return book
  }

  private writeBookFile(book: BookData): void {
    this.ensureDirs()
    const content = stripProgress(book)
    atomicWrite(this.bookPath(book.id), JSON.stringify(content))
  }

  /** 从分片布局加载完整书架 */
  loadFromLibrary(): BookData[] {
    const index = this.loadIndex()
    const progress = this.loadProgressMap()
    const books: BookData[] = []
    for (const entry of index) {
      const file = this.loadBookFile(entry.id)
      if (!file) continue
      // 索引里的封面/标题可能更新过
      const merged = applyProgress(
        {
          ...file,
          title: entry.title || file.title,
          author: entry.author ?? file.author,
          coverPath: entry.coverPath ?? file.coverPath,
          coverSource: entry.coverSource ?? file.coverSource,
          filePath: entry.filePath || file.filePath,
          format: entry.format || file.format,
          addedAt: entry.addedAt || file.addedAt
        },
        progress[entry.id]
      )
      // loadBookFile 已 heal；此处只合并索引字段，避免二次全量 isValidStructure
      const { book } = normalizeAndHealBook(merged, {
        trusted: true,
        contentHash: merged.structureMeta?.contentHash
      })
      if (book) books.push(book)
    }
    return books
  }

  /** 轻量书架：只读 index + progress，完全不碰单书文件（毫秒级） */
  loadShelf(): ShelfEntry[] {
    const index = this.loadIndex()
    const progress = this.loadProgressMap()
    return index.map((entry) => ({
      id: entry.id,
      title: entry.title,
      author: entry.author,
      coverPath: entry.coverPath,
      coverSource: entry.coverSource,
      format: entry.format,
      filePath: entry.filePath,
      sentenceCount: entry.sentenceCount,
      chapterCount: entry.chapterCount,
      addedAt: entry.addedAt,
      lastReadAt: progress[entry.id]?.lastReadAt ?? entry.addedAt,
      progressPercent: progress[entry.id]?.progressPercent ?? 0,
      isCompleted: progress[entry.id]?.isCompleted ?? false,
      currentSentenceIndex: progress[entry.id]?.currentSentenceIndex ?? 0,
      currentChapterIndex: progress[entry.id]?.currentChapterIndex ?? 0
    }))
  }

  /** 按需加载单本书的完整数据（句子/章节等） */
  loadSingleBook(bookId: string): BookData | null {
    const index = this.loadIndex()
    const progress = this.loadProgressMap()
    const entry = index.find((e) => e.id === bookId)
    const file = this.loadBookFile(bookId)
    if (!file) return null
    const merged = applyProgress(
      {
        ...file,
        title: entry?.title || file.title,
        author: entry?.author ?? file.author,
        coverPath: entry?.coverPath ?? file.coverPath,
        coverSource: entry?.coverSource ?? file.coverSource,
        filePath: entry?.filePath || file.filePath,
        format: entry?.format || file.format,
        addedAt: entry?.addedAt || file.addedAt
      },
      progress[bookId]
    )
    return (
      normalizeAndHealBook(merged, {
        trusted: true,
        contentHash: merged.structureMeta?.contentHash
      }).book
    )
  }

  /** 从旧版 books.json 迁移到分片布局 */
  migrateFromMonolith(books: BookData[]): BookData[] {
    const normalized = normalizeBookCollection(books)
    this.ensureDirs()
    const progress: ProgressMap = {}
    const index: LibraryIndexEntry[] = []
    for (const book of normalized) {
      this.writeBookFile(book)
      progress[book.id] = extractProgress(book)
      index.push(toIndexEntry(book))
    }
    this.saveIndex(index)
    this.saveProgressMap(progress)

    // 备份并替换 monolith：保留一份，主 books.json 写精简索引提示
    const legacy = this.legacyBooksPath()
    if (existsSync(legacy)) {
      try {
        const bak = join(this.getDataDir(), `books.json.monolith-backup-${Date.now()}`)
        copyFileSync(legacy, bak)
      } catch {
        /* ignore */
      }
    }
    // 写一个小的兼容桩，防止旧逻辑误以为书架为空却仍巨大
    atomicWrite(
      legacy,
      JSON.stringify({
        _migrated: true,
        layout: 'library',
        count: normalized.length,
        migratedAt: new Date().toISOString()
      })
    )
    return normalized
  }

  /**
   * 保存整库（merge 语义，不删除未列书籍）。
   * 进度永远写；单书文件仅在全部非进度字段变化时写。
   * Stub（sentences 为空）不覆盖磁盘上的已有单书文件；索引元信息沿用旧值。
   *
   * 注意：删除书籍请使用 deleteBook()，它也会从 index/progress 中移除。
   *
   * @param skipNormalize 跳过 normalizeBookCollection（调用方确保数据已规范化）
   */
  saveLibrary(books: BookData[], skipNormalize = false): { writtenBooks: number; skippedBooks: number } {
    validateBooksForSave(books)
    const normalized = skipNormalize ? books : normalizeBookCollection(books)
    this.ensureDirs()

    const prevIndex = this.loadIndex()
    const nextIndex = new Map(prevIndex.map((e) => [e.id, e]))
    const progress: ProgressMap = { ...this.loadProgressMap() }
    let writtenBooks = 0
    let skippedBooks = 0

    for (const book of normalized) {
      progress[book.id] = extractProgress(book)
      let entry = toIndexEntry(book)
      const fileExists = existsSync(this.bookPath(book.id))

      // Stub 保护：sentences 为空的占位书，不覆盖磁盘上已有的完整内容文件
      const isStub = book.sentences.length === 0 && fileExists
      if (isStub) {
        const prev = nextIndex.get(book.id)
        if (prev) {
          entry = prev
        }
        skippedBooks++
      } else {
        if (nextIndex.get(book.id)?.persistenceFingerprint === entry.persistenceFingerprint && fileExists) {
          skippedBooks++
        } else {
          this.writeBookFile(book)
          writtenBooks++
        }
      }
      nextIndex.set(book.id, entry)
    }

    this.saveIndex([...nextIndex.values()])
    this.saveProgressMap(progress)
    return { writtenBooks, skippedBooks }
  }

  /** 显式删除一本书（index + book file + progress） */
  deleteBook(id: string): void {
    this.ensureDirs()
    const index = this.loadIndex().filter((e) => e.id !== id)
    this.saveIndex(index)
    const p = this.bookPath(id)
    if (existsSync(p)) {
      try {
        unlinkSync(p)
      } catch {
        /* ignore */
      }
    }
    const progress = this.loadProgressMap()
    delete progress[id]
    this.saveProgressMap(progress)
  }

  /** 尝试从 books.recovered-*.json / books.json.bak 抢救 */
  private tryLoadBackupMonolith(): BookData[] {
    const dir = this.getDataDir()
    let candidates: string[]
    try {
      candidates = readdirSync(dir)
        .filter(
          (f) =>
            (f.startsWith('books.recovered-') && f.endsWith('.json')) ||
            f === 'books.json.bak' ||
            f === 'books.json.bak.1' ||
            f === 'books.json.bak.2' ||
            f.startsWith('books.json.monolith-backup-')
        )
        .map((f) => join(dir, f))
        .filter((p) => {
          try {
            return statSync(p).size > 1000
          } catch {
            return false
          }
        })
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    } catch {
      return []
    }
    for (const file of candidates) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf-8'))
        const books = normalizeBookCollection(raw)
        if (books.length > 0) return books
      } catch {
        /* try next */
      }
    }
    return []
  }

  /**
   * 统一加载入口：优先 library；否则从 books.json 迁移；再否则从 recovered 备份抢救。
   */
  loadAll(): BookData[] {
    if (this.hasLibraryLayout()) {
      const fromLib = this.loadFromLibrary()
      if (fromLib.length > 0) return fromLib
      // index 在但书文件全丢：继续往下找备份
    }

    const legacyPath = this.legacyBooksPath()
    if (existsSync(legacyPath)) {
      // 可能是迁移桩
      try {
        const raw = JSON.parse(readFileSync(legacyPath, 'utf-8'))
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw._migrated) {
          // 桩存在但 index 丢了：尝试从 books 目录恢复
          if (existsSync(this.booksDir())) {
            const ids = readdirSync(this.booksDir())
              .filter((f) => f.endsWith('.json'))
              .map((f) => f.replace(/\.json$/i, ''))
            const rebuilt: BookData[] = []
            const progress = this.loadProgressMap()
            for (const id of ids) {
              const b = this.loadBookFile(id)
              if (!b) continue
              const n = normalizeBookData(applyProgress(b, progress[id]))
              if (n) rebuilt.push(n)
            }
            const books = normalizeBookCollection(rebuilt)
            if (books.length > 0) {
              this.saveIndex(books.map(toIndexEntry))
              return books
            }
          }
        } else {
          const books = normalizeBookCollection(raw)
          if (books.length > 0) {
            return this.migrateFromMonolith(books)
          }
        }
      } catch {
        /* fall through to backups */
      }
    }

    const backup = this.tryLoadBackupMonolith()
    if (backup.length > 0) {
      return this.migrateFromMonolith(backup)
    }
    return []
  }

  /** 空覆盖保护：现有库是否非空 */
  hasNonEmptyLibrary(): boolean {
    if (this.hasLibraryLayout()) {
      const index = this.loadIndex()
      if (index.length > 0) return true
    }
    const legacy = this.legacyBooksPath()
    if (existsSync(legacy)) {
      try {
        const st = statSync(legacy)
        if (st.size <= 10) return false
        const raw = readJson<unknown>(legacy, null)
        if (Array.isArray(raw) && raw.length > 0) return true
        if (raw && typeof raw === 'object' && (raw as { _migrated?: boolean })._migrated) {
          return this.loadIndex().length > 0 || (existsSync(this.booksDir()) && readdirSync(this.booksDir()).length > 0)
        }
      } catch {
        return false
      }
    }
    return false
  }
}
