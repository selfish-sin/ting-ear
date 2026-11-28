# 学习足迹：7 日柱状图 + 后台记忆联动

## Goal

把外部项目「哲启明思」的近 7 日阅读/听书趋势图接进听伴历史页，并在同一视图里显示后台 Dream 每天替用户整理了什么，让忙碌时自动运行的记忆机制可见。

## Requirements

1. 在 `src/components/HistoryView.tsx` 的统计区加近 7 日柱状图：每天一根柱，柱高按当天听书分钟数（数据取 `getWeeklyStats()`），标注日期与分钟；沿用项目 UI token，不硬编码色阶。
2. 同一 7 日视图叠加记忆足迹：进入页面时调用一次 `window.api.memoryDreamStatus()`，把 `recentRuns` 按 `startedAt` 本地日期归到对应天，展示当天是否有整理、整合 claim 数（`applied`）与跨书洞见数（`crossBook`）。
3. 记忆读取失败/关闭时只显示"后台记忆未启用/暂无足迹"，不影响历史页其余功能；禁止吞错到无提示（用可见文案或控制台日志）。
4. 不新增 IPC、不改数据模型、不改 Dream 调度器；只改渲染层。
5. 只改开发版源码，不动日常版与用户书籍/记忆数据。

## Acceptance Criteria

- [x] `npm run typecheck`、`npm run lint`、`npm run build` 通过（2026-11-28 实跑）。
- [ ] 有听书历史时，历史页顶部显示近 7 日柱状图，日期与分钟数正确（本地时区）。（**待用户亲测**，代码层已核对 `getWeeklyStats()` 与 `toDateString()` 本地日期匹配）
- [ ] 开启后台记忆且有 Dream 运行记录时，对应日期显示整理足迹（条数/跨书）；关闭或读取失败时显示可见提示而非空白。（**待用户亲测**，代码层已核对失败/未启用文案与 `recentRuns` 归天）
- [x] 历史页原有筛选、分组、继续听、删除、清空行为不变（diff 为纯新增，独立检查确认未改动）。

## Notes

- 业务代码已提交：`feat(history): 历史页加入近7日足迹与后台记忆整理联动视图`（3546f88）。
- 独立检查（trellis-check）：7 项重点全通过，禁改文件按 `git hash-object` 比对与 HEAD 字节一致。
- 验收方法：`npm run dev` → 侧栏「历史」→ 看统计区下方 7 根柱（日期/分钟），每柱下方看"整理 N 条 · 跨书 M"或"无足迹"；关闭后台记忆或制造读取失败时看可见提示。

- M0 轻量任务：跨渲染层两处但方案清晰、零契约变化。
- 参考：外部项目 `NotesHubView.tsx` 的 `last7Days` 与 `maxDayMin`。
- 现有落点：`src/stores/historyStore.ts:73` `getWeeklyStats()`、`src/components/HistoryView.tsx:142-195` 统计工具条、`src/global.d.ts:420-434` `DreamStatus`、`electron/preload.ts:230` `memoryDreamStatus`。
- 用户强调：记忆功能是核心设计，新功能要与现有机制联动，不要孤立堆功能；用户忙，Dream 后台自动运行，本视图负责让它可见。
