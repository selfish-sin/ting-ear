import { contextBridge, ipcRenderer } from 'electron'
import type { BookDeleteResult } from '../src/global'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  AiCoverImageSettings,
  AtlasProgress,
  PlayerSnapshot,
  SubtitleStyle
} from '../src/global'
import { MEMORY_DREAM_CHANNELS } from './services/ai/memory-dream-contract'

// Custom APIs for renderer
const api = {
  // === File operations ===
  selectFile: () => ipcRenderer.invoke('file:select'),
  importFile: (filePath: string) => ipcRenderer.invoke('file:import', filePath),
  importCancel: (filePath: string) => ipcRenderer.invoke('file:import-cancel', filePath),
  saveProgress: (data: unknown) => ipcRenderer.invoke('file:saveProgress', data),
  /** 仅写 progress.json（轻量字段），高频进度用此接口，避免整本过 IPC */
  saveProgressOnly: (data: unknown) => ipcRenderer.invoke('file:saveProgressOnly', data),
  loadShelf: () => ipcRenderer.invoke('file:loadShelf'),
  loadBookData: (bookId: string) => ipcRenderer.invoke('file:loadBookData', bookId),
  bookSave: (book: unknown) => ipcRenderer.invoke('book:save', book),
  bookPatch: (bookId: string, patch: unknown) => ipcRenderer.invoke('book:patch', bookId, patch),
  loadAlbums: () => ipcRenderer.invoke('album:load'),
  saveAlbums: (albums: unknown) => ipcRenderer.invoke('album:save', albums),
  saveSettings: (settings: unknown) => ipcRenderer.invoke('file:saveSettings', settings),
  loadSettings: () => ipcRenderer.invoke('file:loadSettings'),
  exportSettings: () => ipcRenderer.invoke('settings:export'),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  onImportProgress: (callback: (data: { filePath: string; phase: string; detail?: string; format?: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: { filePath: string; phase: string; detail?: string; format?: string }) =>
      callback(data)
    ipcRenderer.on('file:import-progress', handler)
    return () => ipcRenderer.removeListener('file:import-progress', handler)
  },
  deleteBook: (bookId: string): Promise<BookDeleteResult> => ipcRenderer.invoke('file:deleteBook', bookId),
  reprocessBook: (bookId: string) => ipcRenderer.invoke('book:reprocess', bookId),
  exportBookmarks: (bookId: string) => ipcRenderer.invoke('file:exportBookmarks', bookId),
  /** 导出整本书的当前正文：Markdown / TXT / 跟随原格式 */
  exportBook: (bookId: string, format?: unknown) => ipcRenderer.invoke('file:exportBook', bookId, format),
  /** 批量导出整本正文：选一次目录，逐本写文件 */
  exportBooks: (bookIds: string[], format?: unknown) => ipcRenderer.invoke('file:exportBooks', bookIds, format),
  /** 导出全部笔记与书签为一个 Markdown（按书分组，含原文片段与批注） */
  exportAllNotes: () => ipcRenderer.invoke('file:exportAllNotes'),

  // === 书籍索引（atlas）：实体/别名/章映射 ===
  atlasGet: (bookId: string) => ipcRenderer.invoke('atlas:get', { bookId }),
  atlasGenerate: (request: { bookId: string; chapterIndex: number; force?: boolean }) =>
    ipcRenderer.invoke('atlas:generate', request),
  atlasBrowse: (request: { bookId: string; force?: boolean }) =>
    ipcRenderer.invoke('atlas:browse', request),
  atlasCancel: () => ipcRenderer.invoke('atlas:cancel'),
  atlasDelete: (bookId: string) => ipcRenderer.invoke('atlas:delete', { bookId }),
  onAtlasProgress: (handler: (progress: AtlasProgress) => void) => {
    const listener = (_event: unknown, progress: AtlasProgress) => handler(progress)
    ipcRenderer.on('atlas:progress', listener)
    return () => ipcRenderer.removeListener('atlas:progress', listener)
  },
  /** 导出校对稿（当前文本 → TXT，每句一行） */
  exportProofread: (bookId: string) => ipcRenderer.invoke('file:exportProofread', bookId),
  /** 预览导出校对稿：当前正文句数/字符数/抽样（不落盘），供导出前确认页 */
  exportProofreadPreview: (bookId: string) => ipcRenderer.invoke('file:exportProofreadPreview', bookId),
  /** 预览校对稿：选文件 → 剥标记+分句 → 统计与抽样（不落盘） */
  proofreadPreview: (bookId: string) => ipcRenderer.invoke('file:proofreadPreview', bookId),
  /** 导入校对稿（TXT/MD → 剥标记+分句替换正文，导入前文本备份为版本；filePath 来自预览确认） */
  importProofread: (bookId: string, filePath?: string) =>
    ipcRenderer.invoke('file:importProofread', bookId, filePath),

  // === Cover operations ===
  saveCover: (bookId: string, dataUrl: string, source?: 'auto' | 'custom' | 'ai') =>
    ipcRenderer.invoke('cover:save', bookId, dataUrl, source),
  uploadCover: (bookId: string) => ipcRenderer.invoke('cover:upload', bookId),
  getCoverDataUrl: (bookId: string) => ipcRenderer.invoke('cover:getDataUrl', bookId),
  /** AI 生成封面**背景**（不含文字）；渲染层叠字后走 saveCover */
  generateAiCover: (bookId: string, input: { title: string; author?: string; ignoreCache?: boolean }) =>
    ipcRenderer.invoke('cover:aiGenerate', bookId, input),
  /** 用（可未保存的）草稿配置试生成示例图，供设置页预览 */
  testAiCover: (draft?: Partial<AiCoverImageSettings>) =>
    ipcRenderer.invoke('cover:aiTest', draft),

  // === TTS operations ===
  ttsSynthesize: (text: string, voice: string, speed: number, volume: number, engineId?: string) =>
    ipcRenderer.invoke('tts:synthesize', text, voice, speed, volume, engineId),
  ttsGetEngines: () => ipcRenderer.invoke('tts:getEngines'),
  ttsGetActiveEngine: () => ipcRenderer.invoke('tts:getActiveEngine'),
  ttsSetActiveEngine: (engineId: string) => ipcRenderer.invoke('tts:setActiveEngine', engineId),
  ttsTestEngine: (engineId: string) => ipcRenderer.invoke('tts:testEngine', engineId),
  ttsAddEngine: (config: unknown) => ipcRenderer.invoke('tts:addEngine', config),
  ttsUpdateEngine: (config: unknown) => ipcRenderer.invoke('tts:updateEngine', config),
  ttsDeleteEngine: (engineId: string) => ipcRenderer.invoke('tts:deleteEngine', engineId),
  /** 试听：用指定引擎+音色合成一句示例文本，返回字节音频（兼容 base64） */
  ttsPreviewVoice: (engineId: string, voiceId: string) =>
    ipcRenderer.invoke('tts:previewVoice', engineId, voiceId),
  /** 从未保存的引擎表单配置自动发现音色列表 */
  ttsDiscoverVoicesForConfig: (config: unknown) =>
    ipcRenderer.invoke('tts:discoverVoicesForConfig', config),
  /** 探测 API URL，返回建议名称和类型 */
  ttsProbeEngineUrl: (apiUrl: string, apiKey?: string) =>
    ipcRenderer.invoke('tts:probeEngineUrl', apiUrl, apiKey),
  /** 一键部署：从 JSON 字符串导入引擎 */
  ttsImportEngine: (jsonStr: string) => ipcRenderer.invoke('tts:importEngine', jsonStr),
  /** 导出引擎为可分享的部署 JSON */
  ttsExportEngine: (engineId: string) => ipcRenderer.invoke('tts:exportEngine', engineId),

  // === ASR operations ===
  asrGetEngines: () => ipcRenderer.invoke('asr:getEngines'),
  asrGetActiveEngine: () => ipcRenderer.invoke('asr:getActiveEngine'),
  asrSetActiveEngine: (engineId: string) => ipcRenderer.invoke('asr:setActiveEngine', engineId),
  asrTranscribe: (
    audio: ArrayBuffer,
    format: string,
    engineId?: string,
    meta?: { bookId?: string; sessionId?: string; segmentId?: string; attempt?: number }
  ) => ipcRenderer.invoke('asr:transcribe', audio, format, engineId, meta),
  asrTestEngine: (engineId?: string) => ipcRenderer.invoke('asr:testEngine', engineId),
  asrAddEngine: (config: unknown) => ipcRenderer.invoke('asr:addEngine', config),
  asrUpdateEngine: (config: unknown) => ipcRenderer.invoke('asr:updateEngine', config),
  asrDeleteEngine: (engineId: string) => ipcRenderer.invoke('asr:deleteEngine', engineId),
  asrUpdateSortOrder: (orderedIds: string[]) =>
    ipcRenderer.invoke('asr:updateSortOrder', orderedIds),
  asrProbeEngineUrl: (apiUrl: string) => ipcRenderer.invoke('asr:probeEngineUrl', apiUrl),
  asrImportEngine: (jsonStr: string) => ipcRenderer.invoke('asr:importEngine', jsonStr),
  asrExportEngine: (engineId: string) => ipcRenderer.invoke('asr:exportEngine', engineId),

  // === Transcript operations ===
  transcriptCreateSession: (
    bookId: string,
    startChapterKey: string,
    engineId: string,
    meta?: unknown
  ) => ipcRenderer.invoke('transcript:createSession', bookId, startChapterKey, engineId, meta),
  transcriptGetSession: (bookId: string, sessionId: string) =>
    ipcRenderer.invoke('transcript:getSession', bookId, sessionId),
  transcriptListSessions: (bookId: string) =>
    ipcRenderer.invoke('transcript:listSessions', bookId),
  transcriptDeleteSession: (bookId: string, sessionId: string) =>
    ipcRenderer.invoke('transcript:deleteSession', bookId, sessionId),
  transcriptUpdateSession: (bookId: string, sessionId: string, patch: unknown) =>
    ipcRenderer.invoke('transcript:updateSession', bookId, sessionId, patch),
  transcriptAppendSegment: (bookId: string, sessionId: string, segment: unknown) =>
    ipcRenderer.invoke('transcript:appendSegment', bookId, sessionId, segment),
  transcriptUpdateSegment: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    patch: unknown
  ) => ipcRenderer.invoke('transcript:updateSegment', bookId, sessionId, segmentId, patch),
  transcriptUpdateSegmentText: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    text: string | null
  ) => ipcRenderer.invoke('transcript:updateSegmentText', bookId, sessionId, segmentId, text),
  transcriptSaveAudio: (
    bookId: string,
    sessionId: string,
    segmentId: string,
    audio: ArrayBuffer,
    format: string
  ) => ipcRenderer.invoke('transcript:saveAudio', bookId, sessionId, segmentId, audio, format),
  transcriptGetAudio: async (bookId: string, sessionId: string, segmentId: string) => {
    const data = await ipcRenderer.invoke('transcript:getAudio', bookId, sessionId, segmentId)
    if (!data) return null
    if (data instanceof ArrayBuffer) return data
    if (ArrayBuffer.isView(data)) {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    }
    return null
  },
  transcriptRunAnalysis: (
    bookId: string,
    sessionId: string,
    options?: {
      memoryConsolidation?: 'auto' | 'skip' | 'force' | 'retry'
      expectedMemoryInputFingerprint?: string
    }
  ) => ipcRenderer.invoke('transcript:runAnalysis', bookId, sessionId, options),
  transcriptCancelAnalysis: (bookId: string, sessionId: string) =>
    ipcRenderer.invoke('transcript:cancelAnalysis', bookId, sessionId),
  transcriptBuildFindingBookmark: (bookId: string, sessionId: string, findingId: string) =>
    ipcRenderer.invoke('transcript:buildFindingBookmark', bookId, sessionId, findingId),
  transcriptDiagnosticsUpdate: (bookId: string, sessionId: string, delta: unknown) =>
    ipcRenderer.invoke('transcript:diagnostics:update', bookId, sessionId, delta),
  transcriptAnalysisDismiss: (bookId: string, sessionId: string, dismissed: boolean) =>
    ipcRenderer.invoke('transcript:analysis:dismiss', bookId, sessionId, dismissed),
  transcriptFindingDelete: (bookId: string, sessionId: string, findingId: string) =>
    ipcRenderer.invoke('transcript:finding:delete', bookId, sessionId, findingId),
  transcriptFindingPushed: (
    bookId: string,
    sessionId: string,
    findingId: string,
    bookmarkId: string
  ) => ipcRenderer.invoke('transcript:finding:pushed', bookId, sessionId, findingId, bookmarkId),
  transcriptAnalysisClear: (bookId: string, sessionId: string) =>
    ipcRenderer.invoke('transcript:analysis:clear', bookId, sessionId),
  transcriptAnalysisRestoreFindings: (bookId: string, sessionId: string) =>
    ipcRenderer.invoke('transcript:analysis:restoreFindings', bookId, sessionId),
  transcriptExportMarkdown: (bookId: string, sessionId: string, bookTitle?: string) =>
    ipcRenderer.invoke('transcript:exportMarkdown', bookId, sessionId, bookTitle),
  onTranscriptAnalysisProgress: (
    callback: (progress: unknown) => void
  ) => {
    const handler = (_event: unknown, progress: unknown): void => callback(progress)
    ipcRenderer.on('transcript:analysisProgress', handler)
    return () => ipcRenderer.removeListener('transcript:analysisProgress', handler)
  },
  transcriptMemoryGet: (bookId: string | null) =>
    ipcRenderer.invoke('transcript:memory:get', bookId),
  transcriptMemoryUpdate: (bookId: string | null, claimId: string, text: string) =>
    ipcRenderer.invoke('transcript:memory:update', bookId, claimId, text),
  transcriptMemoryDelete: (bookId: string | null, claimId: string) =>
    ipcRenderer.invoke('transcript:memory:delete', bookId, claimId),
  transcriptMemoryChangeStatus: (
    bookId: string | null,
    claimId: string,
    status: string
  ) => ipcRenderer.invoke('transcript:memory:changeStatus', bookId, claimId, status),
  transcriptMemoryMerge: (bookId: string | null, keepId: string, removeId: string) =>
    ipcRenderer.invoke('transcript:memory:merge', bookId, keepId, removeId),
  transcriptMemoryClearBook: (bookId: string, keepUserEdited: boolean) =>
    ipcRenderer.invoke('transcript:memory:clearBook', bookId, keepUserEdited),
  transcriptMemoryClearGlobal: (keepUserEdited: boolean) =>
    ipcRenderer.invoke('transcript:memory:clearGlobal', keepUserEdited),
  onTranscriptMemoryResult: (callback: (result: unknown) => void) => {
    const handler = (_event: unknown, result: unknown): void => callback(result)
    ipcRenderer.on('transcript:memoryResult', handler)
    return () => ipcRenderer.removeListener('transcript:memoryResult', handler)
  },
  memoryDreamStatus: () => ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.status),
  memoryDreamRun: () => ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.run),
  memoryDreamCancel: () => ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.cancel),
  memoryDreamQueueRemove: (bookId: string, sessionId: string, inputFingerprint: string) =>
    ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.queueRemove, bookId, sessionId, inputFingerprint),
  memoryDreamQueueClear: () => ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.queueClear),
  memoryDreamRetryFailed: () => ipcRenderer.invoke(MEMORY_DREAM_CHANNELS.retryFailed),
  memoryDreamSetBusy: (busy: boolean) => {
    ipcRenderer.send(MEMORY_DREAM_CHANNELS.activity, busy === true)
  },
  onMemoryDreamChanged: (callback: (status: unknown) => void) => {
    const handler = (_event: unknown, status: unknown): void => callback(status)
    ipcRenderer.on(MEMORY_DREAM_CHANNELS.changed, handler)
    return () => ipcRenderer.removeListener(MEMORY_DREAM_CHANNELS.changed, handler)
  },
  onWindowWillHide: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on('window:will-hide', handler)
    return () => ipcRenderer.removeListener('window:will-hide', handler)
  },

  // === Bookmark operations ===
  saveBookmarks: (bookmarks: unknown) => ipcRenderer.invoke('bookmark:save', bookmarks),
  loadBookmarks: () => ipcRenderer.invoke('bookmark:load'),

  // === Log operations ===
  loadLogs: () => ipcRenderer.invoke('log:load'),
  clearLogs: () => ipcRenderer.invoke('log:clear'),

  // === History operations ===
  loadHistory: () => ipcRenderer.invoke('history:load'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  saveHistory: (entry: unknown) => ipcRenderer.invoke('history:save', entry),
  deleteHistory: (id: string) => ipcRenderer.invoke('history:delete', id),

  // === AI chat operations ===
  aiChat: (requestId: string, payload: unknown) => ipcRenderer.invoke('ai:chat', requestId, payload),
  aiCancel: (requestId: string) => ipcRenderer.invoke('ai:cancel', requestId),
  aiHistoryClear: (bookId?: string) => ipcRenderer.invoke('ai:history:clear', bookId),
  aiConvList: (bookId: string) => ipcRenderer.invoke('ai:conv:list', bookId),
  aiChatSuggestionsRegenerate: (
    requestId: string,
    bookId: string,
    bookTitle: string,
    conversationId: string,
    messages: unknown[]
  ) => ipcRenderer.invoke(
    'ai:chat:suggestions:regenerate',
    requestId,
    bookId,
    bookTitle,
    conversationId,
    messages
  ),
  aiConvLoad: (bookId: string, convId: string) => ipcRenderer.invoke('ai:conv:load', bookId, convId),
  aiConvCreate: (bookId: string, title?: string, options?: unknown) =>
    ipcRenderer.invoke('ai:conv:create', bookId, title, options),
  aiConvEnsure: (bookId: string, options?: unknown) =>
    ipcRenderer.invoke('ai:conv:ensure', bookId, options),
  aiConvSave: (bookId: string, convId: string, messages: unknown[]) => ipcRenderer.invoke('ai:conv:save', bookId, convId, messages),
  aiMcpListTools: () => ipcRenderer.invoke('ai:mcp:list-tools'),
  aiMcpProbe: (server: unknown) => ipcRenderer.invoke('ai:mcp:probe', server),
  aiConvDelete: (bookId: string, convId: string) => ipcRenderer.invoke('ai:conv:delete', bookId, convId),
  aiConvRename: (bookId: string, convId: string, title: string) =>
    ipcRenderer.invoke('ai:conv:rename', bookId, convId, title),
  aiConvSetActive: (bookId: string, convId: string) =>
    ipcRenderer.invoke('ai:conv:set-active', bookId, convId),
  aiConvFocusBooks: (bookId: string, convId: string, bookIds: string[] | null) =>
    ipcRenderer.invoke('ai:conv:focus-books', bookId, convId, bookIds),
  aiNmemStatus: (force = false) => ipcRenderer.invoke('ai:nmem:status', force),
  aiNmemBookStatus: (bookId: string) => ipcRenderer.invoke('ai:nmem:book-status', bookId),
  aiNmemIngest: (book: unknown, options?: { force?: boolean }) =>
    ipcRenderer.invoke('ai:nmem:ingest', book, options),
  aiNmemDedupe: () => ipcRenderer.invoke('ai:nmem:dedupe'),
  kbReconcile: () => ipcRenderer.invoke('kb:reconcile'),
  kbOverview: () => ipcRenderer.invoke('kb:overview'),
  kbReconcileCached: () => ipcRenderer.invoke('kb:reconcile-cached'),
  kbSyncBooks: (payload: { bookIds: string[]; force?: boolean }) => ipcRenderer.invoke('kb:sync-books', payload),
  kbRemoveBook: (bookId: string) => ipcRenderer.invoke('kb:remove-book', bookId),
  kbDeleteSources: (sourceIds: string[]) => ipcRenderer.invoke('kb:delete-sources', sourceIds),
  kbVecIngest: (payload: { bookIds: string[] }) => ipcRenderer.invoke('kb:vec-ingest', payload),
  onKbSyncProgress: (callback: (progress: { done: number; total: number; bookId: string; title: string; ok: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload as { done: number; total: number; bookId: string; title: string; ok: boolean })
    ipcRenderer.on('kb:sync-progress', handler)
    return () => ipcRenderer.removeListener('kb:sync-progress', handler)
  },
  // === LLM Wiki 联动 ===
  wikiTest: (override?: unknown) => ipcRenderer.invoke('wiki:test', override),
  wikiSelectProjectRoot: (defaultPath?: string) => ipcRenderer.invoke('wiki:selectProjectRoot', defaultPath),
  wikiListProjects: (override?: unknown) => ipcRenderer.invoke('wiki:listProjects', override),
  wikiPreviewExport: (bookId: string) => ipcRenderer.invoke('wiki:previewExport', bookId),
  wikiExportBook: (request: unknown) => ipcRenderer.invoke('wiki:exportBook', request),
  wikiCancelExport: (bookId: string) => ipcRenderer.invoke('wiki:cancelExport', bookId),
  wikiGetSync: (bookId?: string) => ipcRenderer.invoke('wiki:getSync', bookId),
  onWikiExportProgress: (callback: (progress: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('wiki:export-progress', handler)
    return () => ipcRenderer.removeListener('wiki:export-progress', handler)
  },
  aiVecStatus: (bookId: string) => ipcRenderer.invoke('ai:vec:status', bookId),
  aiVecIngest: (book: unknown) => ipcRenderer.invoke('ai:vec:ingest', book),
  aiVecDelete: (bookId: string) => ipcRenderer.invoke('ai:vec:delete', bookId),
  aiVecCancel: (bookId: string) => ipcRenderer.invoke('ai:vec:cancel', bookId),
  aiEmbedTest: (settings: unknown) => ipcRenderer.invoke('ai:embed:test', settings),
  aiWebSearchTest: (payload: unknown) => ipcRenderer.invoke('ai:websearch:test', payload),
  /** 渠道健康看板快照（不打网络） */
  aiSearchHealth: () => ipcRenderer.invoke('ai:search:health'),
  /** 清除熔断；省略 id = 全部清除（免重启恢复） */
  aiSearchHealthReset: (id?: string) => ipcRenderer.invoke('ai:search:health:reset', id),
  /** 导出联网搜索渠道配置（含明文 Key）→ 弹保存框写文件 */
  exportWebSearchChannels: () => ipcRenderer.invoke('settings:export-web-search'),
  /** 导入渠道配置：只读文件并校验，返回 channels 由渲染层合并，不直接落盘 */
  importWebSearchChannels: () => ipcRenderer.invoke('settings:import-web-search'),
  onVecProgress: (callback: (progress: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:vec:progress', handler)
    return () => ipcRenderer.removeListener('ai:vec:progress', handler)
  },
  aiListModels: (config: unknown) => ipcRenderer.invoke('ai:models:list', config),
  aiTestModel: (config: unknown) => ipcRenderer.invoke('ai:model:test', config),
  /** 检测思考模式（是思考型？禁用参数生效/被忽略/被拒）——真实小请求 */
  aiThinkingProbe: (config: unknown) => ipcRenderer.invoke('ai:thinking:probe', config),
  aiOutlineGenerate: (request: unknown) => ipcRenderer.invoke('ai:outline:generate', request),
  aiChapterTitleGenerate: (request: unknown) => ipcRenderer.invoke('ai:chapter-title:generate', request),
  aiOutlineGet: (request: unknown) => ipcRenderer.invoke('ai:outline:get', request),
  aiOutlineRegenerateAll: (payload?: { force?: boolean }) => ipcRenderer.invoke('ai:outline:regenerate-all', payload),
  aiOutlineCancelBatch: () => ipcRenderer.invoke('ai:outline:cancel-batch'),
  onOutlineBatchProgress: (callback: (progress: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: unknown) => callback(progress)
    ipcRenderer.on('ai:outline:batch-progress', handler)
    return () => { ipcRenderer.removeListener('ai:outline:batch-progress', handler) }
  },
  onAiChatChunk: (callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:chat:chunk', handler)
    return () => ipcRenderer.removeListener('ai:chat:chunk', handler)
  },
  onAiChatSources: (callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:chat:sources', handler)
    return () => ipcRenderer.removeListener('ai:chat:sources', handler)
  },
  onAiChatDone: (callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:chat:done', handler)
    return () => ipcRenderer.removeListener('ai:chat:done', handler)
  },
  onAiChatError: (callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:chat:error', handler)
    return () => ipcRenderer.removeListener('ai:chat:error', handler)
  },
  onAiChatSuggestions: (callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('ai:chat:suggestions', handler)
    return () => ipcRenderer.removeListener('ai:chat:suggestions', handler)
  },
  onAiIngestError: (callback: (message: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => callback(message)
    ipcRenderer.on('ai:ingest:error', handler)
    return () => ipcRenderer.removeListener('ai:ingest:error', handler)
  },

  // === Window operations ===
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  windowSetOpacity: (opacity: number) => ipcRenderer.invoke('window:setOpacity', opacity),
  windowSetAlwaysOnTop: (flag: boolean) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),

  // === Floating ball ===
  showFloatingBall: () => ipcRenderer.invoke('floatingball:show'),
  hideFloatingBall: () => ipcRenderer.invoke('floatingball:hide'),
  floatingBallSetMode: (mode: string) => ipcRenderer.invoke('floatingball:setMode', mode),

  // 悬浮球窗口自身 → 主进程（控制/尺寸/菜单）
  floatingBallResize: (mode: string) => ipcRenderer.invoke('floatingball:resize', mode),
  floatingBallPlay: () => ipcRenderer.invoke('floatingball:play'),
  floatingBallPause: () => ipcRenderer.invoke('floatingball:pause'),
  floatingBallPrev: () => ipcRenderer.invoke('floatingball:prev'),
  floatingBallNext: () => ipcRenderer.invoke('floatingball:next'),
  floatingBallSeekTo: (index: number) => ipcRenderer.invoke('floatingball:seekTo', index),
  floatingBallExpand: () => ipcRenderer.invoke('floatingball:expand'),
  floatingBallShowContextMenu: (state: unknown) =>
    ipcRenderer.invoke('floatingball:showContextMenu', state),

  // === Floating ball state push (renderer → main → floating ball) ===
  updateFloatingBallState: (state: unknown) => ipcRenderer.send('floatingball:updateState', state),

  // === Log stream listener ===
  onLogEntry: (callback: (entry: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, entry: unknown) => callback(entry)
    ipcRenderer.on('log:new-entry', handler)
    return () => {
      ipcRenderer.removeListener('log:new-entry', handler)
    }
  },

  // === Screenshot OCR ===
  startScreenshotOcr: () => ipcRenderer.invoke('ocr:startScreenshot'),

  // === Screenshot selection window helpers ===
  getScreenshotDataUrl: () => ipcRenderer.invoke('ocr:getScreenshotDataUrl'),
  submitOcrSelection: (data: { dataUrl: string; x: number; y: number; w: number; h: number }) =>
    ipcRenderer.invoke('ocr:selectionComplete', data),
  cancelOcrSelection: () => ipcRenderer.invoke('ocr:cancel'),

  // === Playback state (renderer → main, keep-awake) ===
  setPlaybackActive: (active: boolean) => ipcRenderer.send('playback:active', active),

  // === Tray events ===
  onTrayTogglePlay: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('tray:toggle-play', handler)
    return () => {
      ipcRenderer.removeListener('tray:toggle-play', handler)
    }
  },
  onTrayPrevSentence: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('tray:prev-sentence', handler)
    return () => {
      ipcRenderer.removeListener('tray:prev-sentence', handler)
    }
  },
  onTrayNextSentence: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('tray:next-sentence', handler)
    return () => {
      ipcRenderer.removeListener('tray:next-sentence', handler)
    }
  },

  // === Floating ball events (from main process) ===
  onFloatingBallPlay: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:play', handler)
    return () => {
      ipcRenderer.removeListener('fb:play', handler)
    }
  },
  onFloatingBallPause: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:pause', handler)
    return () => {
      ipcRenderer.removeListener('fb:pause', handler)
    }
  },
  onFloatingBallPrev: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:prev', handler)
    return () => {
      ipcRenderer.removeListener('fb:prev', handler)
    }
  },
  onFloatingBallNext: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:next', handler)
    return () => {
      ipcRenderer.removeListener('fb:next', handler)
    }
  },
  onFloatingBallExpand: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:expand', handler)
    return () => {
      ipcRenderer.removeListener('fb:expand', handler)
    }
  },
  onFloatingBallRequestOcr: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:request-ocr', handler)
    return () => {
      ipcRenderer.removeListener('fb:request-ocr', handler)
    }
  },
  onFloatingBallReadClipboard: (callback: (text: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, text: string) => callback(text)
    ipcRenderer.on('fb:read-clipboard', handler)
    return () => {
      ipcRenderer.removeListener('fb:read-clipboard', handler)
    }
  },
  onFloatingBallPrevChapter: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:prevChapter', handler)
    return () => {
      ipcRenderer.removeListener('fb:prevChapter', handler)
    }
  },
  onFloatingBallNextChapter: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('fb:nextChapter', handler)
    return () => {
      ipcRenderer.removeListener('fb:nextChapter', handler)
    }
  },
  onFloatingBallSeekTo: (callback: (index: number) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, index: number) => callback(index)
    ipcRenderer.on('fb:seekTo', handler)
    return () => {
      ipcRenderer.removeListener('fb:seekTo', handler)
    }
  },
  // 主进程 → 悬浮球窗口：播放状态推送 + 右键菜单命令
  onFloatingBallUpdateState: (callback: (state: Partial<PlayerSnapshot>) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: Partial<PlayerSnapshot>) =>
      callback(state)
    ipcRenderer.on('fb:update-state', handler)
    return () => {
      ipcRenderer.removeListener('fb:update-state', handler)
    }
  },
  onFloatingBallCommand: (callback: (cmd: string, payload?: number) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, cmd: string, payload?: number) =>
      callback(cmd, payload)
    ipcRenderer.on('fb:command', handler)
    return () => {
      ipcRenderer.removeListener('fb:command', handler)
    }
  },
  onOcrResult: (callback: (text: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, text: string) => callback(text)
    ipcRenderer.on('ocr:result', handler)
    return () => {
      ipcRenderer.removeListener('ocr:result', handler)
    }
  },
  onOcrError: (callback: (msg: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, msg: string) => callback(msg)
    ipcRenderer.on('ocr:error', handler)
    return () => {
      ipcRenderer.removeListener('ocr:error', handler)
    }
  },

  // === Custom global shortcuts (player) ===
  applyShortcuts: (shortcuts: Record<string, string>) => {
    ipcRenderer.send('shortcuts:update', shortcuts)
  },
  onShortcut: (callback: (action: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, action: string) => callback(action)
    ipcRenderer.on('shortcut:action', handler)
    return () => {
      ipcRenderer.removeListener('shortcut:action', handler)
    }
  },

  // === Audio export ===
  exportAudio: (params: {
    sentences: string[]
    voiceId: string
    speed: number
    startIndex: number
    endIndex: number
    defaultName: string
    engineId?: string
  }) => ipcRenderer.invoke('export:audio', params),

  // === Export events ===
  onExportProgress: (callback: (data: { current: number; total: number }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { current: number; total: number }) =>
      callback(data)
    ipcRenderer.on('export:progress', handler)
    return () => {
      ipcRenderer.removeListener('export:progress', handler)
    }
  },
  onExportComplete: (callback: (data: { filePath: string; size: number }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { filePath: string; size: number }) =>
      callback(data)
    ipcRenderer.on('export:complete', handler)
    return () => {
      ipcRenderer.removeListener('export:complete', handler)
    }
  },
  onExportError: (callback: (data: { message: string }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { message: string }) => callback(data)
    ipcRenderer.on('export:error', handler)
    return () => {
      ipcRenderer.removeListener('export:error', handler)
    }
  },

  // === 桌面字幕 ===
  subtitleShow: () => ipcRenderer.invoke('subtitle:show'),
  subtitleHide: () => ipcRenderer.invoke('subtitle:hide'),
  subtitleGetStyle: () => ipcRenderer.invoke('subtitle:getStyle'),
  subtitleSetStyle: (style: unknown) => ipcRenderer.invoke('subtitle:setStyle', style),
  subtitleSendUpdate: (data: {
    text: string
    bookTitle?: string
    chapterTitle?: string
    isPlaying?: boolean
    hasContent?: boolean
    progressPercent?: number
  }) => ipcRenderer.send('subtitle:sendUpdate', data),
  onSubtitleHidden: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('subtitle:hidden', handler)
    return () => {
      ipcRenderer.removeListener('subtitle:hidden', handler)
    }
  },
  // 字幕窗口播放控制 → 主窗口
  onSubtitlePlay: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('subtitle:play', handler)
    return () => { ipcRenderer.removeListener('subtitle:play', handler) }
  },
  onSubtitlePause: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('subtitle:pause', handler)
    return () => { ipcRenderer.removeListener('subtitle:pause', handler) }
  },
  onSubtitlePrev: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('subtitle:prev', handler)
    return () => { ipcRenderer.removeListener('subtitle:prev', handler) }
  },
  onSubtitleNext: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on('subtitle:next', handler)
    return () => { ipcRenderer.removeListener('subtitle:next', handler) }
  },
  // 字幕窗口自身 → 主进程（控制/打开主窗/菜单）
  subtitlePlay: () => ipcRenderer.invoke('subtitle:play'),
  subtitlePause: () => ipcRenderer.invoke('subtitle:pause'),
  subtitlePrev: () => ipcRenderer.invoke('subtitle:prev'),
  subtitleNext: () => ipcRenderer.invoke('subtitle:next'),
  subtitleOpenMain: () => ipcRenderer.invoke('subtitle:openMain'),
  subtitleShowContextMenu: () => ipcRenderer.invoke('subtitle:showContextMenu'),
  // 主进程 → 字幕窗口：文本/样式推送 + 播放状态推送
  onSubtitleUpdate: (
    callback: (data: {
      text?: string
      bookTitle?: string
      chapterTitle?: string
      style?: SubtitleStyle
    }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      data: { text?: string; bookTitle?: string; chapterTitle?: string; style?: SubtitleStyle }
    ) => callback(data)
    ipcRenderer.on('subtitle:update', handler)
    return () => {
      ipcRenderer.removeListener('subtitle:update', handler)
    }
  },
  onSubtitleState: (
    callback: (data: { isPlaying?: boolean; hasContent?: boolean; progressPercent?: number }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      data: { isPlaying?: boolean; hasContent?: boolean; progressPercent?: number }
    ) => callback(data)
    ipcRenderer.on('subtitle:state', handler)
    return () => {
      ipcRenderer.removeListener('subtitle:state', handler)
    }
  },

  // === 文本清洗（纯规则） ===
  enhancedClean: (text: string) =>
    ipcRenderer.invoke('text:enhancedClean', { text }) as Promise<{
      success: boolean
      text: string
      originalLength: number
      cleanedLength: number
      error?: string
    }>,
  clearCache: (type: string) => ipcRenderer.invoke('data:clearCache', type),

  // === 数据目录管理 ===
  /** 获取当前数据目录路径 */
  dataDirGet: () => ipcRenderer.invoke('dataDir:get'),
  /** 获取默认数据目录路径 */
  dataDirGetDefault: () => ipcRenderer.invoke('dataDir:getDefault'),
  /** 在系统文件管理器中打开文件夹 */
  dataDirOpen: (dirPath?: string) => ipcRenderer.invoke('dataDir:open', dirPath),
  /** 在系统文件管理器中定位文件（文件缺失时回退打开所在文件夹） */
  showItemInFolder: (filePath: string) => ipcRenderer.invoke('file:show-in-folder', filePath),
  /** 选择文件夹对话框 */
  dataDirSelect: () => ipcRenderer.invoke('dataDir:select'),
  /** 验证路径有效性 */
  dataDirValidate: (dirPath: string) =>
    ipcRenderer.invoke('dataDir:validate', dirPath) as Promise<{ valid: boolean; error?: string; path: string }>,
  /** 迁移数据到新目录 */
  dataDirMigrate: (newDir: string) =>
    ipcRenderer.invoke('dataDir:migrate', newDir) as Promise<{ success: boolean; migrated?: boolean; oldPath?: string; newPath?: string; error?: string; message?: string }>,

  // === 背景图 ===
  /** 上传自定义背景图：弹文件选择框，复制到数据目录，返回相对路径 */
  backgroundAdd: () => ipcRenderer.invoke('background:add'),
  /** 解析图源为 data URL；文件缺失返回 null */
  backgroundResolve: (source: 'preset' | 'custom', key: string | null) =>
    ipcRenderer.invoke('background:resolve', source, key),
  /** 删除自定义背景图文件 */
  backgroundRemove: (customPath: string) => ipcRenderer.invoke('background:remove', customPath)
}

// Use `contextBridge` APIs to expose Electron APIs to renderer
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-expect-error non-context-isolated fallback
  window.electron = electronAPI
  // @ts-expect-error non-context-isolated fallback
  window.api = api
}
