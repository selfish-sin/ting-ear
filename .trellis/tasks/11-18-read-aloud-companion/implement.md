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

- 新增 `electron/services/asr-engines/adapter.ts`（IASRAdapter/AsrCapabilities/AsrResult/端点）
- 新增 `electron/services/asr-engines/multipart.ts`（手拼 multipart，不依赖 form-data）
- 新增 `electron/services/asr-engines/asr-engine-manager.ts`（AsrEngineManager，`asr-engines.json` 原子写，失败不静默）
- 新增 `electron/services/asr-engines/openai-compatible-adapter.ts`（siliconflow/openai 共用，`/models` 探活）
- 新增 `electron/services/asr-engines/http-adapter.ts`（通用 HTTP，multipart 字段/响应路径可配）
- 新增 `electron/ipc/asrHandlers.ts`（`asr:*` 11 通道）
- 改 `electron/preload.ts`（asr* API）、`src/global.d.ts`（AsrEngineConfig/AsrResult/AsrCapabilities + window.api.asr*）、`electron/main.ts`（注册 + init）
- 验证：`tests/asrEngine.test.ts`（multipart/端点/导入/`local` 激活守卫）；typecheck
- commit：`bb946b5 feat(asr): ASR 引擎子系统骨架镜像 TTS 范式（星辰 adapter+manager+IPC）`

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

- 新增 `electron/services/transcript-analysis.ts`（分意图 / 锚定 / 校对 / 小结，resolveEngine aux；校对策略内联，未单开 `correction-strategy.ts`）
- 改 transcriptHandlers（`transcript:runAnalysis` / `analysisProgress` 事件）
- 验证：`tests/transcriptAnalysis.test.ts`（锚定优先级 / 宽松 JSON / contentHash 变化）；typecheck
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

## 实际执行记录（2026-11-18）

| 切片 | commit | 说明 |
|---|---|---|
| S1 | `bb946b5` | ASR 子系统（adapter/multipart/openai-compatible/http/manager/IPC）；`local` 引擎可见不可激活 |
| S2 | `c99b51d` | 模型页「语音识别」面板 + 能力徽章 + 测试/部署/导出 |
| S3 | `6cfd508` | 录音 hook + 能量 VAD + 章节导航日志；S0 合并进 S3 |
| S4 | `020a253` | `transcripts/` 段存储 + 会话 CRUD + 音频 + 原子写/.bak |
| S5 | `3bf660c` | 右栏「转写台 \| 对话」tab + 录音/转写闭环 + 全局快捷键 |
| S6 | `659ec4c` | 停录分析（意图/锚定/校对/小结发现）+ revision 回填 |
| S7 | `bba059f` | 音字双向对应 + 原文已读高亮 + 沉浸录音胶囊 |
| S8 | `ca17867` | Markdown 导出 + 发现推笔记（DTO，渲染层单写者）+ 音频保留三档 |
| S9 | `81c15fa` | 发现深挖接入对话预填 + 引用，不泄露密钥 |
| 修复 | `40a15f4` | 崩溃恢复只修上次进程残留（`PROCESS_STARTED_AT`+mtime）+ 保留策略注入 + ASR 配置原子写 |

**门禁结果**：`npm run typecheck` 通过；`npm run lint` 通过（含 UI token 门禁）；`npm test` 105 文件全通过；`npm run build` 通过。

**未验证（需用户亲测）**：真实麦克风权限与设备切换、真实 ASR Key 下的 webm 上传/WAV 兜底、意图与原文锚定质量、沉浸模式录音、导出/推笔记/深挖的真实链路。**仅开发版生效，日常版未打包。**

2026-11-20 全链路复审后，停录等待尾段并自动分析；历史会话已接段音频回放、导出/深挖与重转。书文/口述出处分开定位，相关修复与验证见 [记忆任务实现评审](../11-20-11-20-transcript-memory-system/implementation-review.md)。真实麦克风、ASR 与三轮模型口述仍待用户验收。

## 下一轮执行切片（R1–R3）

依次核对 [PRD](prd.md) 的 R-AC1–R-AC4 和 [设计 §15](design.md)。在开发版执行。每片定向验证后独立提交，回滚按 R3 → R2 → R1，并保留已录的会话和音频。

| 切片 | 入口和文件 | 验收与提交点 |
|---|---|---|
| R1 停录与会话边界 | `src/hooks/useRecorder.ts`、`src/utils/vad.ts`、`src/components/reader/AiReaderView.tsx`、`src/App.tsx`、窗口关闭链路、`electron/services/transcript-analysis.ts`、`src/components/reader/TranscriptPanel.tsx` | 跑 `npm run test:one -- tests/recorderVad.test.ts` 和 `npm run test:one -- tests/transcriptAnalysis.test.ts`。开发版复现 200ms 发声后静音、慢尾段、跨章、换书、听书、托盘、重分析取消。满足 R-AC1、R-AC2 后提交。 |
| R2 历史会话与回听 | `src/stores/transcriptStore.ts`、`AiReaderView.tsx`、`TranscriptPanel.tsx`、`electron/ipc/transcriptHandlers.ts`、`electron/services/transcript-service.ts`、`AsrSettingsPanel.tsx` | 跑 `npm run test:one -- tests/transcriptService.test.ts`。验收重开同书、回听、缺音频、失败段重转与返原位，检查音频清理的确认范围。满足 R-AC3 后提交。 |
| R3 发现双出处 | `electron/services/transcript-analysis.ts`、`src/global.d.ts`、转写台存笔记/深挖入口及 `electron/utils/transcriptMarkdown.ts` | 分别跑 `npm run test:one -- tests/transcriptAnalysis.test.ts` 和 `npm run test:one -- tests/transcriptMarkdown.test.ts`。用不同章相同句、只有口述出处、长会话尾问和正文重排验收 R-AC4 后提交。 |

改 IPC 时跑 `npm run typecheck`。R3 后跑 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`，用 [全链路评审](change-backlog.md) 的串联用例验收，再接入伴读记忆 S3。Wiki 自身的模型和项目配置可并行，配置结果单独写入 [Wiki 联动方案](../../spec/wiki-companion-integration.md)。

## 风险停点

- 同根因失败 2 次换策略，禁第 3 次盲重试。
- 超契约范围立即停等用户。
- 单切片 4h 超时 STOP 分析（提议动作需用户确认）。
- 新需求进 change-backlog.md；影响正确性则 STOP 重开 plan。
- 等级变动须用户本轮确认；PUSH-GATE：push/发布须用户本轮明确授权。
