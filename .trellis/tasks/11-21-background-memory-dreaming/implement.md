# 实现计划 · 伴读记忆后台化与 Dream

> 对应 [design.md](design.md)。每切片完成即 commit，禁止攒批。全部改动只在开发版验证。

## S1 契约与设置

- `src/global.d.ts`：新增 `DreamQueueItem`、`DreamRunRecord`、`DreamStatus`；`AppSettings.transcript` 增加阈值/调度字段；preload 增加 `memoryDreamStatus/Run/Cancel/onChanged`。
- `electron/services/settings-service.ts`：补默认值（1000/3/10/'03:00'/60/5）。
- 空实现：`electron/ipc/memoryDreamHandlers.ts` 注册通道，返回 `enabled/queueCount` 等基础状态。
- 测试：新增 `tests/memoryDreamContract.test.ts`（默认值、深合并、通道存在）。
- 验证：`npm run typecheck` → `npm run test:one -- tests/memoryDreamContract.test.ts`。
- Commit：`feat(memory): 增加做梦整合的配置与 IPC 契约`

## S2 队列存储

- 新增 `electron/services/ai/memory-dream-queue.ts`：`enqueue/list/updateStatus/removeBook/prune`，原子写 + `.bak` + 损坏隔离 + `schemaVersion` 只读。
- 幂等键 `bookId+sessionId+inputFingerprint`；`done` 保留 200 条。
- 测试：`tests/memoryDreamQueue.test.ts`（并发 enqueue、重复幂等、裁剪、损坏恢复、未来版本）。
- 验证：`npm run test:one -- tests/memoryDreamQueue.test.ts`。
- Commit：`feat(memory): 增加做梦待整理队列存储`

## S3 停录入队

- `electron/services/transcript-analysis.ts`：分析 `done` 后不再 `consolidateAndReport`；改为计算评论/提问有效字数与段数，调用 `dreamQueue.enqueue`；`force/retry` 仍保留手动整合入口（供设置页立即整理复用）。
- 注意：主分析失败/取消不入队。
- 测试：修改 `tests/transcriptMemoryIntegration.test.ts`，断言停录后 0 次 `callConsolidationText`、队列新增一条；force 路径仍可整合。
- 验证：`npm run test:one -- tests/transcriptMemoryIntegration.test.ts`。
- Commit：`refactor(memory): 停录只入队，不再即时整合`

## S4 调度器

- 新增 `electron/services/ai/memory-dream-scheduler.ts`：tick、五种触发、busy 注入、退避、取消、状态事件。
- `electron/main.ts`：构造 scheduler 并 `start()`；退出时 `stop()`；注入 `isBusy`（录音/分析/导出进行中）。
- 测试：`tests/memoryDreamScheduler.test.ts`（假时钟：阈值/启动/空闲/每日/手动、并发、退避）。
- 验证：`npm run test:one -- tests/memoryDreamScheduler.test.ts`。
- Commit：`feat(memory): 增加做梦调度器`

## S5 Light + REM

- 新增 `electron/services/ai/memory-dream.ts`：`runLight`（0 模型）与 `runRem`（1 次 aux，预算 8k）。
- 从 `consolidation.ts` 导出 `buildDiscoveryBlock` 复用。
- 写 `dreams.json`（新增 `memory-dream-store.ts`，原子写）。
- 测试：`tests/memoryDreamPhases.test.ts`（暂存去重、低于阈值保留、REM 失败不阻断、日记字段）。
- 验证：`npm run test:one -- tests/memoryDreamPhases.test.ts`。
- Commit：`feat(memory): 做梦 Light/REM 阶段`

## S6 Deep

- 复用 `runConsolidation` + `applyConsolidationPlan`；新增提升门槛过滤（user_stated 直通；model_inferred 需证据 ≥2 或 confidence ≥0.5）。
- 单次上限 `dreamMaxSessionsPerRun`；单侧成功保留；队列项仅在两侧完成时 `done`。
- 删书/取消/写盘失败路径；`bookExists` 在 mutation 内复查。
- 测试：扩充 `memoryDreamPhases.test.ts`（门槛、预算、部分成功、取消、删书）。
- 验证：`npm run test:one -- tests/memoryDreamPhases.test.ts`。
- Commit：`feat(memory): 做梦 Deep 阶段与提升门槛`

## S7 每日全库维护

- `memory-dream-maintenance.ts`：重复 claim、低置信长期未复核 → `needs_review`；不删除、不改 `userEdited` 文本；逐文件 mutation。
- 测试：`tests/memoryDreamMaintenance.test.ts`。
- 验证：`npm run test:one -- tests/memoryDreamMaintenance.test.ts`。
- Commit：`feat(memory): 每日全库记忆维护`

## S8 UI 收口（事后修正）

- 保留 `TranscriptMemoryPanel.tsx`、转写台「伴读记忆」Tab、`transcript:memory:*` 管理写接口与 `memoryIpc.test.ts`。
- 本书 scope：编辑/删除/改状态/合并 +「问这些/问这条」；跨书 scope 更名「跨书 · Dream」，只读浏览为主，不显示追问入口。
- `AiReaderView` 保留强制整合/补记忆/重试与 [K] 回跳；`TranscriptPanel` 保留补记忆入口。
- 新增 `src/components/settings/MemorySettingsPage.tsx` 并挂到设置左导航「记忆」：总开关、状态总览、阈值/节律、跨书开关、待整理队列（移出/清空/重试失败）、运行记录、跨书洞见（解决/删除/清空）、立即整理/取消；`AsrSettingsPanel` 移除记忆卡片；`settingsStore` 同步。
- 验证：`npm run typecheck` → `npm run lint` → `npm test`。
- Commit：`fix(memory): 恢复记忆管理页与书内追问，跨书改为浏览为主`

## S9 跨书阶段

- 新增 `electron/services/ai/memory-dream-cross-book.ts`：`buildCrossBookMaterials`、`parseCrossBookInsights`、`applyCrossBookInsights`。
- `MemoryDreamRunner` Deep 后调用 `runCrossBook`：≥2 本书、最多 6 本；每本只给总览；1 次模型；洞见引用 ≥2 本书真实 claim；证据复制来源；写 `global.json`。
- `DreamRunRecord.crossBook` 记录写入条数；`main.ts` 注入 `memoryStore` 与 `loadBook`。
- 测试：扩充 `tests/memoryDreamRun.test.ts`（总览输入、≥2 本校验、global 写入/去重、runner 端到端）。
- 验证：`npm run test:one -- tests/memoryDreamRun.test.ts`。
- 补充：跨书参选书从已有书记忆补足；≥2 本有 claim 才调用；手动空队列也跑跨书；书名/章数走轻量索引；
  近义洞见 supersede 旧条、global 上限 60；删书剪枝 global 证据；Light 去重结果直接用于 Deep。
- Commit：`feat(memory): 增加跨书做梦整合阶段`

## S10 串联验证与文档

- 开发版真实路径：开记忆 → 停录 3 次（含一次低字数）→ 观察队列与状态卡 → 触发阈值 Dream → 检查 `memory/*.json`、`dreams.json`、日志与注入。
- 模拟：模型失败、写盘失败、运行中删书、取消、未来 schema。
- 回写 `.trellis/spec/memory-layer.md` 与 `CONTEXT.md`（文件索引/数据目录/触发机制）。
- 验证：`npm run typecheck` → `npm run lint` → `npm test` → `npm run build`。
- Commit：`docs(memory): 回写后台做梦规格与索引`

## 完成定义

- 全部验收标准满足；门禁绿；开发版亲测通过；队列/日记/记忆文件无占位与假数据；用户验收后才归档。
