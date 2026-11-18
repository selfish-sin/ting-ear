# 朗读伴读・转写台 — 技术设计（M2）

> 需求真理源 `prd.md`；决策真理源 `docs/read-aloud-companion-baseline-2026-11-18.md` §9。
> 本设计 = M2 架构 / IPC 契约 / 数据模型 / 回滚 / 切片清单（= commit 切分）。**用户确认后才进 Build。**

## 0. 设计原则

- **镜像现有范式，不另造**：ASR 引擎镜像 TTS `EngineManager`；会话/段存储镜像 `outlines/`·`atlas/` 按书 json；发现锚定/导出镜像 `bookmarks`·`notesMarkdown`；深挖镜像现有 agent；分析镜像 aux 大纲生成。
- **留足后门**（基线 §9.15）：capabilities 驱动适配器、段存储呈现解耦、校对策略 pluggable、batch/streaming/local 配置。
- **增量第三形态**：听书与现有阅读核心路径不动；关闭转写台入口即回退。
- **单点定义**：ASR 配置 `asr-engines.json` 独立于 `engines.json`（TTS）；语义色 token；原子写 + `.bak`；错误可见禁静默吞错。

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

## 3. 录音与 VAD（渲染层 `src/hooks/useRecorder.ts`）

- `getUserMedia({audio})` → `MediaRecorder`（opus/webm）+ `AudioContext` `AnalyserNode` 能量 VAD。
- VAD：能量阈值检测静音 ~800ms 切段 / 最长 ~30s 强制切（参数可配，**实现期 spike 实测调**）。
- 每段 `{ audioBlob, startTime, endTime }` → `asrTranscribe` → 段 `rawText` 入 store（status=draft）。
- **章节导航日志**：监听 `activeChapter`/`currentSentenceIndex` 变化，记 `{chapterKey,startIndex,ts}` 到 `session.navLog`（切章不停录）。
- **开始后才 getUserMedia**（隐私）；toggle 停止释放麦克风轨道。
- 错误（权限拒绝/设备缺失）分类 + Toast，不静默吞错。

## 4. 段存储与会话持久化

### 4.1 数据模型（src/global.d.ts）

```ts
interface TranscriptSegment {
  id: string
  audioRef?: string                 // audio/<segmentId>.opus
  timeRange: [number, number]       // 相对会话起始 ms
  chapterRef?: string               // 当时屏幕章 chapterKey（由 navLog 时间窗派生）
  rawText: string
  correctedText?: string
  status: 'draft' | 'corrected' | 'final'
  intent?: 'reading' | 'comment' | 'question' | 'unknown'
  anchor?: { sentenceIndex: number; chapterKey: string; quote: string } | 'pending'
}
interface Finding {
  id: string; text: string
  anchor?: { sentenceIndex: number; chapterKey: string; quote: string }
  kind: 'confusion' | 'insight' | 'question'
  pushedToNote?: boolean
}
interface TranscriptSession {
  id: string; bookId: string
  startTime: number; endTime?: number
  startChapterKey: string
  navLog: { chapterKey: string; startIndex: number; ts: number }[]
  segments: TranscriptSegment[]
  analysis?: { summary: string; findings: Finding[]; status: 'pending'|'running'|'done'|'failed'; error?: string }
  engineId: string
  schema: number
}
```

### 4.2 落盘（镜像 outlines/atlas，`electron/services/transcript-service.ts`）

- `transcripts/<bookId>/<sessionId>.json` 原子写（tmp+rename）+ `.bak` + 空数组覆盖保护；路径 `getDataDir()`。
- `transcripts/<bookId>/<sessionId>/audio/<segmentId>.opus` 段级持久化绑转写。
- `transcriptStore`（Zustand）内存 + 落盘；写盘失败回滚乐观更新（镜像 `addNote`）。
- **仅书架书**；临时书不落盘（镜像 outline ephemeral）。
- 会话按书挂回，与 outlines/atlas 同级同范式。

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
- 结果写 `session.analysis` + 段 `correctedText/status/intent/anchor` → store 更新 → **UI 自动回填**（呈现层只读 correctedText）。
- 失败分类 + 原因 + Toast，不静默吞错；分层保存不覆盖 rawText。

## 6. 转写台 UI（右栏，镜像 AiChatPanel 槽位）

- `AiReaderView` 右栏：`SegmentedControl` tab「转写台 | 对话」；转写台 = `TranscriptPanel`（新 `src/components/reader/TranscriptPanel.tsx`）。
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
| `transcript:analysisProgress` | 事件 `→ {sessionId, status, progress, error?}` |
| `transcript:exportMarkdown` | `(bookId, sessionId) → void`（保存框，复用 notesMarkdown 范式） |
| `transcript:pushFindingToNote` | `(bookId, sessionId, findingId) → {result}`（复用 addNote） |
| `transcript:getAudio` | `(bookId, sessionId, segmentId) → ArrayBuffer|null`（回听） |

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
| **S3** | 录音+VAD hook（useRecorder，MediaRecorder/AudioContext，段音频+时间戳，章节导航日志） | 录音切段、导航日志；权限错误可见 |
| **S4** | 段存储+会话持久化（transcriptStore，模型，transcript-service 落盘 transcripts/，音频段级） | 会话/段落盘原子写+.bak；回滚 |
| **S5** | 转写台 UI 骨架（右栏 tab，TranscriptPanel 段列表+录音控件，准实时出字接 S1+S3+S4） | 录→转→显示闭环；音字对应跳句 |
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