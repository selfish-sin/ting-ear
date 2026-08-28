# global-chat-ui-polish

## Goal

优化全库对话页（`AiGlobalChatView`）的界面表现与交互逻辑：限宽居中布局、空态/示例问题去书化、菜单语义修正、输入自动聚焦。纯渲染层，IPC 零变更。

## Background（摸底结论）

全库页复用 `AiChatPanelContent` standalone 变体，该展示层原为 280~560px 书内侧栏设计，存在的问题：

1. 空态文案「可提问当前章节、全书内容，或引用选中文字」与开场示例（STARTER_PROMPTS=「这一章在讲什么？」等）均为书内语境；全库页点击示例会把无书上下文的问题直接发给模型。
2. 满宽布局：聊天列拉满主区（宽窗口 1600px+ 行长不可读）。
3. 「⋯」菜单内 `KnowledgeBaseButton` 操作「当前在读的书」的向量库，在全库页语境不可理解（没开书时灰置）。
4. 进入页面输入框不自动聚焦。

## Requirements

- **R1 限宽居中列**（用户已拍板）：standalone（global）变体下，顶栏/横幅/TurnNav/消息区/输入框统一收进 `max-w-3xl`（768px）居中列；窄窗口自动占满。书内侧栏变体布局完全不变。
- **R2 空态与示例问题变体化**：`ChatMessages` 空态按 global 变体渲染——标题「全库问答」、说明（跨全部书籍检索作答、引用可跳原书）、全库向示例问题（直接发送也合理，不带「这一章」类书内指代）。书内空态文案与行为不变。
- **R3 菜单语义修正**：global 变体下「⋯」菜单不渲染「知识库」行（含分隔线）；书内菜单不变。
- **R4 输入自动聚焦**：global 页挂载后输入框 focus 一次；书内面板焦点链（「问 AI」focusRequest）不变。

## Acceptance Criteria

- [x] 全库页空态显示全库文案与全库示例；点击示例直接发送；不存在「这一章在讲什么？」等书内问题。（亲测：点击示例直接发送，全库检索命中 5 本书）
- [x] 书内面板空态文案与 starters 与现状一致（回归）。（tests/aiComponents bookEmpty 断言）
- [x] 全库页主内容限宽居中（≈768px）；书内 AI 侧栏宽度/收起/拖拽行为不变。（截图亲测 + markup 断言 max-w-3xl / 调整宽度把手缺席）
- [x] 全库页「⋯」菜单无「知识库」行；书内菜单仍有。（亲测 + 源级契约断言）
- [x] 进入全库页输入框自动聚焦；书内面板「问 AI」聚焦行为不变。（亲测：进入页面 textarea focused）
- [x] `npm run typecheck` / `npm run lint` / `npm test` 全绿。（67/67 通过，lint 0 错误）

## 追加发现并修复（Verify 阶段亲测暴露）

- aside 高度塌成内容高 → standalone 补 `flex-1 min-h-0` 撑满主区（否则长对话输入框被推出视口）。
- `deleteConversation` 删空重建会话漏拷 `scope/chapterKey` → 头部徽标错标「本章」；已对齐 `newConversation` 的字段拷贝（commit 3f2727b）。

## 不做项

- 不改 IPC / preload / 主进程。
- 不做会话搜索/分组/历史下拉尺寸调整；不做窗口宽度手动调节器。
- 不改能力菜单、NmemBanner、引用跳书、建议追问逻辑。
- 不动书内面板（book 变体）任何既有布局与行为。

## 影响范围

`src/components/ai/AiChatPanel.tsx`（standalone 限宽容器 + 菜单变体 + 挂载聚焦）、`src/components/ai/ChatMessages.tsx`（空态变体）、`src/components/ai/AiGlobalChatView.tsx`（如需透传）。相关 SSR 测试文件（aiComponents 等）。

## 风险与回滚

纯渲染层改动，回滚 = revert commit。风险：包层容器可能触碰既有渲染断言 → 跑 tests/ 相关文件核实。
