# 朗读伴读・转写台 — 执行计划（M2 切片）

> 配合 `design.md` §12 切片清单。**顺序执行不跳**；每切片 实现 → 定向验证 → 当场 commit（COMMIT-DISCIPLINE，失败留 `[WIP-FAIL]`）。
> 范围锁：Build 中禁改 prd/design/验收；新想法进 `change-backlog.md`，影响正确性则 STOP 重开 plan。

## 通用门禁（每切片）

- 改 IPC → `npm run typecheck`（preload ↔ global.d.ts ↔ handler 三方一致）
- 改分句/清洗 → `npm test`
- 每切片 → `npm run lint`（含 check-ui-tokens；新 UI 用语义色 token，不写 gray/dark:）
- 错误可见禁静默吞错；写盘原子写 + `.bak` + 空数组保护
- 只改仓库源码，开发版验证；日常版需用户本轮明确要求才 `package:daily`

## S1 ASR 引擎子系统骨架

- 新增 `electron/services/asr-engines/adapter.ts`（IASRAdapter/AsrCapabilities/AsrResult）
- 新增 `electron/services/asr-engines/asr-engine-manager.ts`（AsrEngineManager，saveConfig 失败不静默）
- 新增 `electron/services/asr-engines/siliconflow-adapter.ts`（星辰 batch）
- 新增 `electron/services/asr-engines/http-adapter.ts`（自定义 openai/http）
- 新增 `electron/ipc/asrHandlers.ts`（`asr:*` 11 通道）
- 改 `electron/preload.ts`（asr* API）、`src/global.d.ts`（AsrEngineConfig/AsrResult/AsrCapabilities + window.api.asr*）、`electron/main.ts`（注册 + init）
- 验证：`tests/asrEngineManager.test.ts`（CRUD / transcribe mock / 错误保留原因）；typecheck
- commit：`feat(asr): ASR 引擎子系统骨架镜像 TTS 范式（星辰 adapter+manager+IPC）`

## S2 AsrSettingsPanel

- 新增 `src/components/settings/AsrSettingsPanel.tsx`（镜像 TtsSettingsPanel + capabilities 显示）
- 改 `src/components/settings/ModelsSettingsPage.tsx`（与 TtsSettingsPanel 并列挂载）
- 验证：设置选星辰 / 添加自定义 / 测试连接 / 一键部署；lint
- commit：`feat(settings): 语音识别引擎面板镜像朗读引擎（模型页对称）`

## S3 录音 + VAD hook

- 新增 `src/hooks/useRecorder.ts`（MediaRecorder opus + AudioContext 能量 VAD + 段音频 + 时间戳）
- 新增 `src/utils/chapterNavLog.ts`（章节导航时间戳）
- 验证：录音切段 / 导航日志 / 权限错误可见；开发版手动测麦克风
- commit：`feat(recorder): 录音+能量 VAD 切段+章节导航时间戳`

## S4 段存储 + 会话持久化

- 新增 `src/stores/transcriptStore.ts`（Zustand，写盘失败回滚乐观更新）
- 新增 `electron/services/transcript-service.ts`（会话 CRUD / 段落盘 / 音频段级，原子写+.bak）
- 新增 `electron/ipc/transcriptHandlers.ts`（`transcript:*` 会话/段/音频）
- 改 preload / global.d.ts（TranscriptSession/Segment/Finding + transcript:* API）、main.ts 注册
- 验证：`tests/transcriptService.test.ts`（原子写 / .bak / 回滚 / 空数组保护）；typecheck
- commit：`feat(transcript): 段存储+会话按书落盘 transcripts/（镜像 outlines 范式）`

## S5 转写台 UI 骨架

- 新增 `src/components/reader/TranscriptPanel.tsx`（录音控件 + 段列表 + 准实时出字）
- 改 `src/components/reader/AiReaderView.tsx`（右栏 tab 转写台|对话，录音入口底部条/右栏）
- 改 `src/utils/shortcuts.ts`（录音快捷键）
- 验证：录→转→显示闭环；点段跳原句（scrollToSentence）；lint
- commit：`feat(reader): 右栏转写台面板+录音入口+准实时出字`

## S6 停录分析遍

- 新增 `electron/services/transcript-analysis.ts`（分意图 / 锚定 / 校对 / 小结，resolveEngine aux）
- 新增 `electron/services/asr-engines/correction-strategy.ts`（pluggable 接口，首版 stop-batch + gt-align）
- 改 transcriptHandlers（`transcript:runAnalysis` / `analysisProgress` 事件）
- 验证：`tests/transcriptAnalysis.test.ts`（导航时间戳锚定 / 待锚定不猜 / 朗读 GT 校对 / 400 句分批）；若动 splitSentences 必 npm test；typecheck
- commit：`feat(analysis): 停录分析遍（分意图+导航时间戳锚定+原文 GT 校对+aux 小结）`

## S7 音字对应 + 原文高亮 + 沉浸

- 改 `ContentCards`（被读句 anchor 注意力高亮，弱显示）、`TranscriptPanel`（点段跳句）、`AiReaderView`（沉浸收起 + 最小录音指示）
- 验证：双向跳转 / 沉浸不 clutter；lint
- commit：`feat(reader): 音字对应双向+被读句注意力高亮+沉浸最小录音指示`

## S8 归宿 + 导出 + 发现推笔记 + 音频保留

- 新增 `electron/utils/transcriptMarkdown.ts`（导出，镜像 notesMarkdown）
- 改 transcriptHandlers（exportMarkdown / pushFindingToNote / deleteSession）、TranscriptPanel（发现存笔记/深挖按钮）、设置音频保留三档 + ConfirmDialog + 存储护栏
- 对接 bookmarkStore（pushFindingToNote 复用 addNote）
- 验证：导出 Markdown / 推笔记书签页可见 / 删除 ConfirmDialog / 护栏；lint
- commit：`feat(transcript): Markdown 导出+发现推笔记+音频保留三档+护栏`

## S9 深挖接线

- 改 TranscriptPanel（深挖按钮）、AiChatPanel/aiStore（发现预填 + 证据层，复用 pendingChatFocusRequestId）、护栏（maxToolRounds + token 预算）
- 验证：深挖进对话能检索回答 / 半自动跨轮 / 护栏；typecheck
- commit：`feat(agent): 发现深挖预填对话+证据层+成本护栏（半自动）`

## S10 串联验收 + 门禁 + 文档

- 验证：核心路径**开发版亲测** AC-13 全闭环；`npm run typecheck`/`lint`/`test`/`build` 全绿
- 改 `CONTEXT.md`（新增文件索引「何时读」/ API / 数据模型 / 坑点，≤300 行）、`README.md`（功能/数据目录）、基线 §9 状态刷新
- commit：`docs(context): 朗读伴读转写台实现回写+验收`

## 风险停点

- 同根因失败 2 次换策略，禁第 3 次盲重试。
- 超契约范围立即停等用户。
- 单切片 4h 超时 STOP 分析（提议动作需用户确认）。
- 新需求进 change-backlog.md；影响正确性则 STOP 重开 plan。
- 等级变动须用户本轮确认；PUSH-GATE：push/发布须用户本轮明确授权。