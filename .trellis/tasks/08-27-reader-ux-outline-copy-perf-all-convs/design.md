# 阅读器体验三连优化 - Design（M1，一页）

## 架构
三块独立改动，全部在渲染层，不碰 IPC/数据层：

### A. 大纲可复制（ChapterOutlinePanel.tsx）
- 简述内容容器加 `onDragStart={(e) => e.preventDefault()}`——杀原生拖拽幽灵，选区与 Ctrl+C 恢复（复用 ChatMessages.tsx:99 已验证模式）
- 头部加「复制」icon 按钮（Copy 图标，lucide）：`navigator.clipboard.writeText(record.summary)`，仅有 summary 时显示

### B. 卡顿（渲染热路径隔离）
1. `ChapterOutlinePanel` 默认导出包 `React.memo`——props 全是原始值/稳定引用（chapter/record/onGenerate 来自 AiReaderView，record 变化才重渲染）；`currentSentenceIndex` 变化不再触发 ReactMarkdown 重 parse
2. `ReaderHeader` 包 `React.memo`——left/right props 由父级渲染，但 memo 仍可挡掉无关更新（cheap）
3. `ConversationHistory` 的 `useAiStore()` 全量订阅改为逐字段 selector 订阅——AI 流式期间每个 chunk 不再重渲染它
4. 删除 `src/components/ai/ConversationNav.tsx`（全仓库零引用，已由 grep 验证）

### C. 全部章节会话（ConversationHistory.tsx + 跳章通道）
- 顶部 `SegmentedControl`（复用 ui/SegmentedControl）：「全部 | 本章」，默认「全部」，选择持久到组件内 state（不落盘）
- 「全部」视图 = `conversations` 不过滤；每行第二行增加章节名：用 `useBookStore` 的 `currentBook.structure` + `utils/bookData.ts` 的 `chapterKey()` 建 `Map<chapterKey, title>`（useMemo），`conv.chapterKey` 查表；查不到 → 「章节已变动」灰字
- 跳章通道：`ConversationHistory` 新增可选 prop `onJumpToChapter?: (chapterKey: string) => void`；点击非当前章的章会话时先调它再 `switchConversation`。`AiChatPanel` 透传（新增同名可选 prop），由 `AiReaderView` 实现：在 structure 中找到该 key 的章，`seekOnly(chapter.sentenceRange[0])`——activeChapter 由 currentSentenceIndex 派生，seek 即切章，不触发朗读
- 「本章」视图保持现有过滤逻辑（章会话按 currentChapterKey 过滤 + 全书会话并列）
- 「清空全部对话」按钮语义不变（本来就是全书清空）

## 契约
无新 IPC。组件 props 变化：
- `ConversationHistory`: +`onJumpToChapter?`
- `AiChatPanel`: +`onJumpToChapter?`（透传）

## 数据模型
无变化（章节标题渲染层计算，不落盘）。

## 回滚形态
三个独立 commit，revert 任一不影响其余。

## 协作模式
纯前端，无协作。

## 实现顺序（= commit 切分）
1. fix(reader): 大纲面板可复制（A）
2. perf(reader): memo 隔离 + selector 订阅 + 删 ConversationNav（B）
3. feat(ai): 对话历史全部/本章视图 + 跳章（C）
4. test: 补回归用例（readerComponents / aiComponents）
每个逻辑单元完成后即 commit（COMMIT-DISCIPLINE）。

## 验证
`npm run typecheck && npm run lint`；`npm run test:one -- tests/readerComponents.test.ts` + `tests/aiComponents.test.ts`；亲测：大纲拖选复制、朗读时面板不闪、历史全部视图跳章。
