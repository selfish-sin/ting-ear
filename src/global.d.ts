import { ElectronAPI } from '@electron-toolkit/preload'
import type { CleanRule } from './cleanRules'
import type {
  ChannelId,
  CustomSearchChannel,
  ProviderHealthSnapshot,
  SearchProviderConfigs,
  SearchProviderId
} from './searchProviders'
import type { AiCoverTitleLayout, CoverProviderId, CoverTextMode } from './coverProviders'
import type { CoverArtDirectionId } from './coverArtDirections'
import type { CoverFinish, CoverTitleStyle } from './coverRenderStyles'
import type { WebSearchChannelBundle } from './searchChannelBundle'

/** 音色描述（与后端 adapter.TTSVoice 对齐，仅渲染层使用） */
export interface TTSVoice {
  id: string
  name: string
  language?: string
  gender?: 'male' | 'female'
  description?: string
}

/** 引擎配置（与后端 adapter.TTSEngineConfig 对齐，仅渲染层使用） */
export interface TTSEngineConfig {
  id: string
  name: string
  type: 'system' | 'edge' | 'openai' | 'http' | 'local' | 'indextts'
  enabled: boolean
  sortOrder?: number
  voices?: TTSVoice[]
  apiUrl?: string
  apiKey?: string
  requestMethod?: 'POST' | 'GET'
  requestTemplate?: Record<string, unknown>
  responseAudioField?: string
  responseFormat?: 'base64' | 'url' | 'binary'
  voiceField?: string
  maxTextLength?: number
}

// === 语音识别（ASR）引擎（与 electron/services/asr-engines/adapter 对齐，仅渲染层使用） ===

export interface AsrCapabilities {
  mode: 'batch' | 'streaming'
  twoPass: boolean
  dynamicCorrection: boolean
  hotwords: boolean
  languages: string[]
  maxAudioSeconds?: number
  maxAudioBytes?: number
}

export interface AsrEngineConfig {
  id: string
  name: string
  type: 'siliconflow' | 'openai' | 'http' | 'local' | 'local_sherpa'
  enabled: boolean
  apiUrl?: string
  apiKey?: string
  model?: string
  requestMethod?: 'POST' | 'GET'
  fileField?: string
  modelField?: string
  extraFormFields?: Record<string, string>
  responseTextField?: string
  capabilities?: Partial<AsrCapabilities>
  sortOrder?: number
  localCommand?: string
  localWorkDir?: string
  /** local_sherpa：FireRedASR2 int8 模型目录（含 encoder/decoder/tokens） */
  localModelDir?: string
  /** local_sherpa：Python 解释器（需能 import sherpa_onnx） */
  localPython?: string
  /** local_sherpa：解码线程数 */
  localThreads?: number
}

export interface AsrResult {
  success: boolean
  text?: string
  error?: string
  traceId?: string
}

export interface AsrTestResult {
  success: boolean
  error?: string
}

export type AsrAudioFormat = 'webm' | 'wav' | 'mp3' | 'm4a' | 'ogg'

// === 朗读伴读・转写台 ===

export interface BookDeleteResult {
  success: boolean
  error?: string
  warning?: string
}

export interface TranscriptAnchor {
  sentenceIndex: number
  chapterKey: string
  chapterIndex: number
  quote: string
  content: string
}

export type TranscriptSegmentStatus =
  | 'recorded'
  | 'transcribing'
  | 'transcribed'
  | 'failed'
  | 'corrected'
  | 'final'

export interface TranscriptSegment {
  id: string
  audioRef?: string
  timeRange: [number, number]
  chapterIndex?: number
  chapterRef?: string
  chapterTitle?: string
  rawText: string
  /** 分析遍模型清洗稿：每次整理都会重算覆盖，禁止存人工改稿 */
  correctedText?: string
  /** 人工改稿正文（用户键盘修改）：显示/导出/整理/提问/证据的首选文本，永不被模型回填覆盖 */
  editedText?: string
  /** 人工稿最后保存时间（epoch ms） */
  editedAt?: number
  /** 短语音段（如「嗯/对」）：已保留上传，需要显式标记而不是静默丢弃 */
  shortSpeech?: boolean
  status: TranscriptSegmentStatus
  error?: string
  intent?: 'reading' | 'comment' | 'question' | 'unknown'
  intentConfidence?: number
  anchor?: TranscriptAnchor | 'pending'
}

/** 发现的口述出处：只允许同会话的评论/提问段 */
export interface FindingOralSource {
  sessionId: string
  segmentIds: string[]
  /** 原录音时间范围（会话内毫秒时钟） */
  timeRange: [number, number]
}

/** 发现的书文出处：句位缺失时降级只到章/书，不误跳旧句 */
export interface FindingTextSource {
  bookId: string
  /** 分析所用正文版本指纹；缺失表示旧数据 */
  bookContentHash?: string
  chapterKey?: string
  chapterTitle?: string
  /** 经核实的句位；缺失表示只能定位到章 */
  sentenceIndex?: number
  quote?: string
}

export interface TranscriptFinding {
  id: string
  text: string
  anchor?: TranscriptAnchor
  kind: 'confusion' | 'insight' | 'question'
  /** 口述出处（旧数据可能没有） */
  oralSource?: FindingOralSource
  /** 书文出处（旧数据可能没有，按 anchor 兼容） */
  textSource?: FindingTextSource
  pushedToNote?: boolean
  bookmarkId?: string
}

export interface TranscriptAnalysis {
  summary: string
  findings: TranscriptFinding[]
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  error?: string
  /** 结果生成时间（ISO）；旧数据缺失时按未知处理 */
  generatedAt?: string
  /** 生成这份结果时的整理输入签名（见 computeTranscriptInputSignature） */
  inputFingerprint?: string
  /** 用户关闭结果区（结果仍保留，可重新打开） */
  dismissedAt?: string
  /** 用户删除的 finding id 墓碑：重新整理不会复活，除非显式恢复 */
  removedFindingIds?: string[]
  /** 用户清空过本次结果（列表不能显示成「未分析」） */
  clearedAt?: string
  /** 上一次成功结果：运行/失败/取消时继续展示，不丢上次成果 */
  lastSuccess?: {
    summary: string
    findings: TranscriptFinding[]
    generatedAt: string
  }
}

/** 录音诊断计数（会话级累加；只记数字，不记正文/音频） */
export interface TranscriptDiagnostics {
  /** VAD 判定到的语音起点次数 */
  detectedSpeechStarts: number
  /** 实际上传的段数（含空文本） */
  keptSegments: number
  /** 短于保留阈值被丢弃的短促声（噪声） */
  droppedShortSegments: number
  /** 上传尝试次数（含重试） */
  uploadAttempts: number
  /** 最终失败的段数 */
  uploadFailures: number
  /** 触发过重试的段数 */
  retriedUploads: number
  /** 识别成功但文本为空的段数 */
  emptyTextSegments: number
  /** 累计有声时长（毫秒） */
  voicedMsTotal: number
  /** 累计音频字节 */
  audioBytesTotal: number
  updatedAt?: string
}

export interface TranscriptSession {
  id: string
  bookId: string
  startTime: number
  endTime?: number
  startChapterKey: string
  bookContentHash?: string
  navLog: Array<{
    chapterKey: string
    chapterIndex: number
    title: string
    startIndex: number
    ts: number
  }>
  segments: TranscriptSegment[]
  analysis?: TranscriptAnalysis
  /** 录音诊断计数（旧会话没有；缺失表示未采集过） */
  diagnostics?: TranscriptDiagnostics
  engineId: string
  revision: number
  schema: number
}

export interface TranscriptSessionSummary {
  id: string
  startTime: number
  endTime?: number
  summary?: string
  segmentCount: number
  /** 整理状态：历史列表不能只看 summary 判断「已分析」 */
  analysisStatus?: TranscriptAnalysis['status']
  findingCount?: number
  /** 用户清空过结果：列表显示「已清空」而不是「未分析」 */
  clearedAt?: string
  hasAnalysis?: boolean
}

export interface TranscriptAnalysisProgress {
  sessionId: string
  revision: number
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  progress?: number
  error?: string
  session?: TranscriptSession
}

// === 朗读伴读・伴读记忆（用户认知层） ===

export type MemoryClaimKind = 'understanding' | 'confusion' | 'stance' | 'question'
export type MemoryClaimStatus = 'active' | 'superseded' | 'resolved' | 'retracted' | 'needs_review'
export type MemoryClaimOrigin = 'user_stated' | 'model_inferred'

export interface MemoryEvidence {
  /** 程序填写：来源书（全局 claim 的 evidence 也必须有） */
  bookId: string
  sessionId: string
  segmentIds: string[]
  chapterKey?: string
  /** 程序填写的章节名快照（书删除后仍可显示来源） */
  chapterTitle?: string
  bookContentHash?: string
  quote?: string
  /** raw=命中原话，corrected=仅命中模型清洗文本，user_edited=命中人工改稿；UI 不得把 corrected 展示成逐字原话 */
  quoteSource?: 'raw' | 'corrected' | 'user_edited'
  note?: string
  possiblyStale?: boolean
}

export interface MemoryClaim {
  id: string
  /** 书级 claim 等于文件名；全局 claim 为 null */
  bookId: string | null
  chapterKey?: string
  kind: MemoryClaimKind
  text: string
  status: MemoryClaimStatus
  origin: MemoryClaimOrigin
  confidence: number
  evidence: MemoryEvidence[]
  premises: string[]
  predecessor?: string
  createdAt: string
  updatedAt: string
  userEdited: boolean
}

export interface MemoryConsolidationReceipt {
  sessionId: string
  inputFingerprint: string
  result: 'applied' | 'no_actions'
  at: string
}

export interface MemoryFile {
  schemaVersion: number
  revision: number
  scope: 'book' | 'global'
  bookId: string | null
  updatedAt: string
  /** 本文件已处理的输入；与动作同一次原子写 */
  consolidationReceipts?: MemoryConsolidationReceipt[]
  claims: MemoryClaim[]
}

export type MemoryErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'invalid_transition'
  | 'storage_corrupt'
  | 'storage_error'
  | 'conflict'
  | 'future_version'

export type MemoryGetResult =
  | { success: true; file: MemoryFile; warning?: string }
  | { success: false; error: string; code: MemoryErrorCode }

export type MemoryMutationResult =
  | { success: true; file: MemoryFile; warning?: string }
  | { success: false; error: string; code: MemoryErrorCode }

export type MemoryClearResult =
  | { success: true; removed: number; warning?: string }
  | { success: false; error: string; code: MemoryErrorCode }

export interface TranscriptMemoryResult {
  sessionId: string
  inputFingerprint?: string
  status: 'skipped' | 'done' | 'partial' | 'failed'
  applied: number
  dropped: number
  /** 未通过提升门槛（如 model_inferred 证据不足）而未写入的动作数 */
  gated?: number
  outcomes?: Partial<Record<'book' | 'global', 'applied' | 'no_actions' | 'already_complete' | 'failed'>>
  error?: string
}

// === 后台记忆整合（Dream） ===

export type DreamTrigger = 'threshold' | 'startup' | 'idle' | 'daily' | 'manual'
export type DreamPhase = 'light' | 'rem' | 'deep' | 'done' | 'failed' | 'cancelled'
export type DreamQueueItemStatus = 'pending' | 'running' | 'failed' | 'done'

export interface DreamQueueItem {
  bookId: string
  sessionId: string
  inputFingerprint: string
  /** 评论/提问有效字数（correctedText 优先） */
  chars: number
  /** 评论/提问段数 */
  segments: number
  chapterKeys: string[]
  createdAt: string
  attempts: number
  lastError?: string
  status: DreamQueueItemStatus
}

export interface DreamRunRecord {
  runId: string
  trigger: DreamTrigger
  phase: DreamPhase
  startedAt: string
  finishedAt?: string
  scanned: number
  staged: number
  consolidated: number
  applied: number
  /** 通过校验但被质量规则丢弃的动作数（不等于会话失败数） */
  dropped?: number
  skipped: number
  failed: number
  /** 跨书阶段新写入 global.json 的洞见数 */
  crossBook?: number
  modelCalls: number
  promptChars: number
  themes?: string[]
  error?: string
}

export interface DreamQueueSummary {
  bookId: string
  /** 主进程补上的书名；渲染层可直接显示 */
  bookTitle?: string
  sessionId: string
  inputFingerprint: string
  chars: number
  segments: number
  status: DreamQueueItemStatus
  attempts: number
  lastError?: string
  createdAt: string
}

export interface MemoryStats {
  /** 有书级记忆文件的书本数 */
  bookCount: number
  /** global.json 里的全部 claim 数 */
  globalClaims: number
}

export interface DreamStatus {
  enabled: boolean
  running: boolean
  queueCount: number
  queueChars: number
  lastRun: DreamRunRecord | null
  nextRunAt: string | null
  lastError: string | null
  /** 待整理/失败/运行中的队列摘要（最多 50 条） */
  pendingItems?: DreamQueueSummary[]
  /** 最近运行记录，新的在前（最多 10 条） */
  recentRuns?: DreamRunRecord[]
  /** 记忆规模概览 */
  memoryStats?: MemoryStats
}

// === LLM Wiki 联通（连接 + 书源导出） ===

export interface WikiSettings {
  enabled: boolean
  /** Wiki 项目根目录（绝对路径） */
  projectRoot: string
  /** 本机 API 地址，只允许 loopback */
  apiBase: string
  apiToken: string
  /** 单个书源文件字符上限；0 = 整本一个文件 */
  bookFileMaxChars?: number
}

export type WikiErrorCode =
  | 'notRunning'
  | 'timeout'
  | 'badBaseUrl'
  | 'apiDisabled'
  | 'tokenMissing'
  | 'tokenInvalid'
  | 'pathInvalid'
  | 'httpError'
  | 'noBook'
  | 'notConfigured'
  | 'disabled'
  | 'busy'
  | 'syncReadOnly'

export interface WikiOpError {
  ok: false
  code: WikiErrorCode
  error: string
  hint?: string
}

export interface WikiProjectOption {
  id: string
  name: string
  path: string
  current?: boolean
}

export type WikiTestResult =
  | {
      ok: true
      version?: string
      authConfigured: boolean
      allowUnauthenticated: boolean
      projectMatch: 'matched' | 'pathNotRegistered' | 'noProjects'
      matchedProjectId?: string
      warnings: string[]
    }
  | WikiOpError

export type WikiChapterSyncStatus = 'notExported' | 'exported' | 'stale' | 'error'

export interface WikiExportChapterPreview {
  chapterKey: string
  chapterIndex: number
  chapterTitle: string
  sentenceCount: number
  chars: number
  status: WikiChapterSyncStatus
  contentHash: string
  excludeReason?: 'reference' | 'empty'
}

export interface WikiExportPreview {
  ok: true
  bookId: string
  bookTitle: string
  totalChars: number
  estimatedTokens: number
  chapters: WikiExportChapterPreview[]
  alreadyExported: number
  stale: number
  /** 整本书源将写出的文件数（按章边界打包；0 = 无可导出章节） */
  fileParts: number
  /** 整本书源相对 projectRoot 的 posix 路径；所有章共用 */
  filePaths: string[]
  /** 当前 Wiki 项目根目录（绝对路径） */
  projectRoot: string
  /** 书源所在目录（相对 projectRoot） */
  destDir: string
  /** 账本里有、但当前路径不再使用的旧文件（听伴不删除，需在 Wiki 侧手动清理） */
  leftoverPaths?: string[]
}

export interface WikiExportProgress {
  bookId: string
  done: number
  total: number
  chapterKey: string
  chapterTitle: string
  phase: 'writing' | 'skipped' | 'failed'
}

export interface WikiExportResult {
  ok: true
  bookId: string
  status: 'done' | 'partial' | 'cancelled'
  exported: number
  skipped: number
  failed: number
  oversized: number
  chapters: Array<{
    chapterKey: string
    chapterTitle: string
    status: 'exported' | 'skipped' | 'failed'
    error?: string
  }>
  /** 导出后探测到的 Wiki 运行状态；仅用于提示 */
  wikiRunning: boolean
}

export interface WikiSyncChapterRecord {
  chapterKey: string
  chapterIndex: number
  chapterTitle: string
  contentHash: string
  /** 相对 projectRoot 的 posix 路径 */
  paths: string[]
  status: 'exported' | 'error'
  error?: string
  exportedAt: string
}

export interface WikiSyncBookRecord {
  bookId: string
  bookTitle: string
  projectRoot: string
  exportedAt: string
  /** 当前整本书源文件路径；旧账本没有此字段时从各章 paths 汇总 */
  filePaths?: string[]
  /** 已不在当前导出路径内、等待用户手动清理的旧文件 */
  leftoverPaths?: string[]
  chapters: Record<string, WikiSyncChapterRecord>
}

export interface WikiSyncFile {
  schemaVersion: 1
  projectRoot: string
  books: Record<string, WikiSyncBookRecord>
}

export interface WikiSyncSnapshot {
  ok: true
  projectRoot: string
  books: WikiSyncBookRecord[]
  warning?: string
}

/** 书籍正文导出：用户可选方式；html/epub 仅由「跟随原格式」命中 */
export type BookExportFormatChoice = 'auto' | 'markdown' | 'txt'
export type BookExportFormat = 'markdown' | 'txt' | 'html' | 'epub'

export interface BookExportResult {
  success: boolean
  filePath?: string
  format?: BookExportFormat
  /** 用户取消保存对话框 */
  canceled?: boolean
  error?: string
}

export interface BookBatchExportResult {
  success: boolean
  canceled?: boolean
  exported: number
  failed: number
  dir?: string
  results: Array<{ bookId: string; title: string; ok: boolean; filePath?: string; error?: string }>
  error?: string
}

export interface Api {
  selectFile: () => Promise<string[] | null>
  importFile: (filePath: string) => Promise<ImportResult>
  /** 取消正在进行的导入（按文件路径）；主进程归一返回 cancelled 结果 */
  importCancel: (filePath: string) => Promise<{ ok: boolean }>
  saveProgress: (data: BookData[]) => Promise<{ success: boolean; error?: string }>
  /** 仅写进度（轻量字段数组），高频路径用，避免整本 sentences 过 IPC */
  saveProgressOnly: (
    data: Array<{
      id: string
      currentSentenceIndex?: number
      currentChapterIndex?: number
      progressPercent?: number
      lastReadAt?: string
      isCompleted?: boolean
      timeMap?: number[]
    }>
  ) => Promise<{ success: boolean; error?: string }>
  /** 轻量书架：仅 index+progress，无全文 */
  loadShelf: () => Promise<ShelfBook[] | null>
  /** 按需加载单书完整数据 */
  loadBookData: (bookId: string) => Promise<BookData | null>
  bookSave: (book: BookData) => Promise<{ success: boolean; error?: string }>
  bookPatch: (bookId: string, patch: BookPatch) => Promise<{ success: boolean; error?: string }>
  loadAlbums: () => Promise<CustomAlbum[] | null>
  saveAlbums: (albums: CustomAlbum[]) => Promise<{ success: boolean; error?: string }>
  saveSettings: (settings: AppSettings) => Promise<{ success: boolean; error?: string } | void>
  loadSettings: () => Promise<AppSettings | null>
  /** 导出设置 JSON（含 API Key，用户自行保管） */
  exportSettings: () => Promise<{ success: boolean; filePath?: string; error?: string }>
  /** 从 JSON 导入设置（不切换 dataDir） */
  importSettings: () => Promise<{ success: boolean; error?: string }>
  /** 导入进度（解析/结构化/写盘） */
  onImportProgress: (
    callback: (data: { filePath: string; phase: string; detail?: string; format?: string }) => void
  ) => () => void
  ttsSynthesize: (
    text: string,
    voice: string,
    speed: number,
    volume: number,
    engineId?: string
  ) => Promise<TTSResult>
  ttsGetEngines: () => Promise<TTSEngineConfig[]>
  ttsGetActiveEngine: () => Promise<string>
  ttsSetActiveEngine: (engineId: string) => Promise<{ success: boolean }>
  ttsTestEngine: (engineId: string) => Promise<boolean>
  ttsPreviewVoice: (engineId: string, voiceId: string) => Promise<TTSResult>
  ttsAddEngine: (config: TTSEngineConfig) => Promise<{ success: boolean }>
  ttsUpdateEngine: (config: TTSEngineConfig) => Promise<{ success: boolean }>
  ttsDeleteEngine: (engineId: string) => Promise<{ success: boolean }>
  ttsDiscoverVoicesForConfig: (
    config: Partial<TTSEngineConfig>
  ) => Promise<{ voices: TTSVoice[]; success: boolean; error?: string }>
  ttsProbeEngineUrl: (
    apiUrl: string,
    apiKey?: string
  ) => Promise<{
    suggestedName: string
    suggestedType: 'openai' | 'http'
    isOpenAICompatible: boolean
  }>
  ttsImportEngine: (jsonStr: string) => Promise<{
    success: boolean
    error?: string
    config?: TTSEngineConfig
    detectedFormat?: string
  }>
  ttsExportEngine: (engineId: string) => Promise<string | null>
  // ASR（语音识别）引擎
  asrGetEngines: () => Promise<AsrEngineConfig[]>
  asrGetActiveEngine: () => Promise<string>
  asrSetActiveEngine: (engineId: string) => Promise<{ success: boolean; error?: string }>
  /** meta 只用于段级日志（id/重试次数），不参与识别 */
  asrTranscribe: (
    audio: ArrayBuffer,
    format: AsrAudioFormat,
    engineId?: string,
    meta?: { bookId?: string; sessionId?: string; segmentId?: string; attempt?: number }
  ) => Promise<AsrResult>
  asrTestEngine: (engineId?: string) => Promise<AsrTestResult>
  asrAddEngine: (config: AsrEngineConfig) => Promise<{ success: boolean; error?: string }>
  asrUpdateEngine: (config: AsrEngineConfig) => Promise<{ success: boolean; error?: string }>
  asrDeleteEngine: (engineId: string) => Promise<{ success: boolean; error?: string }>
  asrUpdateSortOrder: (orderedIds: string[]) => Promise<{ success: boolean; error?: string }>
  asrProbeEngineUrl: (apiUrl: string) => Promise<{
    suggestedName: string
    suggestedType: 'siliconflow' | 'openai' | 'http'
    isOpenAICompatible: boolean
  }>
  asrImportEngine: (jsonStr: string) => Promise<{
    success: boolean
    error?: string
    config?: AsrEngineConfig
    detectedFormat?: string
  }>
  asrExportEngine: (engineId: string) => Promise<string | null>
  // 朗读伴读・转写会话
  transcriptCreateSession: (
    bookId: string,
    startChapterKey: string,
    engineId: string,
    meta?: {
      bookContentHash?: string
      chapterIndex?: number
      chapterTitle?: string
      startIndex?: number
      startTime?: number
    }
  ) => Promise<TranscriptSession>
  transcriptGetSession: (
    bookId: string,
    sessionId: string
  ) => Promise<TranscriptSession | null>
  transcriptListSessions: (bookId: string) => Promise<TranscriptSessionSummary[]>
  transcriptDeleteSession: (bookId: string, sessionId: string) => Promise<void>
  transcriptUpdateSession: (
    bookId: string,
    sessionId: string,
    patch: Partial<
      Pick<TranscriptSession, 'endTime' | 'navLog' | 'engineId' | 'bookContentHash'>
    >
  ) => Promise<TranscriptSession>
  transcriptAppendSegment: (
    bookId: string,
    sessionId: string,
    segment: TranscriptSegment
  ) => Promise<TranscriptSession>
  /** 转写流程回填（rawText/status/error）：不能写人工稿 */
  transcriptUpdateSegment: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    patch: Partial<TranscriptSegment>
  ) => Promise<TranscriptSession>
  /** 人工改稿唯一入口：只写 editedText/editedAt，传 null 清除人工稿 */
  transcriptUpdateSegmentText: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    text: string | null
  ) => Promise<TranscriptSession>
  transcriptSaveAudio: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    audio: ArrayBuffer,
    format: AsrAudioFormat
  ) => Promise<{ audioRef: string }>
  transcriptGetAudio: (
    bookId: string,
    sessionId: string,
    segmentId: string
  ) => Promise<ArrayBuffer | null>
  transcriptRunAnalysis: (
    bookId: string,
    sessionId: string,
    options?: {
      memoryConsolidation?: 'auto' | 'skip' | 'force' | 'retry'
      expectedMemoryInputFingerprint?: string
    }
  ) => Promise<{ status: 'started' | 'failed'; error?: string }>
  /** 独立记忆整合结果事件（不进入主分析状态机） */
  onTranscriptMemoryResult: (callback: (result: TranscriptMemoryResult) => void) => () => void
  /** 后台记忆整合状态（只读） */
  memoryDreamStatus: () => Promise<DreamStatus>
  /** 手动触发一次后台整合 */
  memoryDreamRun: () => Promise<{ ok: boolean; error?: string }>
  /** 取消当前后台整合 */
  memoryDreamCancel: () => Promise<{ ok: boolean }>
  /** 从待整理队列移除一条 */
  memoryDreamQueueRemove: (
    bookId: string,
    sessionId: string,
    inputFingerprint: string
  ) => Promise<{ ok: boolean; error?: string }>
  /** 清空待整理/失败队列（保留已完成记录） */
  memoryDreamQueueClear: () => Promise<{ ok: boolean; removed: number; error?: string }>
  /** 把失败项重置为待整理，允许重新尝试 */
  memoryDreamRetryFailed: () => Promise<{ ok: boolean; reset: number; error?: string }>
  /** 渲染层录音/分析占用状态，后台整理据此避让 */
  memoryDreamSetBusy?: (busy: boolean) => void
  /** 后台整合状态变化推送 */
  onMemoryDreamChanged: (callback: (status: DreamStatus) => void) => () => void
  /** 读取书级（bookId）或全局（null）记忆文件 */
  transcriptMemoryGet: (bookId: string | null) => Promise<MemoryGetResult>
  transcriptMemoryUpdate: (
    bookId: string | null,
    claimId: string,
    text: string
  ) => Promise<MemoryMutationResult>
  transcriptMemoryDelete: (
    bookId: string | null,
    claimId: string
  ) => Promise<MemoryMutationResult>
  transcriptMemoryChangeStatus: (
    bookId: string | null,
    claimId: string,
    status: MemoryClaimStatus
  ) => Promise<MemoryMutationResult>
  transcriptMemoryMerge: (
    bookId: string | null,
    keepId: string,
    removeId: string
  ) => Promise<MemoryMutationResult>
  /** 清空某本书的 claim；keepUserEdited=true 时保留人工编辑过的条目 */
  transcriptMemoryClearBook: (bookId: string, keepUserEdited: boolean) => Promise<MemoryClearResult>
  /** 清空跨书全局 claim；keepUserEdited=true 时保留人工编辑过的条目 */
  transcriptMemoryClearGlobal: (keepUserEdited: boolean) => Promise<MemoryClearResult>
  transcriptCancelAnalysis: (bookId: string, sessionId: string) => Promise<void>
  transcriptBuildFindingBookmark: (
    bookId: string,
    sessionId: string,
    findingId: string
  ) => Promise<Bookmark | null>
  /** 录音诊断计数增量（只做加法，走会话写队列） */
  transcriptDiagnosticsUpdate: (
    bookId: string,
    sessionId: string,
    delta: Partial<TranscriptDiagnostics>
  ) => Promise<TranscriptSession>
  /** 关闭/重开结果区（跨重启保留） */
  transcriptAnalysisDismiss: (
    bookId: string,
    sessionId: string,
    dismissed: boolean
  ) => Promise<TranscriptSession>
  /** 删除单条 finding：写墓碑，重新整理不复活 */
  transcriptFindingDelete: (
    bookId: string,
    sessionId: string,
    findingId: string
  ) => Promise<TranscriptSession>
  /** 记录「已存为笔记」，把 bookmarkId 落到 finding 上 */
  transcriptFindingPushed: (
    bookId: string,
    sessionId: string,
    findingId: string,
    bookmarkId: string
  ) => Promise<TranscriptSession>
  /** 清空本次整理结果（保留生成时间与墓碑） */
  transcriptAnalysisClear: (
    bookId: string,
    sessionId: string
  ) => Promise<TranscriptSession>
  /** 恢复被删条目：清墓碑，下次整理才重新出现 */
  transcriptAnalysisRestoreFindings: (
    bookId: string,
    sessionId: string
  ) => Promise<TranscriptSession>
  transcriptExportMarkdown: (
    bookId: string,
    sessionId: string,
    bookTitle?: string
  ) => Promise<boolean>
  onTranscriptAnalysisProgress: (
    callback: (progress: TranscriptAnalysisProgress) => void
  ) => () => void
  /** 主窗关闭到托盘前触发：渲染层需收尾录音并释放麦克风 */
  onWindowWillHide: (callback: () => void) => () => void
  // Bookmark operations
  /** 写盘失败必须体现在返回值里，前端不能凭乐观更新就提示「已保存」 */
  saveBookmarks: (
    bookmarks: Bookmark[]
  ) => Promise<{ success: boolean; error?: string } | void>
  loadBookmarks: () => Promise<Bookmark[]>
  // Log operations
  loadLogs: () => Promise<LogEntry[]>
  clearLogs: () => Promise<void>
  // History operations
  loadHistory: () => Promise<HistoryEntry[]>
  clearHistory: () => Promise<void>
  saveHistory: (
    entry: Omit<HistoryEntry, 'id'>
  ) => Promise<{ success: boolean; entry?: HistoryEntry; error?: string }>
  deleteHistory: (id: string) => Promise<{ success: boolean; error?: string }>
  // AI chat operations
  aiChat: (
    requestId: string,
    payload: AiChatPayload
  ) => Promise<{ success: boolean; error?: string }>
  aiCancel: (requestId: string) => Promise<{ success: boolean }>
  /** 重新生成某条消息的推荐追问（结果仍走 onAiChatSuggestions 事件回传）。
   *  带上消息快照与归属信息，主进程在进程内上下文丢失（如重启后）时也能重建。 */
  aiChatSuggestionsRegenerate: (
    requestId: string,
    bookId: string,
    bookTitle: string,
    conversationId: string,
    messages: AiHistoryMessage[]
  ) => Promise<{ ok: boolean }>
  aiHistoryClear: (bookId?: string) => Promise<{ success: boolean; error?: string }>
  aiConvList: (bookId: string) => Promise<{
    activeId: string | null
    conversations: AiConvSummary[]
  }>
  aiConvLoad: (bookId: string, convId: string) => Promise<AiHistoryMessage[]>
  aiConvCreate: (bookId: string, title?: string, options?: AiConvScopeOptions) => Promise<AiConversation>
  /** 恢复该书上次会话；可按章/全书指定 scope */
  aiConvEnsure: (bookId: string, options?: AiConvEnsureOptions) => Promise<AiConversation>
  aiMcpListTools: () => Promise<{
    success: boolean
    tools: Array<{
      exposedName: string
      name: string
      serverId: string
      serverName: string
      description: string
    }>
    error?: string
    message?: string
    /** 分服务错误（部分失败时仍可能有 tools） */
    errors?: string[]
  }>
  aiMcpProbe: (server: AiMcpServerConfig) => Promise<{
    success: boolean
    ok: boolean
    toolCount: number
    tools: string[]
    error?: string
  }>
  aiConvSave: (bookId: string, convId: string, messages: AiHistoryMessage[]) => Promise<{ success: boolean }>
  aiConvDelete: (bookId: string, convId: string) => Promise<{ success: boolean }>
  aiConvRename: (bookId: string, convId: string, title: string) => Promise<{ success: boolean; error?: string }>
  aiConvSetActive: (bookId: string, convId: string) => Promise<{ success: boolean }>
  /** 设置全库会话指定的书（bookIds=null 清除）；返回更新后的列表（或错误） */
  aiConvFocusBooks: (
    bookId: string,
    convId: string,
    bookIds: string[] | null
  ) => Promise<{ success: boolean; error?: string }>
  aiNmemStatus: (force?: boolean) => Promise<AiNmemStatus>
  /** 本书知识库同步状态（本地记录） */
  aiNmemBookStatus: (bookId: string) => Promise<AiBookIngestStatus>
  aiNmemIngest: (book: BookData, options?: { force?: boolean }) => Promise<{
    success: boolean
    ingested?: number
    duplicates?: number
    skipped?: number
    error?: string
  }>
  aiNmemDedupe: () => Promise<{
    success: boolean
    removed?: number
    kept?: number
    groups?: number
    scanned?: number
    error?: string
  }>
  kbReconcile: () => Promise<KbReconcileResult>
  /** 本地即时总览（不打网络）：书架全部书 + 本地账本 + 向量元信息 */
  kbOverview: () => Promise<KbOverviewResult>
  /** 看板对账缓存（上次 reconcile 落盘快照，打开 tab 先读它秒现）；无缓存时返回 null */
  kbReconcileCached: () => Promise<KbReconcileResult | null>
  kbSyncBooks: (payload: { bookIds: string[]; force?: boolean }) => Promise<{
    synced: number
    failed: number
    skipped: number
    results: Array<{ bookId: string; title: string; ok: boolean; skipped?: boolean; error?: string }>
    error?: string
  }>
  kbRemoveBook: (bookId: string) => Promise<{ success: boolean; removed: number; error?: string }>
  kbDeleteSources: (sourceIds: string[]) => Promise<{ removed: number; failed: number }>
  kbVecIngest: (payload: { bookIds: string[] }) => Promise<{
    success: boolean
    results: Array<{ bookId: string; title: string; ok: boolean; error?: string }>
    error?: string
  }>
  onKbSyncProgress: (callback: (progress: {
    done: number
    total: number
    bookId: string
    title: string
    ok: boolean
  }) => void) => () => void
  /** 测试 LLM Wiki 连接；override 为设置页未保存的草稿值 */
  wikiTest: (override?: Partial<Pick<WikiSettings, 'projectRoot' | 'apiBase' | 'apiToken'>>) => Promise<WikiTestResult>
  wikiSelectProjectRoot: (defaultPath?: string) => Promise<{ success: boolean; path?: string; error?: string }>
  wikiListProjects: (
    override?: Partial<Pick<WikiSettings, 'projectRoot' | 'apiBase' | 'apiToken'>>
  ) => Promise<
    { ok: true; projects: WikiProjectOption[]; source?: 'api' | 'local'; warning?: string } | WikiOpError
  >
  wikiPreviewExport: (bookId: string) => Promise<WikiExportPreview | WikiOpError>
  wikiExportBook: (request: {
    bookId: string
    force?: boolean
  }) => Promise<WikiExportResult | WikiOpError>
  wikiCancelExport: (bookId: string) => Promise<{ ok: boolean }>
  wikiGetSync: (bookId?: string) => Promise<WikiSyncSnapshot | WikiOpError>
  onWikiExportProgress: (callback: (progress: WikiExportProgress) => void) => () => void
  aiVecStatus: (bookId: string) => Promise<{
    exists: boolean
    running: boolean
    model?: string
    dimension?: number
    chunkCount?: number
    createdAt?: string
    /** 建库时的正文指纹（旧库缺失）；与当前正文不一致 → 索引过期 */
    sourceFingerprint?: string
    /** 分块总数（覆盖率分母） */
    totalChunks?: number
    /** 嵌入失败被跳过的块数 */
    skippedChunks?: number
    chunkVersion?: number
  }>
  aiVecIngest: (book: BookData) => Promise<{ success: boolean; error?: string }>
  aiVecDelete: (bookId: string) => Promise<{ success: boolean }>
  aiVecCancel: (bookId: string) => Promise<{ success: boolean; error?: string }>
  /** 嵌入连接测试：远程打 /embeddings，本地则加载 GGUF 算一个向量 */
  aiEmbedTest: (settings: AiEmbeddingSettings) => Promise<{
    success: boolean
    dimension?: number
    error?: string
  }>
  /**
   * 搜索渠道连接测试：真实打一次检索（不走自动回退链），返回耗时/条数/错误原文。
   * settings 传表单当前值即可，无需先保存。
   */
  aiWebSearchTest: (payload: {
    settings: AiSettings
    /** 任意内置源 id / 自定义渠道 id，或 'all' 一次测全部 */
    backend: ChannelId | 'all' | 'semantic-scholar' | 'sciverse'
  }) => Promise<{
    ok: boolean
    provider: string
    durationMs: number
    resultCount: number
    /** 注册表源的探测诊断 */
    providerId?: string
    status?: ProviderStatus
    httpStatus?: number
    code?: string
    /** 可执行的处置建议（额度耗尽 / Key 无效 / 限流…） */
    hint?: string
    creditsUsed?: number
    /** backend='all'：每个源一行状态 */
    all?: Array<{
      ok: boolean
      providerId: string
      status: ProviderStatus
      httpStatus?: number
      code?: string
      hint?: string
      creditsUsed?: number
      durationMs: number
      resultCount: number
      samples: string[]
    }>
    /** 前 3 条标题 */
    samples: string[]
    /** 源内实际服务的子渠道（真正吃额度的那个） */
    engine?: string
    error?: string
  }>
  /**
   * 渠道健康看板快照：**不打网络**，只读主进程内的熔断状态机。
   * 可用性文案由渲染层用 `providerAvailability` 派生，IPC 不搬第二份文案。
   */
  aiSearchHealth: () => Promise<{
    ok: boolean
    /** 源 id → 健康记录（status/until/at/durationMs/creditsUsed/hint…） */
    health: Partial<Record<SearchProviderId, ProviderHealthSnapshot>>
    /** 当前顺序（含用户自定义 priority） */
    order: SearchProviderId[]
  }>
  /** 清除熔断（省略 id = 全部清除）；只清运行状态，不改任何配置 */
  aiSearchHealthReset: (id?: SearchProviderId) => Promise<{
    ok: boolean
    cleared: SearchProviderId[]
  }>
  /**
   * 导出联网搜索渠道配置（**含明文 API Key**）→ 弹保存框写 JSON 文件。
   * UI 必须在导出前明确提示「文件里有明文 Key」。
   */
  exportWebSearchChannels: () => Promise<{
    success: boolean
    filePath?: string
    error?: string
  }>
  /**
   * 导入渠道配置：主进程只读文件 + 白名单校验，**不落盘**；
   * 返回 channels 交给渲染层合并进当前表单（沿用「未保存不写盘」语义）。
   */
  importWebSearchChannels: () => Promise<{
    success: boolean
    restored?: number
    channels?: WebSearchChannelBundle
    error?: string
  }>
  onVecProgress: (callback: (progress: {
    bookId: string
    phase: 'chunking' | 'embedding' | 'saving' | 'done' | 'error'
    current: number
    total: number
    totalChunks: number
    /** 因嵌入服务失败被跳过的块数；done 时 >0 表示只建成了一部分 */
    skipped?: number
    error?: string
  }) => void) => () => void
  aiListModels: (config: AiLlmSettings) => Promise<{
    success: boolean
    models?: string[]
    error?: string
  }>
  aiTestModel: (config: AiLlmSettings) => Promise<{
    success: boolean
    models?: string[]
    error?: string
  }>
  /** 检测思考模式：先判断是否思考型，再试禁用参数是否生效（真实小请求，max_tokens=64） */
  aiThinkingProbe: (config: AiLlmSettings) => Promise<AiThinkingProbeResult>
  aiOutlineGenerate: (request: ChapterOutlineGenerateRequest) => Promise<{
    success: boolean
    record?: ChapterOutlineRecord
    error?: string
  }>
  aiOutlineGet: (request: ChapterOutlineGenerateRequest) => Promise<{
    success: boolean
    record?: ChapterOutlineRecord
    error?: string
  }>
  /** 一键为全部书更新大纲（后台运行，通过 onOutlineBatchProgress 推送进度） */
  aiOutlineRegenerateAll: (payload?: { force?: boolean }) => Promise<{
    accepted: boolean
    bookTotal?: number
    reason?: string
  }>
  /** AI 根据章节内容生成章节名（阅读页手动触发；aux 引擎；仅程序拼接/占位名章节） */
  aiChapterTitleGenerate: (request: AiChapterTitleGenerateRequest) => Promise<AiChapterTitleGenerateResult>
  /** 取消正在进行的批量大纲任务 */
  aiOutlineCancelBatch: () => Promise<{ cancelled: boolean }>
  /** 订阅批量大纲进度；返回取消订阅函数 */
  onOutlineBatchProgress: (callback: (progress: OutlineBatchProgress) => void) => () => void
  onAiChatChunk: (callback: (event: AiChatChunkEvent) => void) => () => void
  onAiChatSources: (callback: (event: AiChatSourcesEvent) => void) => () => void
  onAiChatDone: (callback: (event: AiChatDoneEvent) => void) => () => void
  onAiChatError: (callback: (event: AiChatErrorEvent) => void) => () => void
  onAiChatSuggestions: (callback: (event: AiChatSuggestionsEvent) => void) => () => void
  onAiIngestError: (callback: (message: string) => void) => () => void
  // Floating ball
  showFloatingBall: () => Promise<void>
  hideFloatingBall: () => Promise<void>
  floatingBallSetMode: (mode: string) => Promise<void>
  floatingBallResize: (mode: string) => Promise<void>
  floatingBallPlay: () => Promise<void>
  floatingBallPause: () => Promise<void>
  floatingBallPrev: () => Promise<void>
  floatingBallNext: () => Promise<void>
  floatingBallSeekTo: (index: number) => Promise<void>
  floatingBallExpand: () => Promise<void>
  floatingBallShowContextMenu: (state: unknown) => Promise<void>

  // Window operations
  windowMinimize: () => Promise<void>
  windowMaximize: () => Promise<void>
  windowClose: () => Promise<void>
  windowIsMaximized: () => Promise<boolean>
  windowSetOpacity: (opacity: number) => Promise<void>
  windowSetAlwaysOnTop: (flag: boolean) => Promise<void>

  // Playback state (renderer → main, keep-awake)
  setPlaybackActive: (active: boolean) => void

  // Tray events
  onTrayTogglePlay: (callback: () => void) => () => void
  onTrayPrevSentence: (callback: () => void) => () => void
  onTrayNextSentence: (callback: () => void) => () => void

  // Floating ball events
  onFloatingBallPlay: (callback: () => void) => () => void
  onFloatingBallPause: (callback: () => void) => () => void
  onFloatingBallPrev: (callback: () => void) => () => void
  onFloatingBallNext: (callback: () => void) => () => void
  onFloatingBallExpand: (callback: () => void) => () => void
  onFloatingBallRequestOcr: (callback: () => void) => () => void
  onFloatingBallReadClipboard: (callback: (text: string) => void) => () => void
  onFloatingBallPrevChapter: (callback: () => void) => () => void
  onFloatingBallNextChapter: (callback: () => void) => () => void
  onFloatingBallSeekTo: (callback: (index: number) => void) => () => void
  onFloatingBallUpdateState: (callback: (state: Partial<PlayerSnapshot>) => void) => () => void
  onFloatingBallCommand: (callback: (cmd: string, payload?: number) => void) => () => void
  onOcrResult: (callback: (text: string) => void) => () => void
  onOcrError: (callback: (msg: string) => void) => () => void

  // === Floating ball state push ===
  updateFloatingBallState: (state: PlayerSnapshot) => void

  // === Log stream listener ===
  onLogEntry: (callback: (entry: LogEntry) => void) => () => void

  // Screenshot OCR
  startScreenshotOcr: () => Promise<void>
  getScreenshotDataUrl: () => Promise<string>
  submitOcrSelection: (data: {
    dataUrl: string
    x: number
    y: number
    w: number
    h: number
  }) => Promise<void>
  cancelOcrSelection: () => Promise<void>

  // === Custom global shortcuts (player) ===
  /** 运行时更新主进程注册的全局快捷键 */
  applyShortcuts: (shortcuts: Record<string, string>) => void
  /** 监听主进程触发的自定义快捷键动作（回调参数为动作名） */
  onShortcut: (callback: (action: ShortcutAction) => void) => () => void

  // === 文本清洗（纯规则） ===
  /** 规则清洗：应用「设置 → 清洗」中的正则 + 结构性格式优化 */
  enhancedClean: (
    text: string
  ) => Promise<{ success: boolean; text: string; originalLength: number; cleanedLength: number; error?: string }>
  clearCache: (type: string) => Promise<{
    success: boolean
    /** 实际被清理的条目（文件或目录名），用于如实展示范围 */
    removed?: string[]
    /** 单项删除失败的原因；success=false 时界面必须展示 */
    failed?: { path: string; error: string }[]
    error?: string
  }>

  // Audio export
  exportAudio: (params: {
    sentences: string[]
    voiceId: string
    speed: number
    startIndex: number
    endIndex: number
    defaultName: string
    engineId?: string
  }) => Promise<{
    success: boolean
    filePath?: string
    error?: string
    /** 成功合成的句子数 */
    synthesized?: number
    /** 合成失败被跳过的句子数（>0 时界面要提示「部分失败」） */
    failed?: number
    /** 空句子跳过数 */
    skipped?: number
  }>
  onExportProgress: (callback: (data: { current: number; total: number }) => void) => () => void
  onExportComplete: (callback: (data: { filePath: string; size: number }) => void) => () => void
  onExportError: (callback: (data: { message: string }) => void) => () => void

  // Book operations
  deleteBook: (bookId: string) => Promise<BookDeleteResult>
  reprocessBook: (bookId: string) => Promise<{
    success: boolean
    book?: BookData
    stats?: Record<string, number>
    error?: string
  }>
  exportBookmarks: (bookId: string) => Promise<{ success: boolean; error?: string }>
  /** 导出整本书的当前正文：Markdown / TXT / 跟随原格式 */
  exportBook: (bookId: string, format?: BookExportFormatChoice) => Promise<BookExportResult>
  /** 批量导出整本正文：选一次目录，逐本写文件（重名自动加序号） */
  exportBooks: (bookIds: string[], format?: BookExportFormatChoice) => Promise<BookBatchExportResult>
  /** 导出全部笔记与书签为一个 Markdown（按书分组，含原文片段与批注） */
  exportAllNotes: () => Promise<{
    success: boolean
    count?: number
    filePath?: string
    error?: string
  }>
  /** 书籍索引：读取（含 stale 标记：正文变了但索引还在） */
  atlasGet: (bookId: string) => Promise<AtlasGetResult>
  /** 书籍索引：生成单章（force 时忽略缓存） */
  atlasGenerate: (request: {
    bookId: string
    chapterIndex: number
    force?: boolean
  }) => Promise<AtlasGenerateResult>
  /** 书籍索引：全书逐章生成（进度事件 onAtlasProgress，可取消） */
  atlasBrowse: (request: { bookId: string; force?: boolean }) => Promise<AtlasBrowseResult>
  atlasCancel: () => Promise<{ cancelled: boolean }>
  atlasDelete: (bookId: string) => Promise<{ success: boolean; error?: string }>
  onAtlasProgress: (handler: (progress: AtlasProgress) => void) => () => void
  /** 导出校对稿（当前文本 → TXT，每句一行），供外部 Agent 整本校对 */
  exportProofread: (bookId: string) => Promise<{ success: boolean; filePath?: string; error?: string }>
  /** 预览导出校对稿：当前正文句数/字符数/抽样（不落盘），供导出前确认页 */
  exportProofreadPreview: (bookId: string) => Promise<{
    success: boolean
    sentenceCount?: number
    charCount?: number
    preview?: string[]
    error?: string
  }>
  /** 预览校对稿：选文件 → 剥标记+分句，返回统计与抽样，不落盘 */
  proofreadPreview: (bookId: string) => Promise<{
    success: boolean
    canceled?: boolean
    filePath?: string
    stats?: { oldCount: number; newCount: number; unchanged: number; added: number; removed: number }
    preview?: string[]
    error?: string
  }>
  /** 导入校对稿（TXT/MD → 剥标记+分句替换正文；导入前文本备份为 external 版本记录；filePath 来自预览确认） */
  importProofread: (bookId: string, filePath?: string) => Promise<{
    success: boolean
    book?: BookData
    stats?: { oldCount: number; newCount: number }
    error?: string
  }>

  // Cover operations
  /** source 决定封面来源：ai/custom 不会被「重新生成全部封面」覆盖（缺省 auto） */
  saveCover: (
    bookId: string,
    dataUrl: string,
    source?: 'auto' | 'custom' | 'ai'
  ) => Promise<{ success: boolean; coverPath?: string; error?: string }>
  uploadCover: (bookId: string) => Promise<{ success: boolean; coverPath?: string; error?: string }>
  getCoverDataUrl: (bookId: string) => Promise<string | null>
  /**
   * AI 生成封面**背景**（不含文字）：主进程调生图端点 + 磁盘缓存，
   * 渲染层拿到 data URL 后叠字并走 `saveCover`。
   * 失败不抛异常，返回 `{ ok:false, error }`。
   */
  generateAiCover: (
    bookId: string,
    input: { title: string; author?: string; ignoreCache?: boolean }
  ) => Promise<AiCoverGenerateResult>
  /** 用（可未保存的）草稿配置试生成一张示例图，供设置页预览 */
  testAiCover: (draft?: Partial<AiCoverImageSettings>) => Promise<AiCoverGenerateResult>

  // === 桌面字幕 ===
  /** 显示字幕窗口 */
  subtitleShow: () => Promise<void>
  /** 隐藏字幕窗口 */
  subtitleHide: () => Promise<void>
  /** 获取字幕样式 */
  subtitleGetStyle: () => Promise<SubtitleStyle>
  /** 设置字幕样式 */
  subtitleSetStyle: (style: Partial<SubtitleStyle>) => Promise<void>
  /** 发送字幕更新（主窗口 → 字幕窗口） */
  subtitleSendUpdate: (data: {
    text: string
    bookTitle?: string
    chapterTitle?: string
    isPlaying?: boolean
    hasContent?: boolean
    progressPercent?: number
  }) => void
  /** 监听字幕隐藏事件 */
  onSubtitleHidden: (callback: () => void) => () => void
  /** 字幕窗口播放控制 → 主窗口 */
  onSubtitlePlay: (callback: () => void) => () => void
  onSubtitlePause: (callback: () => void) => () => void
  onSubtitlePrev: (callback: () => void) => () => void
  onSubtitleNext: (callback: () => void) => () => void
  /** 字幕窗口 → 主进程播放控制 */
  subtitlePlay: () => Promise<void>
  subtitlePause: () => Promise<void>
  subtitlePrev: () => Promise<void>
  subtitleNext: () => Promise<void>
  /** 字幕窗口 → 打开主窗口 */
  subtitleOpenMain: () => Promise<void>
  /** 字幕窗口右键菜单 */
  subtitleShowContextMenu: () => Promise<void>
  /** 监听主进程推送的字幕文本/样式 */
  onSubtitleUpdate: (
    callback: (data: {
      text?: string
      bookTitle?: string
      chapterTitle?: string
      style?: SubtitleStyle
    }) => void
  ) => () => void
  /** 监听主进程推送的播放状态 */
  onSubtitleState: (
    callback: (data: { isPlaying?: boolean; hasContent?: boolean; progressPercent?: number }) => void
  ) => () => void

  // === 数据目录管理 ===
  /** 获取当前数据目录路径 */
  dataDirGet: () => Promise<string>
  /** 获取默认数据目录路径 */
  dataDirGetDefault: () => Promise<string>
  /** 在系统文件管理器中打开文件夹 */
  dataDirOpen: (dirPath?: string) => Promise<{ success: boolean; error?: string }>
  /** 在系统文件管理器中定位文件（文件缺失时回退打开所在文件夹） */
  showItemInFolder: (filePath: string) => Promise<{ success: boolean; error?: string; fallback?: 'folder' }>
  /** 选择文件夹对话框 */
  dataDirSelect: () => Promise<{ success: boolean; path?: string; error?: string }>
  /** 验证路径有效性 */
  dataDirValidate: (dirPath: string) => Promise<{ valid: boolean; error?: string; path: string }>
  /** 迁移数据到新目录 */
  dataDirMigrate: (newDir: string) => Promise<{
    success: boolean
    migrated?: boolean
    oldPath?: string
    newPath?: string
    /** 冲突或被拒绝时列出会被覆盖/已存在的问题路径 */
    conflicts?: string[]
    /** 已经复制到目标目录的条目数（中断时说明部分迁移） */
    moved?: number
    error?: string
    message?: string
  }>
  // === 背景图 ===
  /** 上传自定义背景图：弹文件选择框，复制到数据目录，返回相对路径 */
  backgroundAdd: () => Promise<{ success: boolean; customPath?: string; error?: string }>
  /** 解析图源为 data URL；文件缺失返回 null */
  backgroundResolve: (source: 'preset' | 'custom', key: string | null) => Promise<string | null>
  /** 删除自定义背景图文件 */
  backgroundRemove: (customPath: string) => Promise<{ success: boolean; error?: string }>
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: Api
  }
}

// Data types
export interface Chapter {
  title: string
  originalTitle?: string
  customTitle?: string
  startIndex: number
  sentenceCount: number
}

export type ChapterOutlineStatus = 'queued' | 'generating' | 'generated' | 'short_chapter' | 'failed'

/** 阿基米德支点：本章中「一处理解关键」的句偏移 + 为何是支点 */
export interface ChapterHinge {
  /** 句偏移（相对章首） */
  at: number
  /** 为何这是支点：一句话说明思想张力或认知转折 */
  insight: string
}

export interface ChapterOutlineSection {
  id: string
  originalTitle: string
  customTitle?: string
  point?: string
  summary?: string
  startOffset: number
}

export interface ChapterOutlineRecord {
  bookId: string
  chapterKey: string
  chapterIndex: number
  contentHash: string
  status: ChapterOutlineStatus
  /**
   * 产物形态版本。
   * 3 = 纯文本内容简述（summary/summaryLength）；2 = ChapterBrief（旧）；1/缺省 = 旧目录式。
   * 命中规则：只有 schemaVersion >= 3 才算命中；旧 schema 视为 miss 触发重生。
   */
  schemaVersion?: number
  /** schema=3：纯文本内容简述 */
  summary?: string
  /** schema=3：生成时的目标字数档位 */
  summaryLength?: number
  generatedAt?: string
  error?: string
  // 以下旧字段保留为可选（schema=3 不再写入，仅旧记录读取时有值）
  minimumSections?: number
  sections?: ChapterOutlineSection[]
  /** schema=2：本章一句话主张 */
  thesis?: string
  /** schema=2：读懂本章差在哪（为何重要） */
  whyItMatters?: string
  /** schema=2：1～3 个阿基米德支点 */
  hinges?: ChapterHinge[]
}

export interface ChapterOutlineGenerateRequest {
  bookId: string
  chapterIndex: number
  chapterKey: string
  /** true = 忽略已有缓存，强制重新生成 */
  force?: boolean
  /** 覆盖智能路由的目标字数；不传则按章节字符数自动选择 */
  summaryLength?: number
  /**
   * 仅内存临时书（剪贴板/OCR/悬浮球/快速文本朗读，BookData.ephemeral=true）携带：
   * 渲染端随包带当前章正文。主进程仅在书架库查无此书时使用；
   * 书架命中时一律以库内 canonical 正文为准（包内文本被忽略，防伪造）。
   */
  ephemeralText?: {
    chapterTitle: string
    sentences: string[]
  }
}

/** 批量大纲生成进度事件（与 electron/services/ai/outline-batch.ts 保持一致） */
export interface OutlineBatchProgress {
  /** 'book' = 处理中，'done' = 全部结束（含被取消） */
  phase: 'book' | 'done'
  bookIndex: number
  bookTotal: number
  bookTitle: string
  chapterIndex: number
  chapterTotal: number
  succeeded: number
  failed: number
  skipped: number
}

/** AI 章节名生成：单章请求条目（渲染层按 isAiRenamableTitle 过滤后携带） */
export interface AiChapterTitleItem {
  /** chapters 下标 */
  index: number
  /** 当前标题（诊断用） */
  title: string
  /** 章节开头内容样本（约 400 字） */
  sampleText: string
  sentenceCount: number
}

/** AI 章节名生成请求 */
export interface AiChapterTitleGenerateRequest {
  bookId: string
  bookTitle: string
  items: AiChapterTitleItem[]
}

/** AI 章节名生成结果：title=成功（写 customTitle），error=失败（保留原标题） */
export interface AiChapterTitleGenerateResult {
  success: boolean
  results?: Array<{ index: number; title?: string; error?: string }>
  error?: string
}

export interface Sentence {
  index: number
  text: string
  chapterIndex: number
}

// === 结构化阅读（切片 A）===
export type BlockType =
  | 'heading'
  | 'paragraph'
  | 'footnote'
  | 'endnote'
  | 'quote'
  | 'list'
  | 'code'
  | 'table'
  | 'page_break'
  | 'toc_entry'

export interface Block {
  blockId: string
  type: BlockType
  level?: number
  text: string
  ttsSkip: boolean
  sentenceRange: [number, number]
  meta?: Record<string, string>
}

export interface StructuredChapter {
  title: string
  level: number
  blocks: Block[]
  sentenceRange: [number, number]
}

export interface StructureMeta {
  schemaVersion: 1
  contentHash: string
  sourceFormat: string
}

/** 书架卡片展示所需的最小子集（不含 sentences/chapters/structure 等重数据） */
export interface ShelfBook {
  id: string
  title: string
  author: string
  coverPath?: string
  coverSource?: 'auto' | 'custom' | 'ai'
  filePath: string
  format: string
  sentenceCount: number
  chapterCount: number
  addedAt: string
  lastReadAt: string
  progressPercent: number
  isCompleted: boolean
  currentSentenceIndex: number
  currentChapterIndex: number
}

/** 预选页分章模式：原始=书签边界(+超长切段)；合并=自适应阈值~400；智能=自适应+段落停顿+保留小章标题；自定义=在任意基础模式上手动合并相邻章节 */
export type ChapterMode = 'original' | 'merged' | 'smart' | 'custom'

/** 导入时读到的书签/目录分界点（原料，切换原始/合并时共用） */
export interface ChapterBoundary {
  title: string
  sentenceIndex: number
  depth?: number
}

export interface BookData {
  id: string
  title: string
  /** 最近一次文件解析得到的标题；用户修改 title 后重处理仍保留自定义标题 */
  originalTitle?: string
  author: string
  coverPath?: string
  /** auto=程序化生成(随生成器升级自动更新), custom=用户手动上传, ai=AI 插画生成 */
  coverSource?: 'auto' | 'custom' | 'ai'
  filePath: string
  format: string
  sentences: string[]
  /** 句子总数（启动时从 index 读取，无需加载完整 sentences 数组） */
  sentenceCount?: number
  chapterCount?: number
  chapters: Chapter[]
  /**
   * 书签/目录原料边界。预选页「原始/合并」都从此派生；
   * 缺省时用当前 chapters 反推（旧书迁移）。
   */
  sourceBoundaries?: ChapterBoundary[]
  /** 当前 chapters 对应的分章模式；确认阅读时写库 */
  chapterMode?: ChapterMode
  currentChapterIndex: number
  currentSentenceIndex: number
  currentTimeOffset?: number
  progressPercent: number
  timeMap?: number[] // timeMap[i] = cumulative ms at start of sentence i; -1 = estimated from char count
  isCompleted: boolean
  addedAt: string
  lastReadAt: string
  bookmarks?: Bookmark[]
  /** 导入时的原始解析文本（真·原文，清洗/版本切换/自动保存均不覆盖） */
  originalSentences?: string[]
  /** 编辑记录：文本处理的历史版本 */
  editHistory?: EditRecord[]
  /** 结构化内容（MD/EPUB 解析产出，旧书 fallback 为 pseudo） */
  structure?: StructuredChapter[]
  structureMeta?: StructureMeta
  /**
   * 导入期临时字段（不落库）：全书级「原始换行」句末下标（升序）。
   * 仅 TXT/PDF/DOCX/HTML 这类无 structure 的书源在 parse → generatePseudoStructure
   * 之间传递，用来给伪段落补 `meta.lineBreaks`。
   */
  lineBreaks?: number[]
  /**
   * 纯内存临时书（剪贴板/OCR/悬浮球/快速文本朗读）：不入库、不落盘、不进知识库。
   * 仅 startReadingText 构造时置 true；大纲等需要正文的 IPC 改走 ephemeralText 随包通道。
   */
  ephemeral?: boolean
}

export interface AlbumItem {
  resourceType: 'book' | 'audio'
  resourceId: string
}

export interface CustomAlbum {
  id: string
  title: string
  parentId: string | null
  items: AlbumItem[]
  createdAt: string
  updatedAt: string
}

export type BookPatch =
  | { kind: 'rename-book'; title: string }
  | { kind: 'chapter-titles'; titles: Array<{ index: number; title: string }> }
  | { kind: 'delete-edit-record'; recordId: string }

export interface EditRecord {
  id: string
  type: 'trim-spaces' | 'ai-clean' | 'manual' | 'external'
  label: string
  timestamp: string
  sentenceCount: number
  sentences: string[]
}

export interface Bookmark {
  id: string
  bookId: string
  bookTitle?: string
  sentenceIndex: number
  chapterIndex: number
  content: string
  note: string
  createdAt: string
  /** 'note' = 选区片段笔记；缺省 = 整句书签（旧记录一律按 bookmark 处理） */
  kind?: 'bookmark' | 'note'
  /** 片段笔记的选中原文（kind='note' 时有值；content 仍存所在整句，用于定位与上下文） */
  quote?: string
  /** 章锚点（`index:startIndex:sentenceCount`）：句子索引漂移时可判断该笔记定位是否还可靠 */
  chapterKey?: string
}

// === 书籍索引（atlas）：把「谁/什么概念在哪些章出现过」变成可查索引 ===

export type AtlasEntityKind = 'person' | 'concept' | 'term' | 'place' | 'org'

export interface AtlasMention {
  chapterIndex: number
  chapterKey: string
  /** 该章出现次数（确定性统计，不由模型给） */
  count: number
}

export interface AtlasEntity {
  id: string
  name: string
  kind: AtlasEntityKind
  aliases: string[]
  definition: string
  firstChapter: number
  mentions: AtlasMention[]
}

export interface AtlasRelation {
  a: string
  b: string
  kind: 'cooccur'
  /** 共现章数 / min(两实体出现章数) */
  weight: number
  chapters: number[]
}

export interface AtlasChapterStatus {
  status: 'extracted' | 'failed'
  contentHash: string
  entityCount: number
  extractedAt: string
  error?: string
}

export interface AtlasFile {
  version: number
  bookId: string
  /** 生成时的 structureMeta.contentHash；变了说明正文已变，索引标记过期 */
  contentHash: string
  generatedAt: string
  entities: AtlasEntity[]
  relations: AtlasRelation[]
  chapterStatus: Record<string, AtlasChapterStatus>
}

export interface AtlasProgress {
  bookId: string
  chapterIndex: number
  chapterTotal: number
  done: number
  failed: number
}

export interface AtlasGetResult {
  success: boolean
  atlas?: AtlasFile
  stale?: boolean
  chapterCount?: number
  error?: string
}

export interface AtlasGenerateResult {
  success: boolean
  atlas?: AtlasFile
  cached?: boolean
  error?: string
}

export interface AtlasBrowseResult {
  success: boolean
  done?: number
  failed?: number
  cancelled?: boolean
  error?: string
}

export interface LogEntry {
  id: string
  timestamp: string
  level: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'
  source: string
  message: string
  details: string | null
  context: Record<string, unknown>
}

export interface HistoryEntry {
  id: string
  bookId: string
  bookTitle: string
  chapterIndex: number
  chapterTitle: string
  startSentenceIndex: number
  endSentenceIndex?: number
  startTime: string
  endTime: string
  durationSeconds: number
  contentPreview: string
  isCompleted: boolean
  engineUsed?: string
  sentenceRange?: { start: number; end: number } | null
}

export type AiMessageRole = 'system' | 'user' | 'assistant' | 'tool'

/** OpenAI 兼容 tool call（agent 循环用，一般不落盘历史） */
export interface AiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface AiPromptMessage {
  role: AiMessageRole
  content: string
  /** role=tool 时关联的 call id */
  tool_call_id?: string
  /** 可选函数名 */
  name?: string
  /** role=assistant 且请求工具时 */
  tool_calls?: AiToolCall[]
}

/** MCP 外部工具服务配置 */
export interface AiMcpServerConfig {
  id: string
  name: string
  enabled: boolean
  transport: 'stdio' | 'http'
  /** stdio：可执行文件（如 uvx / npx / python） */
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  /** http：JSON-RPC 端点 */
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
  description?: string
}

export interface AiMcpSettings {
  /** 总开关：关闭则不拉起任何 MCP 进程 */
  enabled: boolean
  servers: AiMcpServerConfig[]
}

export interface AiAgentSettings {
  /**
   * auto：有可用工具则走 tool-calling agent；否则旧预检索
   * tools：强制 agent（无工具则纯对话）
   * prefetch：旧行为，宿主先查再答、不下发 tools
   */
  mode: 'auto' | 'tools' | 'prefetch'
  /** agent 最大工具轮数 */
  maxToolRounds: number
}

/** 落盘历史：不含 tool 轮中间消息 */
export interface AiHistoryMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  /** 稳定消息 ID；旧历史可能缺失，加载时会补齐 */
  id?: string
  /** 生成该消息的请求 ID；用于「换一批」回源。旧历史可能缺失，缺失时加载后由前端补一个 */
  requestId?: string
  sources?: AiSourceRef[]
  /** 联网搜索结果（与书内 sources 分离，刷新后仍保留） */
  webSources?: AiWebSourceRef[]
  /** 本轮是否启用了联网搜索 */
  webSearchUsed?: boolean
  /** 本轮工具调用痕迹（含 MCP） */
  toolTraces?: AiToolTrace[]
  /** 本轮按时间排列的思考/工具/正文；旧历史可缺省，加载时从 reasoning+toolTraces+content 合成 */
  steps?: AiTurnStep[]
  /** 模型原生思考链（DeepSeek-R1 等 reasoning_content） */
  reasoning?: string
  /** @deprecated 旧伪思考模式字段，加载时忽略 */
  thinkingMode?: boolean
  retrievalStatus?: 'done' | 'offline' | 'error' | 'skipped'
  retrievalError?: string
  /** 推荐跟进问题（随消息落盘，刷新后仍可点击） */
  suggestions?: string[]
  /** 重新生成前的历史回答版本（旧→新；消息体始终保存最新版）。旧数据缺省 = 单版本 */
  versions?: AiAnswerVersion[]
  /** 上次生成是否被用户停止（半截/超时截断），归档版本时用来标记「未完成」 */
  cancelled?: boolean
  /** 本轮提问带的口述/记忆范围（落盘；用于重开后仍能看出基于哪场录音、[T]/[K] 回跳） */
  askContext?: AiAskContextSummary
}

/** 助手回答的历史版本快照（重新生成/重试前的旧回答）。消息体永远是最新版，旧版按时间序放 versions[] */
export interface AiAnswerVersion {
  id?: string
  content: string
  status: 'complete' | 'error' | 'cancelled'
  error?: string
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  toolTraces?: AiToolTrace[]
  steps?: AiTurnStep[]
  reasoning?: string
  retrievalStatus?: 'done' | 'offline' | 'error' | 'skipped'
  createdAt: string
}

export interface AiConversation {
  id: string
  title: string
  createdAt: string
  updatedAt?: string
  messages: AiHistoryMessage[]
  /** 缺省视为全书会话（旧数据迁移） */
  scope?: AiConvScope
  chapterKey?: string
  /** 全库会话（scope=global）指定的书：检索只在这几本内进行；null/缺省=全库 */
  focusedBookIds?: string[]
}

export interface AiLlmSettings {
  baseUrl: string
  apiKey: string
  model: string
  fallbackModel: string
  temperature: number
  timeoutMs: number
  /**
   * 关闭这台引擎的模型思考（设置 → 模型 → 引擎卡内开关，缺省=不干预）。
   * true = 对已适配厂商下发「禁用思考」参数，避免 reasoning 吃掉小任务的输出预算。
   * 按引擎存，因为能不能关是单台模型/厂商的能力（见引擎卡里的「检测思考」）。
   */
  disableThinking?: boolean
}

/** 「检测思考」的分类结论 */
export type AiThinkingProbeKind = 'not-thinking' | 'off-ok' | 'ignored' | 'refused' | 'error'

/**
 * 「检测思考」结果。会真实打 1~2 次极小的对话请求（max_tokens=64），用于回答两个问题：
 * 1. 这个模型是不是思考型（不带参数时 reasoning_tokens > 0）
 * 2. 若是，厂商认不认 `thinking:{type:'disabled'}`（生效 / 被忽略 / 直接拒绝）
 */
export interface AiThinkingProbeResult {
  ok: boolean
  kind: AiThinkingProbeKind
  /** 给用户看的一句话结论 */
  message: string
  /** 探测耗时（所有请求合计） */
  latencyMs: number
  /** 是否思考型 */
  thinking?: boolean
  /** 带禁用参数后的 reasoning_tokens；refused 时为空 */
  reasoningTokens?: number
  /** 失败时的原始错误片段 */
  detail?: string
}

export type AiProvider = 'openai' | 'zhipu' | 'volcengine' | 'deepseek' | 'siliconflow' | 'dashscope' | 'moonshot' | 'spark' | 'other'

export interface AiEngine extends AiLlmSettings {
  id: string
  name: string
  provider?: AiProvider
}

export interface AiNmemSettings {
  enabled: boolean
  baseUrl: string
  autoIngest: boolean
  healthTimeoutMs: number
  searchTimeoutMs: number
  ingestTimeoutMs: number
  statusCacheMs: number
}

export interface AiEmbeddingSettings {
  baseUrl: string
  apiKey: string
  model: string
  /** 向量维度，0 = 使用模型默认 */
  dimension: number
  /** 批量 ingest 每批条数 */
  batchSize: number
  /** 本地 GGUF 嵌入（node-llama-cpp 进程内推理），不经过任何服务 */
  local?: boolean
  /** 本地模型文件路径（local=true 时生效，如 xxx/bge-m3-q8_0.gguf） */
  modelPath?: string
}

/** 嵌入引擎卡片；ingest 仍读 `embedding`（= 当前选中的这一台） */
export interface AiEmbeddingEngine extends AiEmbeddingSettings {
  id: string
  name: string
  provider?: AiProvider
}

/**
 * AI 生成书籍封面的生图配置。
 * 与对话/嵌入引擎完全解耦：生图端点、模型名与 chat 模型无关，
 * 混用会让人误以为改对话模型会影响封面。
 * 源元数据（默认地址/模型/尺寸字段/价格）单点在 `src/coverProviders.ts`。
 */
export interface AiCoverImageSettings {
  enabled: boolean
  /** 生图源；`custom` = 任意 OpenAI 兼容端点 */
  provider: CoverProviderId
  baseUrl: string
  apiKey: string
  model: string
  /** 传尺寸参数的值，字段名由源的 `sizeField` 决定 */
  size: string
  /** 风格提示词（画面描述）；书名/作者由主进程追加为主题线索 */
  stylePrompt: string
  /**
   * 文字策略：
   * - `overlay`（默认）：AI 只画背景，书名/作者由渲染层 canvas 叠加，文字一定正确；
   * - `native`：书名交给生图模型直接画进画面，视觉更一体，但可能错字/糊字，
   *   只建议配 CogView-4 / Qwen-Image 这类有文字渲染能力的模型。
   */
  textMode: CoverTextMode
  /**
   * overlay 叠字的标题排法：`auto` 短中文书名竖排，其余横排；
   * `horizontal` / `vertical` 为显式选项。native 模式不生效（文字由模型排）。
   */
  titleLayout: AiCoverTitleLayout
  /**
   * 艺术方向：决定画面用什么表现物（人物肖像 / 双人 / 静物 / 场景 / 符号）。
   * `auto` = 按书稳定轮换，重新生成时随机换一种；也可固定为某个方向。
   */
  artDirection: CoverArtDirectionId
  /** 成品质感：自然插画 / 双色孔版 */
  finish: CoverFinish
  /** 标题呈现：经典叠字 / 文字即图形 */
  titleStyle: CoverTitleStyle
  /** 系列化配色：同作者共用一套双色，整排书架更像一个出版系列 */
  seriesDesign: boolean
}

/** 单次 AI 封面生成的返回（IPC 不抛异常，失败走 ok/error） */
export interface AiCoverGenerateResult {
  ok: boolean
  error?: string
  /** 纯背景插画 data URL（文字由渲染层叠加，避免模型画糊字） */
  backgroundDataUrl?: string
  /** 命中磁盘背景缓存（未发起请求） */
  cached?: boolean
  /** 背景缓存文件名（排查用） */
  cacheFile?: string
  /**
   * 本次实际使用的文字策略（由主进程配置决定，渲染层据此决定是否叠字）。
   * 不让渲染层自己读配置：设置可能刚改未保存，两边判断会不一致。
   */
  textMode?: CoverTextMode
  /** overlay 叠字时实际使用的标题排法（主进程按配置解析，渲染层照此绘制） */
  titleLayout?: AiCoverTitleLayout
  /** 本次实际使用的艺术方向（auto 也会解析成具体方向，便于排查与展示） */
  artDirection?: CoverArtDirectionId
  /** 标题纵向位置：顶部 / 中部 / 底部 */
  titlePlacement?: 'top' | 'middle' | 'bottom'
  /** 实际生效的成品质感 / 标题风格 / 系列配色（渲染层照此绘制，避免两层各读配置） */
  finish?: CoverFinish
  titleStyle?: CoverTitleStyle
  seriesDesign?: boolean
  /**
   * 程序化生成封面：true 表示这次没有调用生图服务，`backgroundDataUrl` 为空，
   * 渲染层应改用 `generateGenerativeCoverDataUrl` 本地绘制。
   */
  generative?: boolean
  /** 根据本书章节/正文生成的画面意象（让生图结果与内容相关） */
  concept?: string
  /** 意象来源：cache=复用 / aux=小任务引擎生成 / rules=规则降级 */
  conceptSource?: 'cache' | 'aux' | 'rules'
  /** 实际用于封面的书名（已去文件名/版本噪音，并经 AI 纠错闸门）；缺失时渲染层退回本地清洗 */
  displayTitle?: string
  /** 实际用于封面的作者；空串表示不画作者 */
  displayAuthor?: string
}

/** AI 封面生图引擎卡片（与对话 AiEngine / 嵌入 AiEmbeddingEngine 同一形态） */
export interface AiCoverEngine extends AiCoverImageSettings {
  id: string
  name: string
}

export interface AiSettings {
  nmem: AiNmemSettings
  embedding: AiEmbeddingSettings
  /** 嵌入引擎列表；缺省由 merge 从 embedding 生成一台 */
  embeddingEngines: AiEmbeddingEngine[]
  /** @deprecated 向后兼容，优先使用 engines */
  llm: AiLlmSettings
  engines: AiEngine[]
  taskAssignment: {
    chat: string
    embedding: string
    /** 小任务（速答）引擎：推荐追问 / AI 章节名 / 标题精修 / 封面意象 / 网页综合；'auto' = 跟随对话引擎 */
    aux: string
    /**
     * 深度任务引擎：章节大纲 / 书籍索引 / 转写分析 / 记忆整理。
     * 'auto' = 跟随小任务引擎（旧配置没有该键 → 按 auto 处理，行为与两档时代一致）。
     */
    deep: string
  }
  /** 真 MCP 宿主（stdio/HTTP） */
  mcp: AiMcpSettings
  /** 工具调用 agent */
  agent: AiAgentSettings
  /** AI 封面生图引擎列表（与对话/嵌入引擎一样可多张、可设默认） */
  coverEngines: AiCoverEngine[]
  /** 当前生效的封面生图引擎 id；非法/已删时由 resolveCoverEngine 回落第一张 */
  coverActiveId: string
  webSearch: {
    enabled: boolean
    /** 联网搜索系统提示词（可在高级设置编辑） */
    prompt: string
    /**
     * 搜索后端：与对话模型完全解耦。
     * - auto：按注册表顺序（`orderedProviders`）依次尝试可用源
     * - SearchProviderId：强制指定某一个源（失败仍可落 DDG 兜底）
     * - none：不发起真实搜索
     * 源清单与顺序见 `src/searchProviders.ts`（单点定义）。
     */
    backend?: 'auto' | 'none' | SearchProviderId
    /** 每次搜索最多返回条数 1–10 */
    maxResults?: number
    /**
     * 各搜索源的凭据配置（**新形态**，新增源只改这里，不改类型）。
     * 源 id 与元数据见 `src/searchProviders.ts`。
     */
    providers?: SearchProviderConfigs
    /**
     * Firecrawl 抓正文开关（成本敏感：`scrapeOptions` 按页额外计费）。
     * 默认 false = 只取搜索结果自带描述。
     */
    firecrawlScrape?: boolean
    /** @deprecated 旧平铺字段：已迁移到 `providers.ollama.apiKey`，保留读（懒迁移） */
    ollamaApiKey?: string
    /** @deprecated 同上 */
    ollamaBaseUrl?: string
    /**
     * 豆包搜索（火山方舟）模型 id。默认 `doubao-seed-2-1-lite-260915`（本机验证可访问）。
     * 换 pro/turbo 前需先在方舟控制台开通，否则报 ModelNotOpen。
     */
    doubaoModel?: string
    /**
     * 豆包调用档位：
     * - `fast`（默认）：联网内容插件 + 禁思考 → 实测约 8 秒、output 342 token
     * - `deep`：豆包搜索 Custom 版（`sources:['doubao']`）→ 28~57 秒、来源更全
     * ⚠️ 两档不能混用开关：deep 形态下带 `thinking:disabled` 会被方舟判 403。
     */
    doubaoMode?: 'fast' | 'deep'
    /**
     * 用户自定义检索渠道（运行时增删，不用改代码）。
     * 每个渠道 = 一个 HTTP 请求模板 + 结果字段路径，可接自建 SearXNG / 内网检索网关等。
     */
    customChannels?: CustomSearchChannel[]
    /**
     * Semantic Scholar 学术论文检索（免费，社科/理工通用）。
     * 可与普通联网并行；无需 Key，可选填 Key 提高配额。
     */
    academicEnabled?: boolean
    semanticScholarApiKey?: string
    /**
     * SciVerse（sciverse.space）学术元搜索。
     * 需 Bearer Token；免费起步配额。与 Semantic Scholar 可并行。
     */
    sciverseEnabled?: boolean
    sciverseApiKey?: string
    /** 默认 https://api.sciverse.space */
    sciverseBaseUrl?: string
  }
  retrieval: {
    enabled: boolean
    /** 本轮最多引用几条书内记忆（检索 topK） */
    topK: number
    /** 注入模型的书内证据总字符上限 */
    maxContextChars: number
  }
  chat: {
    systemPrompt: string
    evidencePrompt: string
    readerContextPrompt: string
    selectionPrompt: string
    /** 「当前章」注入提示词（本章 ≤ fullTextMaxChars 时每轮可注入） */
    fullTextInjectPrompt: string
    /** 本章注入字数上限（默认 50000，按当前章计，非全书） */
    fullTextMaxChars: number
    /** 大纲生成 system 提示词 */
    outlineSystemPrompt: string
    /** 大纲简述字数路由：按章节字符数分档决定目标字数。按 maxChars 升序，命中第一个 maxChars >= 章字符数的档位 */
    outlineLengthTiers: Array<{ maxChars: number; targetWords: number }>
    maxHistoryMessages: number
    greetingPatterns: string[]
    chapterPatterns: string[]
    bookWidePatterns: string[]
    /** 对话标题自动精修（走小任务引擎；规则标题为即时兜底） */
    titlePolish?: boolean
  }
}

/** 本书阅读笔记（选区片段 + 批注）：作为对话的额外证据层，回答里用 [M1]… 引用 */
export interface AiChatNoteRef {
  quote: string
  note?: string
  sentenceIndex: number
  chapterIndex: number
}

/** 书籍索引实体卡：作为对话的背景知识（不是原文，不参与引用编号） */
export interface AiChatEntityCard {
  name: string
  kind: AtlasEntityKind
  aliases: string[]
  definition: string
}

/** 提问材料：本次口述的一段（编号 [T1]…） */
export interface AiChatTranscriptSegment {
  id: string
  /** 会话内毫秒时钟 */
  startTime: number
  endTime: number
  intent?: TranscriptSegment['intent']
  text: string
  /** true = 人工改稿（回答里不能当成 ASR 原话） */
  edited?: boolean
}

export interface AiChatTranscriptContext {
  sessionId: string
  sessionStartTime: number
  segments: AiChatTranscriptSegment[]
  omitted?: { segments: number; chars: number }
}

/** 提问材料：一条认知记忆（编号 [K1]…） */
export interface AiChatMemoryClaimRef {
  id: string
  bookId: string | null
  kind: string
  status: string
  text: string
  chapterKey?: string
  evidence?: Array<{ sessionId: string; segmentIds: string[]; quote?: string }>
}

export interface AiChatMemoryContext {
  /** book=本书记忆；global=不分书的全局记忆（memory/global.json）；wiki 预留给 LLM Wiki 只读检索 */
  scope: 'book' | 'global' | 'wiki'
  claims: AiChatMemoryClaimRef[]
  omitted?: number
}

/**
 * 提问范围摘要：随消息落进对话历史，重开后仍能看出「这条回答基于哪场录音」。
 * 只存 id 索引与计数，不重复存正文。
 */
export interface AiAskTranscriptRef {
  index: number
  segmentId: string
  startTime: number
  intent?: string
  edited?: boolean
}

export interface AiAskMemoryRef {
  index: number
  claimId: string
}

export interface AiAskContextSummary {
  bookId?: string
  sessionId?: string
  /** 录音开始时间：消息上显示「基于 14:02 的录音」 */
  sessionStartTime?: number
  transcriptRefs?: AiAskTranscriptRef[]
  omittedSegments?: number
  memoryScope?: 'book' | 'global' | 'wiki'
  memoryRefs?: AiAskMemoryRef[]
  omittedMemory?: number
  generatedAt: string
}

export interface AiChatPayload {
  bookId: string
  bookTitle: string
  /** 目标会话；缺失时后端写入该书 active 会话（兼容旧调用） */
  conversationId?: string
  /**
   * 会话范围：book = 全书模式（不注入当前章正文，只按整本检索证据作答）；
   * chapter/缺省 = 本章模式（现状）。
   */
  scope?: AiConvScope
  messages: AiHistoryMessage[]
  autoContext?: string
  currentChapterIndex?: number
  quotes?: string[]
  /**
   * 本书笔记：作为额外证据层注入（自带 4000 字符封顶，不参与 60000 丢弃链）。
   * 全库会话不传（笔记没有跨书归属信息）。
   */
  notes?: AiChatNoteRef[]
  /**
   * 本次口述材料（转写台「问这次口述」）：自带 12000 字符封顶，不参与 60000 丢弃链。
   * 引用编号独立命名空间 [T1]…，与 [N]/[W]/[M] 不混号。
   */
  transcriptContext?: AiChatTranscriptContext
  /** 本书记忆/全局记忆材料：自带 4000 字符封顶，引用编号 [K1]… */
  memoryContext?: AiChatMemoryContext
  /**
   * 本章实体卡（来自书籍索引）：帮助模型理解称谓与指代。
   * 自带 2000 字符封顶；只作背景，不参与 [N]/[W]/[M] 引用编号。
   */
  entityCards?: AiChatEntityCard[]
  /**
   * 本轮是否注入「当前章节」正文（本章字数 ≤ fullTextMaxChars 时每轮可注入，保证追问仍有上下文）。
   * 注入后仍会做知识库检索。
   */
  injectFullText?: boolean
  /** 待注入的当前章正文 */
  fullText?: string
  /** 本轮是否开启思考模式（分步推理提示） */
  thinkingMode?: boolean
  /** 本轮强制模型先调至少一个工具再答；缺省=false。只影响下一条消息，不写回设置 */
  forceTools?: boolean
  /** 本轮关闭模型思考：真时下发厂商禁用参数（阿里云 enable_thinking / 智谱·火山 thinking disabled）。
   *  缺省=false=不干预，保持模型自身默认。会话级开关，随消息透传 */
  disableThinking?: boolean
  /** 本轮强制调用的具体工具名（如 academic_search）。与 forceTools 同链透传，
   *  仅在 forceTools=true 时生效：第一轮 toolChoice 指定为该函数而非泛 required。 */
  forceToolName?: string
  /** 本轮强制调用的能力集合（'book'|'nmem'|'web'|'academic'，可多开）。
   *  多开时第一轮 toolChoice=required 且工具池收窄为被强制的工具 + 书内检索。 */
  forceToolNames?: string[]
  /** 全库会话（scope=global）本轮检索限定的书：主进程据此构造 bookFilter；缺省=全库 */
  bookIds?: string[]
}

export type AiQuestionCategory =
  | 'greeting'
  | 'selection'
  | 'current_sentence'
  | 'chapter'
  | 'book_wide'
  | 'general'

export interface AiSourceRef {
  index: number
  memoryId: string
  content: string
  source: string
  score: number
  bookId: string
  chapterIndex: number
  chapterTitle: string
}

/** 联网 / 外部信息源条目（挂在助手消息上，可点击展开） */
export interface AiWebSourceRef {
  index: number
  /** 回答里的引用符，如 W1 / A1 */
  citeKey?: string
  kind?: 'web' | 'academic'
  title: string
  url: string
  snippet: string
  /** tavily | firecrawl | doubao | ollama | ddg | custom */
  provider: string
  /** 权威新闻 / 学术数据库 / 网页 等 */
  sourceType: string
  fetchedAt: string
}

/** 本轮工具调用痕迹（内置 + MCP），给 UI 展示「到底调了什么」 */
export interface AiToolTrace {
  /** 稳定 id，running → done 用同一条 */
  id?: string
  /** 工具名，如 search_book / web_search / mcp_服务名_工具名 */
  name: string
  ok: boolean
  durationMs?: number
  /** 一行摘要，如「命中 3 条」「失败: 超时」 */
  summary?: string
  /** 调用参数（JSON 或原文） */
  arguments?: string
  /** 工具返回正文（已截断） */
  result?: string
  /** running = 调用中，未完成 */
  phase?: 'running' | 'done'
}

/** 助手消息里按发生顺序排列的一步：思考 / 工具 / 正文 */
export type AiTurnStep =
  | { id: string; type: 'reasoning'; text: string }
  | { id: string; type: 'tool'; trace: AiToolTrace }
  | { id: string; type: 'text'; text: string }

export type AiConvScope = 'chapter' | 'book' | 'global'

export interface AiConvScopeOptions {
  scope?: AiConvScope
  chapterKey?: string
}

export interface AiConvEnsureOptions extends AiConvScopeOptions {
  chapterTitle?: string
}

export interface AiConvSummary {
  id: string
  title: string
  createdAt: string
  messageCount: number
  scope?: AiConvScope
  chapterKey?: string
  /** 全库会话指定的书（与 AiConversation.focusedBookIds 同源） */
  focusedBookIds?: string[]
}

export interface AiTextPart {
  type: 'text'
  text: string
}

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  parts: AiTextPart[]
  createdAt: string
  status: 'complete' | 'streaming' | 'error'
  requestId?: string
  error?: string
  sources?: AiSourceRef[]
  webSources?: AiWebSourceRef[]
  webSearchUsed?: boolean
  /** 本轮工具调用痕迹（含 MCP） */
  toolTraces?: AiToolTrace[]
  /** 按时间排列的思考/工具/正文 */
  steps?: AiTurnStep[]
  /** 模型原生思考过程全文 */
  reasoning?: string
  thinkingMode?: boolean
  retrievalStatus?: 'searching' | 'done' | 'offline' | 'error' | 'skipped'
  retrievalError?: string
  /** AI 回复完成后动态生成的推荐跟进问题 */
  suggestions?: string[]
  /** 建议生成元信息（不落盘，仅当轮显示用） */
  suggestionsMeta?: { usedFallback?: boolean; engineName?: string; error?: string }
  /** 本轮注入的笔记（仅内存，不落盘；重载历史后 [M1] 退化为纯文本） */
  notes?: AiChatNoteRef[]
  /** 本轮提问带的口述/记忆范围（随消息落盘，[T]/[K] 回跳靠它） */
  askContext?: AiAskContextSummary
  /** 重新生成前的历史回答版本（旧→新；消息体始终保存最新版） */
  versions?: AiAnswerVersion[]
  /** 上次生成是否被用户停止（半截），归档版本时用来标记「未完成」 */
  cancelled?: boolean
}

export interface AiChatChunkEvent {
  requestId: string
  seq: number
  /** 回答正文增量 */
  text?: string
  /** 原生思考链增量 */
  reasoning?: string
}

export interface AiChatDoneEvent {
  requestId: string
  cancelled: boolean
}

export interface AiChatSuggestionsEvent {
  requestId: string
  suggestions: string[]
  /** 是否混入兜底问题（模型输出未解析出 3 条） */
  usedFallback?: boolean
  /** 生成建议所用的模型名（便于用户了解 token 归属） */
  engineName?: string
  /** 全部候选引擎都失败时的错误原因（UI 以小字提示，完整原因在 logs） */
  error?: string
}

export interface AiChatErrorEvent {
  requestId: string
  code: string
  message: string
}

export interface AiChatSourcesEvent {
  requestId: string
  status: 'searching' | 'done' | 'offline' | 'error' | 'skipped'
  sources: AiSourceRef[]
  /** 本轮联网结果（可与书内检索并行到达） */
  webSources?: AiWebSourceRef[]
  webSearchUsed?: boolean
  /** 本轮已执行的工具（逐步推送） */
  toolTraces?: AiToolTrace[]
  /** 当前完整时间线（含思考/工具/已出正文） */
  steps?: AiTurnStep[]
  error?: string
}

export interface AiNmemStatus {
  status: 'online' | 'offline'
  checkedAt: string
  error?: string
}

/** 本地账本同步状态（镜像 ingest-service.ts BookSyncState） */
export interface BookSyncState {
  sourceId: string
  contentHash: string
  status: 'submitting' | 'indexing' | 'searchable' | 'failed'
  error?: string
  updatedAt: string
  fingerprint?: string
  chapters?: Record<string, { sourceId: string; contentHash: string; status: string; error?: string; updatedAt: string }>
}

/** 知识库对账：向量库元信息 */
export interface KbVectorMeta {
  exists: boolean
  model?: string
  dimension?: number
  chunkCount?: number
  createdAt?: string
}

/** 知识库对账：每本书的行 */
export interface KbBookRow {
  bookId: string
  title: string
  remoteStatus: 'ready' | 'indexing' | 'failed' | 'missing' | 'unknown'
  remoteVersion?: number
  remoteError?: string
  duplicateCount: number
  local: BookSyncState | null
  contentChanged: boolean
  vector: KbVectorMeta
}

/** 知识库对账：孤儿源 */
export interface KbOrphanSource {
  id: string
  name: string
  status: 'pending' | 'processing' | 'ready' | 'failed'
  version?: number
  error?: string
}

/** 知识库对账结果 */
export interface KbReconcileResult {
  online: boolean
  checkedAt: string
  error?: string
  rows: KbBookRow[]
  orphans: KbOrphanSource[]
  /** 游离源：nmem 中未带 [bookId=] 标签的源（通常用户在 nmem web 手动添加）。听伴无法识别、不会代管；仅展示+提示。 */
  unrecognized: KbOrphanSource[]
}

/** 本地即时总览：每本书的行（无远程状态，remoteStatus 由后续 reconcile 补充） */
export interface KbOverviewRow {
  bookId: string
  title: string
  local: BookSyncState | null
  vector: KbVectorMeta
}

/** 本地即时总览结果（online 恒为 false，前端据此显示「远程检查中」） */
export interface KbOverviewResult {
  online: false
  checkedAt: string
  rows: KbOverviewRow[]
}

/** 单本书在知识库中的本地同步状态 */
export interface AiBookIngestStatus {
  status: 'none' | 'submitting' | 'indexing' | 'searchable' | 'failed' | 'unknown'
  sourceId?: string
  error?: string
  updatedAt?: string
}

export interface AiHistoryRepository {
  load: (bookId: string) => AiHistoryMessage[] | Promise<AiHistoryMessage[]>
  /** conversationId 指定写入会话；缺省写 active / 第一个会话 */
  save: (
    bookId: string,
    messages: AiHistoryMessage[],
    conversationId?: string
  ) => void | Promise<void>
  /** 读指定会话的消息（会话不存在返回空数组）——用于按 id 定点补写（如建议落盘） */
  loadConversation: (bookId: string, conversationId: string) => AiHistoryMessage[]
  clear: (bookId?: string) => void | Promise<void>
  listConversations: (bookId: string) => {
    activeId: string | null
    conversations: AiConvSummary[]
  }
  renameConversation: (bookId: string, conversationId: string, title: string) => boolean
}

export interface ImportResult {
  success: boolean
  book?: BookData
  error?: string
  /** 用户主动取消导入（非错误，渲染层据此走 info 提示而非 error toast） */
  cancelled?: boolean
  /** 非致命提示，如 PDF 仅文字层 */
  warning?: string
}

export interface TTSResult {
  success: boolean
  audioBytes?: Uint8Array // preferred byte IPC
  audio?: string // legacy base64-encoded MP3 or WAV
  audioFormat?: 'mp3' | 'wav' // v5: for correct MIME type selection
  error?: string
  fallback?: boolean // whether renderer should fall back to system TTS
}

export interface FloatingBallSettings {
  enabled: boolean
  alwaysOnTop: boolean
  opacity: number
  locked: boolean
  autoSnap: boolean
  showHoverCard: boolean
  hoverDelayMs: number
  hideWhenMainWindowOpen: boolean
  showWhenMainWindowMinimized: boolean
  position: {
    x: number | null
    y: number | null
    edge: 'left' | 'right'
  }
  mode: 'ball' | 'hover' | 'mini'
}

/**
 * 应用背景（三层：底层纯色 → 可选底图 → 组件半透明）。
 * 设置页只暴露精简项；下列带 ? 的旧字段读入时兼容，写入时可不带。
 */
export interface BackgroundSettings {
  /** 是否启用背景图（关则只显示底层纯色） */
  enabled: boolean
  /** 用内置预设还是用户上传 */
  source: 'preset' | 'custom'
  /** 预设 id；source=preset 时生效 */
  presetId: string | null
  /** 自定义图相对路径；source=custom 时生效 */
  customPath: string | null
  /** 背景图模糊 px，0–20 */
  blur: number
  /**
   * 底图压暗程度 0–1（遮罩不透明度）。
   * 遮罩色固定跟日夜：浅色白罩 / 深色黑罩。
   */
  overlayOpacity: number
  /**
   * 最底层纯色：auto=跟日夜；fromImage=从底图取样；或 #RRGGBB
   */
  baseColor?: 'auto' | 'fromImage' | string
  /** fromImage 取样缓存 */
  baseColorCached?: string | null
  /** 侧栏/工具条等组件不透明度 0.15–1，默认 0.72 */
  panelOpacity?: number
  /**
   * 阅读正文遮罩浓度 0.5–1，默认 0.9。
   * AI 阅读 + 听书共用 .reader-stage
   */
  contentOpacity?: number
  /**
   * 深色模式下的正文遮罩浓度 0.4–1，默认 0.65。
   * 独立于浅色浓度：dark 下过高会糊成黑底，默认偏透。
   */
  darkContentOpacity?: number
  /** 组件/正文毛玻璃（更强模糊） */
  glass?: boolean

  /** 兼容旧配置：frost 开关读入用（旧 settings.json 可能带 panelEffect=frost） */
  panelEffect?: string
}

export interface AppSettings {
  ttsEngine: string // 引擎ID，内置: edge/system，也支持自定义引擎ID（如迁移后的 qwen）
  voiceId: string
  defaultSpeed: number
  defaultVolume: number
  /** 主窗口是否置顶；默认 false，避免抢焦点 */
  windowAlwaysOnTop: boolean
  windowOpacity: number
  floatingBallEnabled: boolean
  floatingBall: FloatingBallSettings
  theme: 'light' | 'dark' | 'system'
  fontSize: {
    body: number
    title: number
  }
  /** 清洗格式正则规则（用户可在「设置 → 清洗」中编辑） */
  cleanRules?: CleanRule[]
  /** 全局快捷键映射（动作 -> Electron 加速器字符串；空串表示禁用该动作） */
  shortcuts?: ShortcutMap
  /** 自定义数据目录路径（空或不设则使用默认路径） */
  dataDir?: string
  /** 数据目录历史路径记录（用于回滚） */
  dataDirHistory?: string[]
  /** 启动时自动恢复上次阅读位置 */
  autoResume?: boolean
  /** AI 阅读助手配置 */
  ai?: AiSettings
  /** 应用背景图配置 */
  background?: BackgroundSettings
  /** 朗读伴读音频保留策略 */
  transcript?: {
    audioRetention: 'keep' | 'recent' | 'none'
    recentSessions: number
    /** 伴读记忆（后台整合）；默认关闭 */
    memoryEnabled?: boolean
    /** 触发一次后台整合所需的累计有效字数 */
    memoryMinChars?: number
    /** 单会话进入整合所需的最少评论/提问段数 */
    memoryMinSegments?: number
    /** 系统空闲多少分钟后允许补跑 */
    dreamIdleMinutes?: number
    /** 每日全库维护时间 HH:mm */
    dreamDailyAt?: string
    /** 启动后多少秒允许补跑 */
    dreamStartupDelaySec?: number
    /** 单次最多处理的会话数 */
    dreamMaxSessionsPerRun?: number
    /** 是否允许跨书整合（默认开启） */
    dreamCrossBookEnabled?: boolean
  }
  /** LLM Wiki 联动（默认关闭） */
  wiki?: WikiSettings
}

/** 全局快捷键动作 */
export type ShortcutAction =
  | 'toggle'
  | 'stop'
  | 'prevSentence'
  | 'nextSentence'
  | 'prevChapter'
  | 'nextChapter'
  | 'speedUp'
  | 'speedDown'
  | 'volumeUp'
  | 'volumeDown'
  | 'resetDefaults'
  | 'toggleRecording'

/** 快捷键映射：动作 -> 加速器字符串（可选，缺失时使用默认） */
export type ShortcutMap = Partial<Record<ShortcutAction, string>>

export type PlayState = 'idle' | 'playing' | 'paused' | 'stopped'

/** 播放器快照：主窗口→悬浮球的状态同步数据 */
export interface PlayerSnapshot {
  hasContent: boolean
  isPlaying: boolean
  isLoading: boolean
  error: string | null
  bookTitle: string
  chapterTitle: string
  currentSentenceText: string
  progressPercent: number
}

export interface ToastItem {
  id: string
  type: 'success' | 'error' | 'warning' | 'info'
  message: string
  duration?: number
  /** 可选动作按钮（如错误提示的「查看日志」）；点按后执行并关闭 toast */
  action?: { label: string; onClick: () => void }
}

/** 字幕样式配置 */
export interface SubtitleStyle {
  fontSize: number
  fontColor: string
  bgColor: string
  opacity: number
  maxWidth: number
}
