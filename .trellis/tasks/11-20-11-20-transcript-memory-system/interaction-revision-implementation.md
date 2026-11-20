# 交互修订实施记录（2026-11-20）

配套文档：[interaction-revision.md](./interaction-revision.md)（需求与证据，v2）。
本文只记「做了什么、怎么验收、还剩什么」，不重复需求论证。

## 裁决（用户 2026-11-20 确认）

| 编号 | 裁决 |
|---|---|
| D1 | 删除墓碑保留，重新整理不复活；需显式「恢复已删条目」才在下次整理重新出现 |
| D2 | 结果区「关闭」写 `analysis.dismissedAt` 落盘，跨应用重启保留 |
| D3 | 清空写 `analysis.clearedAt`，历史列表显示「已清空」而非「未分析」 |
| D4 | 提问写本书当前对话；（范围信息持久化见「未完成」） |
| D5 | **跨书不归本应用**：`memory/global.json` 只是「不分书的全局认知」，UI 改称「全局（不分书）」；跨书/长期知识归 LLM Wiki（`.trellis/spec/wiki-companion-integration.md`），不做聚合 API |
| D6 | 不默认落盘全程音频（pre-roll 未做，见未完成） |
| D7 | 录音中完全禁止编辑（比文档建议更保守），UI 置灰并说明原因 |
| D8 | 重转只更新 `rawText`，人工稿保留，并 toast 提示 |

## 已交付切片（每片一个 commit）

| 片 | commit | 内容 |
|---|---|---|
| S1 | `c372962` | `editedText` 人工稿层 + `resolveSegmentText` 单点（人工稿→清洗稿→原稿），9 个消费方全部切过去；`quoteSource` 增 `user_edited`；人工稿进整合指纹 |
| S2 | `d956631` | `transcript:updateSegmentText`（只写 editedText/editedAt，2000 字上限，空白=恢复识别稿）；`updateSegment`/`applyAnalysis` 字段白名单；段内编辑 UI（Ctrl+Enter/Esc/留空提示/切换录音确认草稿）；录音中禁编辑；重转提示不覆盖改稿 |
| S7/S8 | `b9c11e6` | `AsrUploadQueue`（并发 2、退避重试 1 轮、429 冷却 8s、鉴权/参数不重试、drain 含重试）；wav 兜底只在格式类拒绝时执行；VAD 采样 100→50ms、单段上限 30s→20s、≥400ms 短语音保留并标「短语音」、停录补录 150ms 尾巴 |
| S4 | `d15515e` | 停录只保存（不再调用模型，`wrapUpPhase` 去 analyzing）；手动整理 `auto`/`skip` 由记忆开关决定并在 UI 明示；`generatedAt`/`inputFingerprint`/`removedFindingIds`/`lastSuccess`；运行与失败/取消都保留上次成功；finding id 改为内容+出处哈希（跨整理稳定，墓碑才有效） |
| S3 | `142cfed` | 历史会话可整理；进度/记忆结果按 sessionId 路由到 viewSession，不串会话；完成后刷新历史徽标；强制整合用当前展示会话 |
| S5 | `b5c6926` | 结果区收起/关闭/清空/删除单条/恢复已删条目并落盘；历史徽标区分已整理/整理中/失败/已清空/未整理；展示 lastSuccess 与「转写已修改」；`bookmarkId` 落回 finding |
| S0 | `0c35fe2` | 会话级 `diagnostics` 增量计数（语音起点/保留段/过短丢弃/上传尝试与失败/重试/空文本/有声时长/字节）；转写台折叠面板显示计数与失败段数；`asr:transcribe` 增 meta 与段级日志（只记 id/耗时/结果/字符数，不记正文） |
| S6 | 见最新提交 | `transcriptContext`/`memoryContext` 契约与 `[T]/[K]` 提示词层（不借用 quotes/autoContext）；组装层评论/提问优先+尾部优先+预算裁剪+省略数；「问这次口述」「问这些（记忆）」先确认发送范围再交接下一次发送 |

## 验证范围（如实）

自动化通过：`npm run typecheck`、`npm run lint`、`npm test`（115 文件 / 0 失败）、`npm run build`。
新增/扩充测试：`transcriptText`、`transcriptService`（人工稿/白名单/墓碑/关闭/清空/笔记/诊断）、`transcriptAnalysis`（生命周期/墓碑/指纹/上次成功）、`asrUploadQueue`（并发/重试/冷却/致命错误）、`transcriptAskContext`（预算/省略/[T][K] 提示词）。

**未验证（不得声称已完成）**：
- 所有点击交互（编辑保存、结果区操作、提问交接）只做了静态渲染与类型检查，**未在真实 Electron 窗口点过**。
- 真机录音：pre-roll 前后对照、短语音保留、429 冷却、诊断计数真实性均未实测。
- 「停录后 `callText` 为 0」由代码路径保证（停录不再调用 `transcriptRunAnalysis`），未做运行时调用计数断言。

## 未完成 / 已知缺口

1. **记忆材料不会随重新生成重发**：`AskContextSummary` 只存 `[K]`→claimId 映射，正文不在消息里；点「重新生成」时只重建口述材料（录音仍在当前会话时），记忆材料需重新点「问这条/问这些」。界面上编号仍可点，但模型这轮看不到记忆正文。
2. **pre-roll 未做**：首音节丢失仍在（`useRecorder` 阈值触发才起录，阈值前无缓冲）。无缝分片需改 PCM + 自编码 WAV，属独立切片。
3. **本地 ASR 未接**：本机已有 `D:\projects\youtube_tool_v2\models` 的 FireRed sherpa-onnx int8 / silero VAD / whisper base+medium；接 Electron 需 `sherpa-onnx-node` + `asarUnpack` + 新 `IASRAdapter`（现有 `local` 是占位），按交接文档属「本轮明确不做」。
4. **LLM Wiki 只留了接入位**：`memoryContext.scope` 有 `'wiki'`、`[K]` 回跳对 wiki 给出「未接入」提示，实际检索未实现。
5. **边界重叠 / 全程音频**：D6 裁决暂不做。

## 已完成（在上一版「未完成」清单里）

- 提问范围落盘：`AskContextSummary` 随用户消息进 `ai-history`，重开后仍显示「依据：本次口述 N 段 / 记忆 M 条」，助手消息通过同轮用户消息继承范围（主进程保存时不带，渲染层按轮归属补齐）。
- 回答内联 `[T1]`/`[K1]` 可点击：`[T]` 复用 `pendingEvidence` 跨书回听链路（含「原段已删除」提示），`[K]` 打开记忆面板并滚到该条；编号超出范围保持纯文本。
- 单条记忆「问这条」：面板每条记忆都带入口，组装时用 `claimIds` 只带这一条。
