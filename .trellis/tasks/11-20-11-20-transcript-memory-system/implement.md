# 伴读记忆实施计划

> 2026-11-20 新反馈已完成需求提炼，用户指定由其它 Agent 实施。承接时先读 [交互需求与交接](interaction-revision.md)，包含停录手动化、转写编辑、主动提问、整理结果管理和 ASR 漏句调查。本轮功能源码与测试保持原版本。

2026-11-20。执行依据为 [PRD](prd.md) 与 [设计](design.md)。本文件给出 Build 接手点，以下工作按现有 M2 的 S1–S6 顺序验证和提交。Wiki 应用正在独立配置。

## Build 前检查

- [ ] 用户确认现有 PRD 和设计中的 Build 前修订。默认先做转写台 R1。S1/S2 的本地内核有各自的验收出口，可独立推进。
- [ ] 核对 `git status`、当前 Trellis 指针及任务状态。评审对象或设计仍有未提交工作时先归入正确的变更，避免混入无关内容。
- [ ] 确认用开发版和临时数据目录。既有听伴日常版、真实库及 LLM Wiki 安装目录与项目资料遵守 [双版本约束](../../spec/two-editions.md)。
- [ ] S3 启动前，转写台完成 R1–R3 的真实路径验收，尾段进入已保存会话，口述出处能回到原段。以 [转写台执行计划](../11-18-read-aloud-companion/implement.md) 的 R-AC1–R-AC4 为准。

## 切片与独立验收

| 切片 | 文件与实施范围 | 验收入口与回退 |
|---|---|---|
| S1 可靠存储 | `src/global.d.ts`、`electron/services/ai/memory-store.ts`、`electron/utils/atomicWrite.ts`。按设计 §2.3 实现双层文件、路径身份、提交记录、健康恢复与迁移预检原语。 | `npm run test:one -- tests/memoryStore.test.ts`。目标为未来版本、`Global`/历史 ID 别名、健康备份连续两写、A→B→A 的持久化记录、两个部分成功方向、迁移目标原字节、并发清理。回退时保留存储数据。 |
| S2 领域内核 | `electron/services/ai/consolidation.ts`、`electron/utils/quoteText.ts`、`electron/services/transcript-analysis.ts` 中需复用的 quote 规范化。实现五动作、冲突优先级、目标快照、证据和 CASCADE，以及用户写入领域规则。 | `npm run test:one -- tests/consolidation.test.ts` 及 `npm run test:one -- tests/transcriptAnalysis.test.ts`。覆盖否定和转述、整合期间人工改状态、同范围限制、合并成环返回冲突。回退无需改已有文本。 |
| S3 真实停录接线 | `electron/services/ai/memory-injection.ts`、`electron/services/transcript-analysis.ts`、`electron/ipc/transcriptHandlers.ts`、`electron/main.ts`、`electron/preload.ts`、`src/global.d.ts`，在设置存储读开关。联调四种参数及独立记忆事件。 | `npm run test:one -- tests/memoryInjection.test.ts`、`npm run test:one -- tests/transcriptMemoryIntegration.test.ts`、`npm run typecheck`。真实 prompt 三轮，分别测跳过、强制、用户重试部分成功、主分析落盘与空记忆一致。回退可先关闭记忆或移除装配。 |
| S4 只读面板与证据 | `electron/ipc/transcriptMemoryHandlers.ts`、`electron/preload.ts`、`src/global.d.ts`、`src/components/reader/TranscriptMemoryPanel.tsx`、`AiReaderView.tsx`、`TranscriptPanel.tsx`、`src/App.tsx`。复用 R2 活动／查看分离和 R3 双出处。 | `npm run test:one -- tests/memoryIpc.test.ts`、`npm run typecheck`。开发版测书级／全局、跨书跳段、漂移退到章、历史会话没有覆盖活动会话，并从部分失败反馈重试。 |
| S5 人工写操作 | S4 IPC、preload、共享类型和记忆面板补编辑、改状态、删除、合并。 | 重跑 MemoryStore、consolidation、IPC 和 typecheck。开发版编辑后重开确认持久化，删除测试验证 predecessor 重接，合并环保持原样。关闭写入口即可退回只读。 |
| S6 生命周期与串联 | `electron/ipc/fileHandlers.ts` 接迁移预检和删书，`src/stores/bookStore.ts`、`src/components/bookshelf/useShelfBookOps.ts` 去双删，`src/components/settings/AsrSettingsPanel.tsx` 接开关与费用说明。 | 跑 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`。开发版验收三轮和失败场景：坏文件、未来版本、目标迁移冲突、删书后的迟到整合、设置保留。每片独立提交，逆序回退并保留数据备份。 |

## Wiki 并行准备

用户正在 `D:\game11\LLM Wiki` 的应用里配置，实际阅读项目根目录等应用选定后回填 [Wiki 联动方案](../../spec/wiki-companion-integration.md)。配置与手工试用可并行。记忆 Build 握有的外部接口仅是可核查的 claim／章／段标识，按章导出、Wiki 查询、回链与快照留在后续联动范围。

## 执行记录（2026-11-20）

| 切片 | 状态 | 提交 | 验证 |
|---|---|---|---|
| 前置：转写台 R1–R3 | 完成 | `5021084` / `ac7f9f4` / `357b00e` | 尾段等待、本书历史回听、双出处；`transcriptAnalysis` 12 例、`transcriptMarkdown` 5 例 |
| S1 可靠存储 | 完成（前序会话） | `d0bd039` | `memoryStore` 27 例 |
| S2 领域内核 | 完成（前序会话） | `50baa50` | `consolidation` 五动作/级联/快照校验全绿 |
| S3 停录接线 | 完成 | `7c947fa` + `ef7a125` | `memoryInjection` 7 例、`transcriptMemoryIntegration` 11 例；四态入口 + 独立事件 + 开关 |
| S4 只读面板 | 完成 | `ce3a08c` | `memoryIpc` 7 例；第三 Tab、书级/跨书、证据跳段与回听 |
| S5 人工写操作 | 完成 | `b64de2d` | `memoryIpc` 扩到 14 例；编辑/状态/删除/合并 |
| S6 生命周期 | 完成 | `6f50302` | typecheck / lint / `npm test` 110 类 / build 全绿 |

**审查修正**：S3 首版用 `{consolidate, forceMemory}` 偏离设计，已改回四态 `memoryConsolidation` + 独立 `transcript:memoryResult` 事件 + `memoryEnabled` 开关；面板补每章 4 条上限、理解缺口分组、换书重置作用域、前驱展开；整合前检查书是否仍存在，避免删书后迟到整合重建文件。

**未完成（需用户参与）**：开发版真实三轮口述（AC3）、真机麦克风与真实 ASR 上传/分析质量验收。开关默认关闭，需手动在设置打开。

## 本轮全链路评审与修复（2026-11-20）

详见 [实现评审](implementation-review.md)。用户确认沿用原任务，保持 M2 与 in_progress。

- `51f043a` 修复幂等补跑、当前轮意图查询、证据漂移、删书迟到写入、主分析与记忆异常隔离。
- `112f2c0` 补真正的历史音频回放、来源章定位、跨书聚焦、历史会话操作绑定、状态/章节/演进视图，并修复异步停录尾段。
- `a92e262` 删书落盘失败保留条目，关联清理告警传回书架。
- `73fac67` 修复改音频策略清掉记忆开关，以及阅读页开关状态不实时同步。
- `12ff1cd` 全部被拒的动作不记完成，朗读原文按推断证据计算置信度。
- 门禁全部通过，`npm test` 112 文件、typecheck、lint、build。新增 Electron/React 界面生命周期 9 项。
- 独立测试数据走真实构建入口，书架 → 选章 → 阅读 → 记忆 → 原口述段 → 磁盘音频回放通过，渲染层 0 error。音频为生成的测试 WAV，并静音播放。
- 部分成功补跑、未来版本单侧失败、模型响应无效、写入异常和模型等待中删书均有回归用例。
