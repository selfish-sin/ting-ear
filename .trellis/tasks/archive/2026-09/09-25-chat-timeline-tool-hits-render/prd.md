# 聊天时间线工具卡补上结构化命中列表

## Goal

用户反馈（2026-09-25，附截图）：工具卡展开后「如何调用」下面还是「返回结果」一坨裸 JSON，
**没有命中列表**；参数键值行已生效（说明上轮改动已上线）。用户诉求：
"我想要的就是命中几条，下面排几行，能看到摘要，不看原始返回"。

## 根因（已取证）

上一轮把结构化命中列表加在 `EvidencePanel` 的 `renderHits`，但**聊天区的工具卡根本不走那条路径**：

```
聊天消息区（生产路径）: ChatMessages → hydrateTurnSteps → TimelineStep → ToolTraceCard   ← 没传任何来源
EvidencePanel          : 只以 variant="chips" 使用（只渲染计数胶囊，不含工具卡）
```

即 `EvidencePanel` 的 card 分支（含 renderHits 那一大段）在聊天区**从未执行**；
`ToolTraceCard` 拿不到 `webSources`/`sources`，只能回退渲染 `trace.result` 裸 JSON。

**测试盲区**：`tests/ragComponents.test.ts` 直接 render `EvidencePanel` 做断言 → 全绿，
但生产路径没被覆盖（`npm test` 71 文件 0 失败仍然漏掉了这个 bug）。

## Requirements

- **R1 单点来源列表**：新增 `src/components/ai/SourceLists.tsx`
  （`WebSourceList` / `BookSourceList` / `isAcademicWebSourceRef`），
  `ToolTraceCard` 与 `EvidencePanel` 共用，禁止再各写一套。
- **R2 ToolTraceCard 自带命中渲染**：新增 `bookSources` / `webSources` / `onNavigateSource` props，
  按 `toolKind(trace.name)` 内联渲染（web→编号列表、academic→学术列表、book/nmem→书内列表）；
  只有拿不到结构化命中时（MCP / 未知工具）才回退成文本结果。
- **R3 去掉裸 JSON 入口**：用户明确"不看原始返回"，删除「查看原始返回」按钮与裸 JSON 渲染。
- **R4 真实路径接线**：`ChatMessages` 的 `TimelineStep` 给 `ToolTraceCard` 传
  `bookSources={message.sources}` / `webSources={message.webSources}` / `onNavigateSource`。
- **R5 布局紧凑**：`ChatMessages` 滚动容器顶部留白 `py-4`→`pt-3`（工具卡上方"空的一段"），
  `TurnNav` 行 `py-1.5`→`py-1`。
- **R6 补真实路径测试**：`tests/ragComponents.test.ts` 新增 **ChatMessages 时间线路径**断言
  （命中列表出现、不含 `"count"`、不含「原始返回」），并在 `.trellis/spec/ai-sidebar.md`
  写入"组件测试必须渲染真实路径"的规范。

## Acceptance Criteria

- [x] 单测：`ChatMessages` 渲染带 `webSources` + `web_search` trace 的助手消息 →
      出现「命中内容」与条目标题/摘要，**不含** `"count"`、不含「原始返回」。
- [x] 单测：`EvidencePanel`（card）路径同样渲染列表且无裸 JSON（既有断言更新后保持）。
- [x] 工具卡根元素由 `<li>` 改 `<div>`（不再在 `<div>` 容器里塞列表项），`EvidencePanel` 外层改 `<div>`。
- [x] `npm run typecheck` / `lint`（0 warning）/ `npm test`（71 文件 0 失败）/ `npm run build` 全绿。
- [ ] 真机：展开联网搜索卡 → 「如何调用」键值行 + 「命中内容」5 条列表，无裸 JSON（待用户验收）。

## 不做项

- 不做 JSON 语法高亮 / 可折叠树（不加依赖）。
- 不改工具痕迹数据结构与 IPC（无契约变化）。
- 不改「成功默认收起 / 调用中·失败默认展开」策略。
- 不删 `EvidencePanel` 的 card 分支（虽然聊天区不用它，但变体仍被测试与潜在调用方引用）。

## 风险与回滚

- 纯展示层，单文件可 revert；`SourceLists.tsx` 为新增文件，删除即回滚。
- `ToolTraceCard` 根元素 `li`→`div`：语义变化（不再依赖 `<ol>` 父级），无样式副作用
  （列表样式由 Tailwind preflight reset，两处父容器同步改为 `<div>`）。
- `ChatMessages` 顶部留白减少 4px：纯视觉微调，若用户偏好原间距可单行回滚。
