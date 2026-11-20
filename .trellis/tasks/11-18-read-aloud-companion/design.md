# 朗读伴读・转写台 — 技术设计（M2）

> 需求真理源 `prd.md`；决策真理源 `docs/read-aloud-companion-baseline-2026-11-18.md` §9。
> 本设计 = M2 架构 / IPC 契约 / 数据模型 / 回滚 / 切片清单（= commit 切分）。**用户确认后才进 Build。**

## 0. 设计原则

- **镜像现有范式，不另造**：ASR 引擎镜像 TTS `EngineManager`；会话/段存储镜像 `outlines/`·`atlas/` 按书 json；发现锚定/导出镜像 `bookmarks`·`notesMarkdown`；深挖镜像现有 agent；分析镜像 aux 大纲生成。
- **留足后门**（基线 §9.15）：capabilities 驱动适配器、段存储呈现解耦、校对策略 pluggable、batch/streaming/local 配置。
- **增量第三形态**：听书与现有阅读核心路径不动；关闭转写台入口即回退。
- **单点定义**：ASR 配置 `asr-engines.json` 独立于 `engines.json`（TTS）；语义色 token；原子写 + `.bak`；错误可见禁静默吞错。

## 0.1 技术定稿（2026-11-18，用户授权「技术选型按最好」）

> 以下为 Build 前最终选型，覆盖本文旧描述；与旧文冲突以本节为准。

1. **音频捕获（不引入 ffmpeg / 编码依赖）**：`getUserMedia` 单路流同时喂 `AudioContext AnalyserNode`（能量 VAD）和 `MediaRecorder`；**每个 VAD 段启停一次 MediaRecorder**，得到独立完整 webm/opus 段（避免 timeslice chunk 缺容器头）。静音阈值 **1000ms**（可配）、最短语音 **800ms**、最长段 **30s**；段首校准 500ms 噪声底，避免 AGC/风扇误触发。
2. **ASR 格式兜底**：默认直接上传 webm/opus；若引擎返回格式类错误，渲染层用 `AudioContext.decodeAudioData(webm) → PCM → 16k 单声道 WAV` 重试一次（纯浏览器 API，无新依赖）。重试用尽仍失败 → 段 `status='failed'`，音频保留可手动重试。
3. **音频先行**：段结束立即 `transcript:saveAudio` 落盘，再异步转写；转写失败不丢音频。
4. **右栏 tab**：不新造宿主。`AiChatPanel` 的 `aside` 壳新增可选 tab（「转写台 | 对话」），复用其宽度/收起/拖拽/懒挂载；`TranscriptPanel` 作为该壳内的替代内容。**`useRecorder`/会话状态挂在 `AiReaderView` 层**（不是面板内），收起/切 tab/沉浸都不停录。
5. **单写者**：transcript 会话由主进程单写者落盘（渲染层只发意图），`revision` 单调递增；分析完成事件带**完整 session 快照**，渲染层按 revision 整体替换。分析中用户手改走 `updateSegment`，主进程按字段合并，不整段覆盖。
6. **笔记单写者**：`transcript:pushFindingToNote` 只返回 `Bookmark` DTO，由渲染层 `bookmarkStore.addNote` 落盘；主进程绝不直接写 `bookmarks.json`。
7. **段状态**：`recorded | transcribing | transcribed | failed | corrected | final`；`rawText` 只在转写成功后写入，失败保留空串 + `error`。
8. **锚定漂移**：会话存 `bookContentHash` + 段 `chapterIndex` + 章标题快照；`chapterKey` 仅作辅助。加载时 contentHash 不一致 → 标记「原文已变更」，分析前提示重锚定，不静默错位。
9. **跨章段**：导航事件发生时若当前段已有语音，立即切段；切段后新段归属新章。段携带 `chapterIndex/chapterKey`（由 navLog 时间窗派生），跨章不拆句。
10. **快捷键**：应用内快捷键（窗口聚焦），扩展 `ShortcutAction` + 设置页 + 帮助面板 + 主进程 `applyShortcuts`；不做系统级 globalShortcut。
11. **ASR 自定义引擎**：`siliconflow` 与 `openai` 共用 OpenAI-compatible multipart adapter（`file` + `model`）；`http` 类型必须声明 `fileField`、`extraFormFields`、`responseTextField`。`local` 类型首版可见但**禁止激活/转写**并提示未实现。
12. **连接测试**：派生 `/v1/models` 做鉴权探测；网络/鉴权失败返回原因，不吞错。星辰无音频样例依赖。
13. **路径安全**：`bookId/sessionId/segmentId` 落盘前白名单清洗；`deleteSession` 递归删除会话音频目录。
14. **崩溃恢复**：加载时 `analysis.status==='running'` → 置 `pending` 并记 `error='上次分析中断'`；ASR 中断段置 `failed`。
15. **S0 spike 合并进 S3**：实现后真机手动验证 webm 上传 / VAD 切段 / 麦克风权限；若 webm 被星辰拒绝，WAV 兜底路径即启用（不阻塞后续切片）。

## 1. 架构总览（分层）

```
渲染层
  useRecorder hook ── MediaRecorder(opus) + AudioContext 能量 VAD ──→ 段音频 Blob + 时间戳
  chapterNavLog ──── 监听 activeChapter 变化 ──→ {chapterKey,startIndex,ts}
  transcriptStore(Zustand) ── segments[] + session 状态
  TranscriptPanel(右栏 tab 转写台|对话) ── 录音控件 / 段列表 / 分析视图
  AsrSettingsPanel(模型页, 与 TtsSettingsPanel 并列)
        │ IPC: asr:* (引擎)  transcript:* (会话/段/分析/音频/发现)
主进程
  asr-engines/ ── IASRAdapter · AsrEngineManager · SiliconFlowAdapter · HttpAdapter · asr-engines.json
  transcript-service ── 会话 CRUD / 段落盘 / 音频段级持久化 transcripts/<bookId>/<sessionId>.json + audio/
  transcript-analysis ── 分意图/锚定/校对/小结 (resolveEngine(settings,'aux'))
  深挖接线 ── 复用 ai-service agent, 发现预填对话 + 证据层
数据
  transcripts/<bookId>/<sessionId>.json + audio/ · asr-engines.json · bookmarks.json(发现推笔记) · ai-history.json(深挖)
```

## 2. ASR 引擎子系统（镜像 TTS `electron/services/tts-engines/`）

新目录 `electron/services/asr-engines/`。

### 2.1 `IASRAdapter`（镜像 `ITTSAdapter`，增 capabilities + 流式后门）

```ts
export interface AsrCapabilities {
  mode: 'batch' | 'streaming'
  twoPass: boolean
  dynamicCorrection: boolean
  hotwords: boolean
  languages: string[]
  maxAudioSeconds?: number
}
export interface AsrResult {
  success: boolean
  text?: string
  error?: string                 // 保留原始原因，禁静默吞错
  traceId?: string               // X-Trace-Id / x-siliconcloud-trace-id
}
export interface IASRAdapter {
  readonly engineId: string
  readonly engineName: string
  readonly capabilities: AsrCapabilities
  /** 批量：整段音频 → 文本（首版唯一实现路径） */
  transcribe(audio: Buffer, opts?: { format?: string; language?: string; hotwords?: string[] }): Promise<AsrResult>
  testConnection(): Promise<boolean>
  /** 流式后门：首版 batch 不实现，接口预留；换流式引擎自动启用原生滚动修正 */
  startStream?(cb: { onPartial: (text: string) => void; onFinal: (text: string) => void }): Promise<{ push(chunk: Buffer): void; stop(): Promise<void> }>
}
```

### 2.2 `AsrEngineConfig`（镜像 `TTSEngineConfig`，src/global.d.ts）

```ts
export interface AsrEngineConfig {
  id: string
  name: string
  type: 'siliconflow' | 'openai' | 'http' | 'local'   // local 预留，首版不实现 adapter
  enabled: boolean
  apiUrl?: string
  apiKey?: string
  model?: string                    // 星辰 = 'TeleAI/TeleSpeechASR'
  requestMethod?: 'POST' | 'GET'
  requestTemplate?: Record<string, unknown>
  responseTextField?: string        // 默认 'text'
  capabilities?: Partial<AsrCapabilities>
  sortOrder?: number
  localCommand?: string             // local 预留
  localWorkDir?: string
}
```

### 2.3 `AsrEngineManager`（镜像 `EngineManager`）

- `adapters: Map<string, IASRAdapter>`、`config: AsrEngineConfig[]`、`activeEngineId`（默认 `'siliconflow'`）。
- 配置路径 `join(getDataDir(), 'asr-engines.json')`，loadConfig/saveConfig 镜像 TTS（**修正 TTS 的静默 catch：saveConfig 失败要 log + 抛/Toast，不 ignore**）。
- `init()`：内置 `SiliconFlowAdapter`；注册自定义 http/openai adapter。
- `transcribe(audio, engineId?)`：走 active 或指定 adapter；失败保留 `adapterError` 不静默吞错；**无自动回退**（用户主动选引擎，镜像 TTS 决策）。
- CRUD `addCustomEngine/updateCustomEngine/deleteCustomEngine`（同 id 转更新）；`testConnection`；`probeEngineUrl`；`importEngine`（curl/Python/JSON 一键部署，复用 TTS 解析逻辑形状）；`exportEngine`；`getEngineConfigs`（内置星辰 + 自定义）；`updateSortOrder`。
- capabilities 暴露给 UI（热词/流式提示）。

### 2.4 `SiliconFlowAdapter`（首版唯一内置）

- `POST https://api.siliconflow.cn/v1/audio/transcriptions`，multipart `file` + `model`（`TeleAI/TeleSpeechASR`）。
- 返回 `{ text }`；错误码分类 400(20012)/401/403/404/429(TPM)/503(50505)/504，保留原因 + trace 头。
- `capabilities = { mode:'batch', twoPass:false, dynamicCorrection:false, hotwords:false, languages:['zh','en',...], maxAudioSeconds:3600 }`。
- 约束：≤1 小时 / ≤50MB；无流式/热词/language/prompt 参数（热词缓解在校对层）。

### 2.5 IPC `asr:*`（镜像 `tts:*`，`electron/ipc/asrHandlers.ts`）

| 通道 | 签名 |
|---|---|
| `asr:getEngines` | `() → AsrEngineConfig[]` |
| `asr:getActiveEngine` | `() → string` |
| `asr:setActiveEngine` | `(engineId) → void` |
| `asr:transcribe` | `(audio: ArrayBuffer, format: string, engineId?) → AsrResult` |
| `asr:testEngine` | `(engineId) → boolean` |
| `asr:addEngine` | `(config) → void` |
| `asr:updateEngine` | `(config) → void` |
| `asr:deleteEngine` | `(engineId) → void` |
| `asr:probeEngineUrl` | `(apiUrl, apiKey?) → {suggestedName,suggestedType,...}` |
| `asr:importEngine` | `(jsonStr) → {success,error?,config?,detectedFormat?}` |
| `asr:exportEngine` | `(engineId) → string|null` |

### 2.6 preload + global.d.ts（三方契约一致）

`window.api.asrGetEngines/asrGetActiveEngine/asrSetActiveEngine/asrTranscribe/asrTestEngine/asrAddEngine/asrUpdateEngine/asrDeleteEngine/asrProbeEngineUrl/asrImportEngine/asrExportEngine` + 类型 `AsrEngineConfig/AsrResult/AsrCapabilities`。**改 IPC 必 `npm run typecheck`。**

## 3. 录音与 VAD（渲染层 `src/hooks/useRecorder.ts`，挂在 AiReaderView 层）

- `getUserMedia({audio})` → 同一流并行：`AudioContext AnalyserNode`（VAD）+ 每段一个 `MediaRecorder`（webm/opus）。
- VAD：段首 500ms 校准噪声底；静音 **1000ms** 切段 / 最短语音 800ms / 最长 30s 强制切（设置可配）。
- **切段即启停 MediaRecorder**，保证每段是独立完整 webm；段结束 → `saveAudio` 先落盘 → `asrTranscribe` → 段 `rawText`（status=transcribed）。
- 转写失败：webm 解码为 WAV 重试一次；仍失败 → `status=failed` + `error`，音频保留可重试。
- **章节导航日志**：监听 `activeChapter`/`currentSentenceIndex` 变化，记 `{chapterKey,chapterIndex,title,startIndex,ts}`；切章若段内有语音立即切段（见 §0.1-9）。
- **开始后才 getUserMedia**（隐私）；toggle 停止释放麦克风轨道与 AudioContext。
- **主进程权限**：`setPermissionRequestHandler` 仅放行本窗口 `media`，拒绝其他；权限拒绝/设备缺失分类 + Toast，不静默吞错。
- 设备：首版使用系统默认输入；设置只读显示当前设备名（设备选择进 change-backlog）。

## 4. 段存储与会话持久化

### 4.1 数据模型（src/global.d.ts）

```ts
interface TranscriptSegment {
  id: string
  audioRef?: string                 // audio/<segmentId>.webm
  timeRange: [number, number]       // 相对会话起始 ms
  chapterIndex?: number             // navLog 时间窗派生
  chapterRef?: string               // chapterKey 辅助
  chapterTitle?: string             // 标题快照（chapterKey 漂移兜底）
  rawText: string                   // 仅转写成功后写入；失败保留空串
  correctedText?: string
  status: 'recorded' | 'transcribing' | 'transcribed' | 'failed' | 'corrected' | 'final'
  error?: string                    // ASR 失败原始原因（用户可见）
  intent?: 'reading' | 'comment' | 'question' | 'unknown'
  intentConfidence?: number         // 0-1；低置信朗读段不进发现
  anchor?: { sentenceIndex: number; chapterKey: string; chapterIndex: number; quote: string; content: string } | 'pending'
}
interface Finding {
  id: string; text: string
  anchor?: { sentenceIndex: number; chapterKey: string; chapterIndex: number; quote: string; content: string }
  kind: 'confusion' | 'insight' | 'question'
  pushedToNote?: boolean
  bookmarkId?: string
}
interface TranscriptSession {
  id: string; bookId: string
  startTime: number; endTime?: number
  startChapterKey: string
  bookContentHash?: string          // 会话开始时的书指纹；不一致提示重锚定
  navLog: { chapterKey: string; chapterIndex: number; title: string; startIndex: number; ts: number }[]
  segments: TranscriptSegment[]
  analysis?: { summary: string; findings: Finding[]; status: 'pending'|'running'|'done'|'failed'; error?: string }
  engineId: string
  revision: number                  // 单调递增，渲染层按 revision 替换
  schema: number
}
```

### 4.2 落盘（镜像 outlines/atlas，`electron/services/transcript-service.ts`）

- `transcripts/<bookId>/<sessionId>.json` 原子写（tmp+rename）+ `.bak` + 空数组覆盖保护；路径 `getDataDir()`。
- `transcripts/<bookId>/<sessionId>/audio/<segmentId>.webm` 段级持久化绑转写（先存音频再转写）。
- 主进程单写者；每次写 `revision++`；`getSession` 返回整份 session。ID 白名单清洗，删除会话递归删音频目录。
- `transcriptStore`（Zustand）内存 + 落盘意图；写盘失败回滚乐观更新（镜像 `addNote`）。
- **仅书架书**；临时书不落盘（镜像 outline ephemeral）。
- 会话按书挂回，与 outlines/atlas 同级同范式。
- 加载时修复：`analysis.status==='running'` → `pending`；`status==='transcribing'` → `failed`。

## 5. 停录分析遍（复用 aux，`electron/services/transcript-analysis.ts`）

- 引擎 `resolveEngine(mergeAiSettings(settings.ai), 'aux')`（与大纲/章节名同源）。
- 输入：`session.segments` + `navLog` + 各章原文（按 navLog 取当时屏幕章，**400 句软批量**滚动）。
- 步骤：① 分意图（朗读/评论/提问，不确定归评论，不贴作者标签）② 朗读段锚定（**章由 navLog 时间窗确定性关联**，句 aux 文本对齐，对齐不上标 `pending` 不猜）③ 校对（朗读段以原文 GT 为准 → `correctedText`=原文；评论段 aux+术语清理）④ 小结发现（aux 结构化，镜像大纲生成范式）。
- **校对策略 pluggable**（后门）：
  ```ts
  interface CorrectionStrategy { id: 'stop-batch'|'rolling-aux'|'rolling-reASR'|'engine-native'|'gt-align'; run(ctx): Promise<void> }
  ```
  首版默认 `stop-batch` + `gt-align`；rolling/native 留接口不实现。
- 护栏：每批 ≤400 句原文 + 对应段；`maxToolRounds` + token 预算（参照推荐追问成本下调）。
- 结果写 `session.analysis` + 段 `correctedText/status/intent/anchor` → `revision++`；进度事件 `{sessionId,revision,status,progress,error?}`，**完成事件携带完整 session 快照**；UI 按 revision 整体替换（呈现层只读 correctedText）。
- 并发：分析期间的 `updateSegment` 按字段合并（只接受 correctedText/intent/anchor 的用户改动，不覆盖分析中的其他段）；`cancelAnalysis` 置 cancelled 并保留已完成部分。
- 失败分类 + 原因 + Toast，不静默吞错；分层保存不覆盖 rawText。

## 6. 转写台 UI（右栏，镜像 AiChatPanel 槽位）

- `AiReaderView` 右栏：**复用 `AiChatPanel` 的 `aside` 壳**，在壳顶部加 `SegmentedControl` tab「转写台 | 对话」；转写台内容 = `TranscriptPanel`（新 `src/components/reader/TranscriptPanel.tsx`）。宽度/收起/拖拽/懒挂载全部沿用现有实现，不新建宿主。
- **录音状态与 `useRecorder` 挂在 `AiReaderView`（或独立 store 控制器）**，切 tab/收起右栏/沉浸都不卸载录音。
- `TranscriptPanel`：录音控件（开始/停止 + 状态 + 时长）+ 段列表（生→校，status/intent 标记，点段跳原句）+ 停录后分析视图（小结 / 发现列表，发现「深挖」「存笔记」按钮）。
- **录音入口放底部条或右栏内**（顶栏已 8 按钮挤，不塞）；全局快捷键 `shortcuts.ts`。
- 原文被读句高亮：`ContentCards` 读 anchor 标记（注意力标记，复用 `sentence-active` 范式但弱显示，不 clutter）。
- 沉浸：录制中可收起右栏 + 最小录音指示；停录展开。
- 音字对应：点段 → `scrollToSentence`（复用现有）。
- **语义色 token**，不写 gray/dark:（状态色沿用现有；新状态色待 token 化，见设计债报告）。

## 7. AsrSettingsPanel（模型页，镜像 TtsSettingsPanel）

- `ModelsSettingsPage` 挂 `AsrSettingsPanel` 与 `TtsSettingsPanel` 并列（模型页 = LLM 对话/辅助 + TTS 朗读输出 + ASR 语音输入）。
- 引擎卡片列表（当前标记/编辑/测试/删除）+ 添加引擎表单（API URL/名称/类型 siliconflow·openai·http·local/Key/model）+ 一键部署 + **capabilities 显示**（热词/流式提示）。
- 复用 `settings/primitives`（settingsBtnClass/settingsInputClass/SettingsSlider）。

## 8. 深挖接线（复用 agent）

- 发现「深挖」→ 预填发现 text + 锚定原文进 `AiChatPanel` 对话（复用 `pendingChatFocusRequestId` 范式）。
- 作证据层（镜像 `<my-notes>`）：发现注入对话上下文。
- 护栏：`maxToolRounds` + token 预算；**半自动用户驱动跨轮**，不自动多轮。

## 9. 音频保留

- 默认保留；opus 压缩默认（MediaRecorder opus/webm）；设置三档（默认保留/结束即删/仅留最近 N）。
- 删除走 `ConfirmDialog`；存储护栏（容量上限 + 清理提示）。
- 段级 `audioRef` 绑转写。

## 10. IPC `transcript:*` 契约清单（三方一致）

| 通道 | 签名 |
|---|---|
| `transcript:createSession` | `(bookId, startChapterKey, engineId) → TranscriptSession` |
| `transcript:getSession` | `(bookId, sessionId) → TranscriptSession|null` |
| `transcript:listSessions` | `(bookId) → {id,startTime,endTime,summary}[]` |
| `transcript:deleteSession` | `(bookId, sessionId) → void`（ConfirmDialog 后） |
| `transcript:appendSegment` | `(bookId, sessionId, segment) → void` |
| `transcript:updateSegment` | `(bookId, sessionId, segmentId, patch) → void` |
| `transcript:saveAudio` | `(bookId, sessionId, segmentId, audio: ArrayBuffer) → audioRef` |
| `transcript:runAnalysis` | `(bookId, sessionId) → {status}`（异步，进度事件回传） |
| `transcript:cancelAnalysis` | `(bookId, sessionId) → void` |
| `transcript:analysisProgress` | 事件 `→ {sessionId, revision, status, progress, error?, session?}`（完成时带完整快照） |
| `transcript:exportMarkdown` | `(bookId, sessionId) → void`（保存框，复用 notesMarkdown 范式） |
| `transcript:buildFindingBookmark` | `(bookId, sessionId, findingId) → Bookmark\|null`（**主进程只构造 DTO，渲染层 addNote**） |
| `transcript:getAudio` | `(bookId, sessionId, segmentId) → ArrayBuffer\|null`（回听/重转） |

> 音频字节走 ArrayBuffer（镜像 ttsSynthesize 字节优先）；分析异步进度走事件（镜像 ai:chat:done / atlas:progress）。

## 11. 回滚

- 增量第三形态：转写台为新增面板/服务，不改听书与现有阅读核心路径；关闭入口即回退。
- 每切片独立 commit 可回退；新 IPC/设置/数据均新增。
- `transcripts/` 新增目录不影响现有书数据；`asr-engines.json` 独立于 `engines.json`（TTS）。
- 分析遍只读原文 + 写 transcripts/，**不改书正文**（与校对稿导入不同，无 EditRecord 替换）。

## 12. 切片清单（M2，= commit 切分，顺序执行不跳）

| 切片 | 内容 | 定向验证 |
|---|---|---|
| **S1** | ASR 引擎子系统骨架（IASRAdapter/AsrEngineConfig/AsrEngineManager/SiliconFlowAdapter/asr-engines.json/IPC asr:*/preload/global.d.ts） | 引擎 CRUD + transcribe 单测；typecheck |
| **S2** | AsrSettingsPanel（模型页挂载，卡片/添加/测试/一键部署/capabilities） | 设置可选星辰、测试连接；lint |
| **S3** | 录音+VAD hook（useRecorder，AudioWorklet/Analyser，逐段 MediaRecorder，段音频+时间戳，章节导航日志，主进程 mic 权限；**含 S0 真机 spike**） | 录音切段、导航日志；权限错误可见；webm 上传/兜底 |
| **S4** | 段存储+会话持久化（transcriptStore，模型，transcript-service 落盘 transcripts/，音频段级，revision） | 会话/段落盘原子写+.bak；回滚；崩溃修复 |
| **S5** | 转写台 UI 骨架（AiChatPanel 壳内 tab，TranscriptPanel 段列表+录音控件，准实时出字接 S1+S3+S4） | 录→转→显示闭环；录音收起不停 |
| **S6** | 停录分析遍（transcript-analysis，分意图/锚定/校对/小结，aux，策略 pluggable，回填） | 停录→分析→回填；待锚定不猜；门禁 |
| **S7** | 音字对应+原文高亮+沉浸（点段跳原句、被读句高亮、沉浸收起最小指示） | 双向跳转、沉浸不 clutter |
| **S8** | 归宿+导出+发现推笔记+音频保留（Markdown 导出、存笔记 bookmarks、保留三档+ConfirmDialog+护栏） | 导出/推笔记/删除/护栏 |
| **S9** | 深挖接线（发现深挖预填对话、证据层、护栏） | 深挖进对话能检索回答；半自动跨轮 |
| **S10** | 串联验收+门禁（核心路径开发版亲测 AC-13，typecheck/lint/test/build，CONTEXT.md 同步） | 全闭环亲测 + 门禁绿 |

每切片：实现 → 定向验证 → **当场 commit**（COMMIT-DISCIPLINE，失败留 `[WIP-FAIL]`）。>4 IPC + 多模块 → M2（已确认）。

## 13. 验证策略

- 每切片定向 test；**改 IPC 必 typecheck**；分析遍若动 `splitSentences`/清洗 **必 npm test**。
- 核心路径**开发版亲测**（AC-13）：真实 AI 阅读入口走通 录→转→停录分析→锚定→小结→深挖→存笔记。
- 门禁：`npm run typecheck`/`lint`/`test`/`build` 绿；错误可见无静默吞错；IPC 三方契约一致。
- 双版本红线：只改仓库源码，开发版验证；日常版需用户本轮明确要求才 `package:daily`。

## 14. 待实现期 spike（不阻塞设计）

- ⑬ VAD 参数（静音阈值/最长段）真机实测调。
- ⑭ 转写延迟（停说后出字）真机实测。
- 星辰长窗重转是否更准（rolling-reASR 后门可行性，首版不做）。

## 15. 下一轮 Build 前的收口设计（2026-11-20）

本节把 [全链路评审](change-backlog.md) 转成后续设计。§12 及其执行记录保留为首轮历史。下列 R1–R3 属于同一转写台任务。记忆存储与领域实现可独立验证，真实会话接线前先通过本节的开发版验收。 [伴读记忆设计](../11-20-11-20-transcript-memory-system/design.md)

### R1 · 停录收尾和会话归属

- `AiReaderView` 固定捕获 `{bookId, sessionId, segmentId}`、正文版本和录音时钟。段任务登记到所属会话，音频保存、转写、落盘完成或明确失败后才解除登记。回填时同时检查当前会话身份和 revision，迟到任务只更新原会话。`useRecorder` 对每个已开始的段发出一个可等待的关闭结果，短噪声也先结束，再决定是否保留。录音时钟与切章时间线使用同一零点。
- 状态顺序为「录音中 → 正在收尾 → 转写剩余段 → 分析中 → 已完成／部分失败」。停录先接住最后一个 `dataavailable`，保存 `endTime` 和导航记录，等待当前会话待办归零后自动发起一次分析。收尾未完成时禁用重新开录、重复停录及手动分析。失败段保留理由，分析入口可见本轮使用/缺失数。取消或重分析失败保持上一份成功小结和发现。
- 同一本书切章继续录。换书、切正文版本、切到听书、离开阅读时走同一收尾入口。关闭窗口或隐藏到托盘必须先释放麦克风。用户开录时暂停 TTS，保留播放位置，停止后由用户主动恢复。

### R2 · 历史、回听和重试

- 「本书录音」复用 `transcriptListSessions`/`transcriptGetSession`，按时间展示状态与概要。`activeSession` 持有写入身份，`viewSession` 只控制面板。“回听这段”复用 `transcriptGetAudio`，与“跳到原文”各有一个入口。回查保留原阅读位置，用户可显式返回。看历史时的录音按钮显式回到活动会话或开始新会话。
- 复用已存段音频单段重转。成功后原始识别与校对结果分层处理，显式标记分析需更新。已经清理音频时仍可查看转写及出处。音频策略改为明确提示是否涉及历史，清理旧录音前确认范围。

### R3 · 发现出处与长会话分析

- 发现保留两条可独立存在的链。口述出处为 `sessionId`、`segmentIds` 与原录音时间。书文出处为 `bookId`、录音/分析用正文版本或 `contentHash`、章键和经核实的句位。小结模型从本轮有效段 ID 选出处，程序限制为同会话的有效段。仅有口述证据也能存笔记和深挖。旧发现缺新字段时沿用可验证的旧书文出处。
- 书文定位先以录音所在章筛候选，重复匹配或版本漂移且无法重定位时降级到章或书。临时回查维持此前续读位置。长会话优先让评论和提问进入小结，覆盖尾部并标明省略范围。
- 结束验收按 [现有 PRD 的增量验收](prd.md#下一轮验收补充2026-11-20) 走。LLM Wiki 配置可同时进行。这个版本的录、转、分析、存笔记和记忆使用本地出处即可，Wiki 联动只引用后续 [规划](../../spec/wiki-companion-integration.md)。
