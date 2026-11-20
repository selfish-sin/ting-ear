# PRD · 伴读记忆后台化与做梦整合

来源：2026-11-21 对话（转写台不再呈现记忆、停录被动限流、做梦功能调研）。
参考设计：OpenClaw memory-core `Dreaming`（Light→REM→Deep、调度、安全门限）、Memobase（缓冲异步）、LangMem（后台整合）、Graphiti（失效不删除）。

## 目标

把伴读记忆从「每次停录立即调用辅助模型」改为「停录只入队、后台隐秘做梦」，同时保留每本书的记忆管理页。

- 停录只入队，后台做梦，阅读流程不被打断；转写台不呈现做梦过程。
- 三层结构：**每本书的记忆（可编辑可追问）→ 跨书 Dream 洞见（只读浏览、可被引用）→ 设置页只读运行状态**。
- 三阶段 Dream：**Light（确定性暂存，不写）→ REM（主题反思，不写长期记忆）→ Deep（阈值门控后落地本书记忆）→ 跨书（≥2 本书时整合总览）**。
- 触发：待整理量达阈值、启动/空闲补跑、每日全库维护、设置页手动。
- 跨书不做专门追问入口；洞见主要供观看了解，但会进入记忆注入并可被 [K] 引用。

## 需求

| 编号 | 需求 |
|---|---|
| R1 | 保留转写台「伴读记忆」Tab 与 `TranscriptMemoryPanel`：本书 scope 可编辑/删除/改状态/合并/追问；跨书 scope 只读浏览，不显示追问入口；阅读页保留强制整合/补记忆/重试与 [K] 回跳 |
| R2 | 停录分析完成只写入待整理队列（`memory/dream-queue.json`），不调用辅助模型；幂等键 `bookId + sessionId + inputFingerprint` |
| R3 | 队列累计有效字数 ≥ `memoryMinChars`（默认 1000）或待整理条数 ≥ `memoryMinSegments`（默认 3）才启动 Deep；门槛可配 |
| R4 | 调度器：启动后 60s、系统空闲 ≥10 分钟、每日 03:00（可配）检查；同一时刻只允许一个 Dream 运行；支持取消与失败退避 |
| R5 | Light：确定性扫描队列与近期会话，去重、暂存候选与信号；不写 `memory/*.json` |
| R6 | REM：一次辅助模型调用生成主题/矛盾/反复出现的反思，写入 `memory/dreams.json` 日记；不写 claim |
| R7 | Deep：逐会话复用现有整合管线（`runConsolidation` / `applyConsolidationPlan`）落地；单次最多 5 个会话；提升门槛：`user_stated` 直通，`model_inferred` 至少 2 条原始证据（不足则过滤并计数）；单会话最多自动重试 3 次 |
| R8 | 每日全库维护（确定性、无模型）：重复 claim 标记、长期未复核低置信 → `needs_review`；证据漂移沿用分析时的懒标记；永不物理删除、不改 `userEdited` 文本 |
| R9 | 设置页新增只读状态卡：上次运行时间/触发原因/处理·跳过·失败数/待整理数/下次运行/最后错误 + 「立即整理」；不展示条目列表 |
| R10 | 数据安全：队列与日记原子写 + `.bak`、损坏隔离；删书同步清理队列；Dream 运行中删书丢弃该书结果；未来 schema 只读 |
| R11 | 跨书 Dream：≥2 本书参与时，每本只给「书名/章节 + 会话综述 + 书的记忆」总览（不塞正文），1 次模型生成跨书洞见；洞见必须引用 ≥2 本书真实 claim，最多 5 条 |
| R12 | 跨书洞见写 `memory/global.json`（`bookId:null`、`origin=model_inferred`），证据复制来源 claim，保证 [K] 可回溯；按文本去重，不改已有条目 |

## 验收标准

1. 停录分析完成后辅助模型记忆调用为 0（mock 断言）；队列出现一条 pending；转写台「伴读记忆」Tab 可打开，跨书 scope 不显示追问入口。
2. 队列累计达到 1000 字或 3 段后，调度 tick 自动启动 Dream；状态卡显示触发原因与 `Light → REM → Deep` 进度。
3. 应用启动 60s 后且系统空闲 ≥10 分钟、队列非空时补跑；连续 tick 不产生并发运行。
4. 每日 03:00 全库维护：重复 claim 被标记不删除、低置信/长期未复核标 `needs_review`；证据漂移沿用分析时懒标记；`userEdited` 文本逐字不变。
5. 单次运行预算生效：Light 0 次模型调用、REM 1 次、Deep ≤5 个会话；每次运行在 `dreams.json` 与日志中记录调用次数、prompt 字符数与结果。
6. 失败与取消可见：模型失败、写盘失败、队列损坏、删书竞态都有可操作错误；队列数据不丢失，重试幂等。
7. 设置页配置（阈值、空闲分钟、每日时间、总开关）保存后即时生效；关闭总开关后调度器不再运行，保留数据。
8. `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全绿；新增队列、调度判定、三阶段预算、全库维护测试；开发版真实路径亲测至少一轮 Dream。
9. 回归：记忆注入行为与现规格一致；首次启用时可对历史未整合会话做有上限回填。

## 不做项

- 不引入向量库、外部记忆服务或第三方 SDK。
- 跨书洞见不做专门的追问流程/按钮；只保证可浏览、可被回答引用。
- 不做跨设备同步、云端梦库、自动改写人工稿。
- 不改日常版打包与数据目录。

## 影响范围

- 新增：`electron/services/ai/memory-dream-queue.ts`、`memory-dream-scheduler.ts`、`memory-dream-runner.ts`、`memory-dream-maintenance.ts`、`memory-dream-cross-book.ts`、`electron/ipc/memoryDreamHandlers.ts`
- 修改：`electron/services/transcript-analysis.ts`、`electron/services/ai/memory-store.ts`、`electron/main.ts`、`electron/preload.ts`、`src/global.d.ts`
- 保留：`src/components/reader/TranscriptMemoryPanel.tsx`、`AiReaderView` / `TranscriptPanel` 的书内追问接线（跨书 scope 只读）
- 修改：`src/components/settings/AsrSettingsPanel.tsx`、设置默认值
- 测试：`memoryIpc.test.ts`、`transcriptUi.test.ts`、`memoryDreamRun.test.ts`（含跨书）

## 风险与回滚

- **错误洞见**：跨书洞见不物理删、不改已有 claim；可按文本去重，错误项由用户在跨书 tab 手动删除。本书记忆仍可完整人工纠正。
- **后台成本**：由预算、空闲/每日触发与调用日志控制；关闭 `dreamEnabled` 即完全停止。
- **调度冲突**：只在系统空闲或固定时间跑；录音/分析中不启动；同一时刻单运行。
- **数据竞态**：复用 MemoryStore 串行队列；删书检查放在 mutation 内。
- **回滚**：按切片 commit；调度器可通过设置关闭；不改动已有记忆文件格式。
