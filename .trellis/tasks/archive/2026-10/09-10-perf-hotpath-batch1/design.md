# perf-hotpath-batch1 · design

## 决策与范围收敛（相对 prd 的调整，请确认）

1. **P0d（fileHandlers loadAll → 单本，IngestScheduler getBooks 4 处）** 移出第一批。
   依据：知识库同步/对账（`syncBooksById`/`reconcile`/`dedupeSources`）是**手动低频作业**，非持续卡顿源；一次性读一次 394MB 可接受。改造需动 IngestScheduler 4 处全量 `getBooks()` 依赖（`line 441/549/579/700`），会 M2 化。留给后续优化任务。
2. **P0e（loadSingleBook 双层 heal 去重）** 不做。
   依据：`normalizeAndHealBook(trusted+contentHash)` 二次调用已有注释「避免二次全量 isValidStructure」，是轻量检查；改动 heal 语义可能破坏 `applyProgress` 合并后的健康防御，且 outline 有回归测试。换 `loadSingleBook` 已把「117 本 × 2 heal」降为「1 本 × 2 heal」，收益已达成。
3. **P0b（regenerate-all）** 保留但为**手动触发**，仅一行改为 `loadShelf()` 数 chapterCount，低风险顺手做。

## 实现要点

### P0a · outline get 全库读 → 单本读（核心阻塞点）

- `electron/services/ai/outline-input.ts:19-20` `resolveCanonicalOutlineInput` 将 `storage.loadAll().find(id)` 改为 `storage.loadSingleBook(request.bookId)`，非 null 判断逻辑保留。`loadSingleBook` 与 `loadAll().find` 返回的书数据形态一致（均已 heal），`sentences/chapters/title` 字段直接可用。
- `electron/ipc/aiHandlers.ts:564-565`（regenerate-all）`new LibraryStorage(getDataDir).loadAll().filter(...).length` → `loadShelf().filter(e => e.chapterCount > 0).length`，不读单书文件。
- `electron/services/ai/outline-batch.ts:133-135` `runOutlineBatch` 先 `loadAll()` 拿全部书 → 改为 `loadShelf()` 取有章节的 bookId 列表，循环体内 `loadSingleBook(bookId)`；循环体开头检查 `controller.signal.aborted` 及时 break。仍是后台任务，降内存峰值。

### P1 · AI 阅读每句整树重渲染

根因：`AiReaderContent`（约 1100 行）作为整体渲染，含「头部/章节导航/大纲面板/聊天面板」；其 `currentSentenceIndex` prop（来自 `AiReaderView:1260`）逐句变化 → 整树重 diff，连隐藏的聊天面板都不例外。

重构（不改变 UI 结构与交互，尽量小侵入分割 memo 子组件）：
- `ContentCards.tsx` **自订阅** `usePlayerStore(s => s.currentSentenceIndex)`（已在内部消费），不再从 props 接收；`AiReaderContent` 去掉该 prop 的下传点（`AiReaderView:1110`）。
- `AiReaderContent` 内把「头部工具条 + 章节导航 + 大纲面板 + 聊天面板」拆为独立 memo 子组件（暂命名 `AiChrome`），props 显式化：`activeChapter`（低频）、`hasMultipleChapters`、`chapterCharCount`、`bookCharCount`、`navigateToChapter`、outline 相关、`aiPanelMounted/aiPanelOpen/immersive` 及 from-App 稳定回调。组件函数体不动逻辑，仅结构调整。
- `activeChapter` 用 `useMemo` 在 `AiReaderContent` 内计算（依赖 `currentSentenceIndex`），传给 `AiChrome`——跨章才变，`AiChrome` memo 命中跳过。
- `AiChatPanel/AiChatPanelContent/ChatMessages` 补 `React.memo`（回调如涉及内联，用 `useCallback` 稳定；`AiChatPanel` 内已知多个内联闭包 `line 844/864/877`）。
- `AiReaderContent` 本体可随 `currentSentenceIndex` 重渲染（开销仅在 useMemo 求值），不再连带整树。

验证：React DevTools highlight 确认逐句推进时 `AiChrome`/聊天面板不重渲染。

### P2 · 书架每 1.2s 重渲染可见卡

根因：播放进度防抖（1.2s）让 `books` 引用变 → `BookShelf`（订 `s.books`）重渲染 → renderItem 内联 → 可见卡全量重建（未 memo）。

- `BookGridCard.tsx`、`BookListRow.tsx` 用 `React.memo` 包裹（默认浅比较）。`book` 元素是 `books` 内同一对象引用，仅进行中那本对象引用变（`updateBookProgress` 只 map 替换目标）→ 其余卡跳过。
- 确认卡片回调引用稳定：来自 `useShelf*` hooks（`useCallback` 返回）或 `BookShelf` 内 `useCallback`（openBookSafe/toggleFavorite 已是）；个别内联回调（toggleSelect/handleCardClick 等）若未稳定则补 `useCallback`。renderItem 内联不必稳（只多一层协调开销，卡 DOM 由 memo 阻断）。
- `ChatMessages.tsx:227` 书名映射 `useBookStore(s => s.books)` → 改为 `useBookStore.getState().books` 非订阅读取（每次自身渲染时重建 269 项 map，成本 <1ms；书名仅「本轮涉及 N 本」弱展示，rename 低频可接受）。

### 快赢

- `VoiceSelector.tsx:40` `usePlayerStore()` 无 selector → 拆 `usePlayerStore(s => s.voiceId)` / `setVoiceId` / `useSystemTTS` / `setUseSystemTTS` 四个字段订阅。
- nmem 状态轮询（`AiChatPanel.tsx:766-773`、`AiGlobalChatView.tsx:136`）：抽 `usePollWhileVisible(intervalMs, fn)` 或在 interval 回调开头 `if (document.hidden) return`，显式监听 `visibilitychange` 启停 interval 更干净（避免隐藏期堆积定时器）。

## 回归风险 & 验证

- outline 改动有 `outlineInput`/`outlineIntegration`/`outlineIpc` 测试兜底；`loadSingleBook` 返回形态已确认等价。
- P1 是纯结构重构，回归面大 → Build 后用 `npm test`（readerComponents 覆盖高亮/滚动）+ 手动逐句播放、切章、开大纲、翻聊天面板。
- P2 卡片 memo 可能踩 stale 回调 → 手动验证多选/右键/拖选/继续阅读卡进度。
- 门禁：`npm run typecheck && npm run lint && npm test`。

## Commit 切分

1. feat(perf): outline 全库读改单本（P0a/P0b/P0c）
2. perf(reader): AI 阅读每句整树重渲染拆 memo（P1）
3. perf(shelf): 书架卡片 memo + ChatMessages 书名非订阅 + VoiceSelector selector + nmem 轮询暂停（P2 + 快赢）
4. docs: 归档时同步 CONTEXT.md