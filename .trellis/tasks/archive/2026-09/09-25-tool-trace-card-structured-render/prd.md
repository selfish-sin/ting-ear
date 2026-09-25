# 工具痕迹卡展开改结构化渲染

## Goal

用户反馈（2026-09-25，附截图）：联网搜索工具卡展开后是「如何调用」**黑底 JSON** + 「返回结果」**一坨 JSON**
（`{"count":5,"results":[{"cite":"W1",...}]}`），既看不清是哪 5 条，也不好看。

## Background

- `ToolTraceCard` 展开区把 `trace.arguments` / `trace.result` 原样 `prettyBlock` 成 JSON `<pre>`；
  「如何调用」用 `bg-gray-950` 黑底块，视觉突兀。
- `EvidencePanel` 已通过 `renderHits` 给 web/学术/书内提供结构化列表，但它渲染在裸 JSON **之后**，
  首屏看到的是 JSON，列表要往下滚才可见。

## Requirements

- **R1 参数区**：扁平标量参数（如 `{"query":"…"}`，≤6 键且值为 string/number/boolean）渲染为**键值行**
  （浅底 `dl`，键灰值深），不再黑底大块 JSON；含嵌套/数组/过多键时回退 `pre`（改浅底）。
- **R2 结果区**：存在结构化命中渲染时（联网/学术编号列表、书内片段列表）→ 显示「命中内容」+ 列表；
  裸 JSON 收进「查看原始返回」按钮，**默认不渲染**（仅排查时展开，SSR 也不输出，避免裸 JSON 霸屏）。
- **R3 兜底**：无结构化渲染时（MCP / 未知工具 / `ChatMessages` 时间线工具步）保留「返回结果」文本块，
  样式由黑底改浅底（深色模式 `dark:bg-black/30`）。
- **R4 行为不变**：成功且已结束默认收起、调用中/失败默认展开；头部一行摘要（序号/图标/中文名/状态/耗时）保持。

## Acceptance Criteria

- [x] 展开的 `web_search` 卡片渲染「命中内容」+ 列表；HTML **不含** `"count"`（裸 JSON 未渲染）。
- [x] 扁平参数渲染为键值行（断言参数值 `Deleuze empiricism` 出现）。
- [x] 既有断言不回归：成功卡无「如何调用」、失败卡有「如何调用」、默认收起无「返回结果」、chips 行为不变。
- [x] `npm run typecheck` / `lint` / `npm test`（71 文件 0 失败）/ `npm run build` 全绿。

## 不做项

- 不改 `EvidencePanel` 的 chips 摘要胶囊（对话里本就是胶囊，符合既有约定）。
- 不改工具痕迹数据结构与 IPC（无契约变化）。
- 不改「成功默认收起」策略（不主动展开用户没点的卡片）。
- 不做 JSON 语法高亮（避免新增依赖；结构化列表已解决可读性）。

## 风险与回滚

- 纯展示层改动，单文件 `ToolTraceCard.tsx` 可 revert；测试文件同步回退。
- 参数区由 `pre` 改 `dl` 后极端长参数值会换行（`break-words`），不截断内容，无信息损失。
