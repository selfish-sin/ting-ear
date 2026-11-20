# 设计 · 伴读记忆后台化与 Dream

停录只入队，主进程后台做梦；转写台零入口，设置页只读。

## 架构

- `TranscriptAnalysisService` 分析完成后只写 `memory/dream-queue.json`，不调用辅助模型。
- `MemoryDreamScheduler` 每 60s tick 判定触发；`MemoryDreamRunner` 跑 Light→REM→Deep；复用 `MemoryStore`、`runConsolidation`、`applyConsolidationPlan`。
- 渲染层只通过 `memory:dream:status` 读状态，`memory:dream:run/cancel` 手动控制。

## 数据

- 队列项：`bookId, sessionId, inputFingerprint, chars, segments, chapterKeys, createdAt, attempts, status(pending/running/failed/done)`；幂等键为前三者；原子写 + `.bak` + 损坏隔离，done 保留 200 条。
- `memory/dreams.json`：最近 30 次运行（trigger、phase、scanned/staged/consolidated/applied/skipped/failed、modelCalls、promptChars、themes、error）与 `lastDailyAt`。
- 设置新增：`memoryMinChars=1000`、`memoryMinSegments=3`、`dreamIdleMinutes=10`、`dreamDailyAt='03:00'`、`dreamStartupDelaySec=60`、`dreamMaxSessionsPerRun=5`；沿用 `memoryEnabled`。

## 触发

满足任一，且非运行中、非录音/分析中：①阈值：队列累计字数或条数达标；②启动：启动 60s 后且距上次运行 ≥6h；③空闲：系统空闲 ≥10 分钟；④每日：到点且当天未做全库维护；⑤手动：设置页。失败退避 30 分钟；单实例；AbortController 在阶段边界取消。

## 三阶段

- **Light（0 次模型）**：取队列前 20 项去重，过滤未达阈值项，暂存候选，不写记忆。
- **REM（1 次 aux）**：取最近 ≤8 个会话，复用 `buildDiscoveryBlock`，8k 字符预算，输出主题/矛盾/反复项，仅写 `dreams.json`。
- **Deep（≤5 次 aux）**：逐会话复用现有整合；新增门槛：`user_stated` 直通，`model_inferred` 至少 2 条原始证据（不足则过滤并计入 `gated`）；单会话最多自动重试 3 次；两侧完成才把队列项标 done，否则 failed 重试；删书在 mutation 内复查。
- **每日全库维护（0 次模型）**：重复 claim 保留最早、其余 `needs_review`；低置信且 60 天未更新标 `needs_review`；永不物理删、不改 `userEdited`。

## IPC 与 UI

- `memory:dream:status/run/cancel/changed`；下线 `transcript:memory:*` 写接口。
- 删除 `TranscriptMemoryPanel`；`AiReaderView` 去记忆 Tab/强制整合/重试；`TranscriptPanel` 去补记忆入口；设置页只留开关、阈值、调度、只读状态与「立即整理」。

## 切片

S1 契约/设置 → S2 队列 → S3 停录入队 → S4 调度 → S5 Light/REM → S6 Deep → S7 全库维护 → S8 UI 收口 → S9 验证与文档。逐片 commit。

## 风险

失去人工纠错（靠门槛/日志/状态兜底）；后台成本（预算+日志）；竞态（MemoryStore 串行 + mutation 内查书）；回滚（关开关或回退切片，记忆 schema 不变）。
