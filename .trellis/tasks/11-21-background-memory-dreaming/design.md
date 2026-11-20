# 设计 · 伴读记忆后台化与 Dream

停录只入队，主进程后台做梦；转写台保留记忆管理页（书内可问、跨书只读浏览），设置页只读状态。

## 架构

- `TranscriptAnalysisService` 分析完成后只写 `memory/dream-queue.json`，不调用辅助模型。
- `MemoryDreamScheduler` 每 60s tick 判定触发；`MemoryDreamRunner` 跑 Light→REM→Deep→跨书；复用 `MemoryStore`、`runConsolidation`、`applyConsolidationPlan`。
- 跨书阶段独立在 `memory-dream-cross-book.ts`：≥2 本书时把「书名/章节 + 会话综述 + 书的记忆」整合成 global claim。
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
- **跨书（≥2 本书时 1 次 aux）**：每本只给书名/章节/最近会话综述/≤16 条有证据 claim，不塞正文；书名/章数走轻量索引。
  参选书=本轮新整合优先 + 已有书记忆；至少 2 本有 claim 才调用；手动空队列也执行。模型输出的洞见必须引用 ≥2 本书真实 claim id，
  最多 5 条；证据复制来源 claim 后写 `global.json`（`bookId:null`，`origin=model_inferred`）。精确重复跳过，近义旧条目标 `superseded`，
  活跃非人工条目上限 60。跨书洞见主要供浏览，不做专门追问入口，但会进入记忆注入并被 [K] 引用。
- **每日全库维护（0 次模型）**：重复 claim 保留最早、其余 `needs_review`；低置信且 60 天未更新标 `needs_review`；永不物理删、不改 `userEdited`。

## IPC 与 UI

- `memory:dream:status/run/cancel/changed`；保留 `transcript:memory:get/update/delete/changeStatus/merge` 管理写接口。
- 保留 `TranscriptMemoryPanel` 与转写台「伴读记忆」Tab：本书 scope 可编辑、可「问这些/问这条」；跨书 scope（「跨书 · Dream」）只读浏览为主，不显示追问入口，但条目可被 [K] 引用。
- `AiReaderView` 保留强制整合/补记忆/重试与 [K] 回跳；设置新增独立「记忆」页：状态总览、开关、阈值/节律、最近运行、跨书洞见预览，以及「立即整理/取消」。

## 切片

S1 契约/设置 → S2 队列 → S3 停录入队 → S4 调度 → S5 Light/REM → S6 Deep → S7 全库维护 → S8 UI 收口（事后修正：恢复管理页与书内追问）→ S9 跨书阶段 → S10 验证与文档。逐片 commit。

## 风险

失去人工纠错（靠门槛/日志/状态兜底）；后台成本（预算+日志）；竞态（MemoryStore 串行 + mutation 内查书）；回滚（关开关或回退切片，记忆 schema 不变）。
