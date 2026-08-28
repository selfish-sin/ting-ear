# global-chat-book-scope

## Goal

全库对话获得**书粒度的范围控制与透明度**：① 手动指定书（会话级持久）② 检索自动按书聚焦 ③ 覆盖面诚实可见。用户核心诉求：「能指定书」「自动选取相关书籍」「700 多本太多」「覆盖要可见」。

## Background（基础架构盘点结论，2026-08-28 实测）

- 全库检索 = nmem 全局 ‖ 本地向量库逐库 topK → RRF 融合 → 仅 top ~5-10 片段注入模型（块级自动选书已存在，模型从不整读任何书）。
- 实测覆盖：书架 269 本；nmem 听伴书源 258 本（96%，标签 `[bookId=..]`）；本地向量库仅 6 本（离线兜底）；≈11 本不可检索。
- 「700 多」= nmem 源面板 778 源（含 ~520 非听伴文件），非书架书数。
- 账本 266 条全陈旧 `indexing`、对账缓存全 `unknown` → 覆盖在 UI 上不可见。
- **用户声明：部分书是故意不同步的——覆盖显示只做中性告知，绝不催同步/不做一键全量补齐。**

## Requirements

- **R1 指定书（会话级持久）**：对话页输入区可选书（可搜索选择器，269 本需搜索）；选中的书 chips 展示、可单个移除/整体清除；随**会话**持久（切走再回来保留），头部「指定 N 本」标识；发送时 payload 带 `bookIds`，检索只在这几本书内进行。指定了未入库的书 → 中性小字提示「未入库，暂检索不到」。
- **R2 书架入口**：书架右键（单本）+ 批量栏（多选）→「到对话中询问」→ 切到对话页并设置当前全库会话的指定书。
- **R3 自动选书按书聚焦**：`retrieveGlobal` 融合后按书聚合，证据只保留最相关前 K 本（默认 6；指定书时只过滤不聚焦——用户已手动圈定）。
- **R4 本轮涉及书透明**：回答下方小字「本轮涉及 N 本：书A、书B…」（从消息 sources 派生，零 IPC）。
- **R5 覆盖透明（中性）**：对话页显示「可检索 N/M 本」（账本已同步书数 ∪ 本地向量库数），复用 `kb:overview`，打开页面取一次不轮询；不提供催同步按钮。

## Acceptance Criteria

- [ ] 指定 3 本书后提问：检索仅命中这 3 本（痕迹块/引用 bookId 均在集合内）；重启/切会话回来指定仍在。
- [ ] 清除指定后恢复全库检索。
- [ ] 书架多选 3 本 →「到对话中询问」→ 对话页头部显示「指定 3 本」且 chips 正确。
- [ ] 未同步书被指定 → chips 显示「未入库」小字，不弹同步引导。
- [ ] 未指定时：回答下小字显示「本轮涉及 N 本：…」；证据书数 ≤6。
- [ ] 对话页显示「可检索 N/M 本」中性文案。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿；核心路径亲测。

## 数据模型 / IPC 变化

- `AiChatPayload.bookIds?: string[]`（preload ↔ global.d.ts ↔ aiHandlers 校验 ↔ ai-service 消费）。
- `AiHistoryConversation.focusedBookIds?: string[]`（可选字段，向后兼容）；新 IPC `ai:conv:focus-books(bookId, convId, bookIds|null)`。
- `retrieveGlobal(query, limit, signal, env)` env 增 `bookFilter?: Set<string>`、`maxBooks?: number`。

## 不做项

- 不做一键全量同步/补齐引导（用户有意保留部分书不同步）。
- 不改 nmem 协议；不做按书权限/分组体系。
- 不动书内/全书会话（指定书仅 scope=global 会话）。
- 选择器不做虚拟化（269 本 + 搜索过滤够用）。

## 切片（= commit 顺序）

1. **S1 主进程检索**：`retrieveGlobal` 加 `bookFilter`（nmem 结果后过滤 + 本地只遍历指定库）与 `maxBooks` 按书聚焦；单测。
2. **S2 IPC/数据模型**：payload.bookIds、会话 focusedBookIds 落盘、`ai:conv:focus-books` IPC、typecheck 三方一致。
3. **S3 渲染接线**：aiStore（focusedBooks 读写 + sendMessage 带 bookIds）+ BookPickerDialog（可搜索）+ 输入区 chips + 头部标识 + 未入库小字。
4. **S4 入口与透明**：书架右键/批量入口 + L2 涉及书小字 + L1 覆盖显示（kb:overview）。
5. **S5 验证**：全量门禁 + 亲测（指定 3 本提问、重启持久、书架入口）。

## 风险与回滚

会话字段可选向后兼容，回滚 = revert。风险点：nmem 结果后过滤依赖 `[bookId=]` 标签解析（resolveMemorySourceLabels 已保证）；`kb:overview` 数字为账本口径（陈旧 indexing 也计入"已同步过"）——展示文案用「已入库」而非「已就绪」避免失真。
