# 全库对话（global scope）编码规范

> 适用范围：`electron/services/ai/global-retrieval.ts`、`electron/services/ai/ai-service.ts`（isGlobal 分支）、`electron/services/ai/vector-store.ts`（`listVectorBookIds`）、`src/stores/aiStore.ts`（`GLOBAL_CHAT_BOOK_ID`）、`src/components/ai/AiGlobalChatView.tsx` 及其 variant 传播链。
>
> 最近核对：2026-08-28（落地于 feat/outline-summary-redesign 内任务 08-28-global-kb-chat 归档）
> 与 `ai-sidebar.md`（AI 阅读侧栏模块规范）并存；本文件只管「无书上下文的全库对话」这一横切面。

---

## 1. `__global__` 哨兵桶与 global scope 语义（最高优先级）

```
RED LINE: scope=global 时，payload.bookId / payload.bookTitle 是历史桶标签（哨兵），不是真实书籍。
```

- 全库会话历史桶固定走 sentinel key `__global__`（`GLOBAL_CHAT_BOOK_ID`），bookId 类型不升级——**IPC/preload 零变更**（bookId 一直是普通 string 参数，不加新通道）。
- 任何把 bucket 标签当「书名」消费的地方都必须按 `payload.scope === 'global'` 守卫，已修正的实例（回归测试覆盖）：
  - `buildRetrievalQuery`：`category === 'book_wide'` 时不得把桶标签拼进检索词
  - 建议追问 system prompt：「当前阅读：《…》」不注入；「围绕这本书」→「围绕这个话题」
  - `withSuggestionFallbacks` / `fallbackSuggestions`：global 传 `undefined` 书名，兜底问句不带标题
- `startGeneration` 三态 scope 判定：`activeConv.scope === 'book' → book / 'global' → global / 其余 → chapter`；global 不注入 chapterFullText、不叠加 autoContext。

## 2. 全库检索（retrieveGlobal）策略

- **nmem 天然全局**：`/memories/search` 无 bookId filter；labels 解析为 `书名 [bookId=..]`（`parseSourceMetadata` 兼容）。nmem 断线/失败 → `onRetrievalError` 上报 + 空列表，**不影响本地并行支路**。
- **本地全库扫描**：`listVectorBookIds(getDataDir)` 读 `vectors/*.json`（按 mtime desc，新库优先）；每书 `searchBookVectors` 取 `perBookTopK = min(6, limit)`，`minScoreRatio` 通传；embedding 模型不兼容抛 `VectorCompatError` → 该书跳过不崩整体。
- **RRF 融合**（`rrfFuse`）：纯排名求和（k=60），**绝对分数永不参与**；去重键 `content.slice(0,100)`；平局稳定按注入顺序。
- source 构造：`buildSourceRefs(memories, { currentChapterIndex: 0, category: 'book_wide' })` 跨书不再按章过滤；痕迹块 `'全库检索'`，summary `命中 N 条 · M 本书`（`new Set(sources.map(s => s.bookId)).size`）。
- 全库扫描有 `PREFETCH_RETRIEVE_BUDGET_MS` 超预算分支：`retrievalStatus === 'skipped'` → 痕迹「超时跳过，先作答」，不得误标未命中。

## 3. 渲染层接线

- `aiStore.initialize(bookId, bookTitle, chapter?, scope?)`：global 传 `chapter=undefined, scope='global'`，`currentChapterKey` 置 null。
- `AiChatPanelContent`/`ConversationHistory`/`ChatInput`/`CapabilityMenu`/`NmemBanner` 走 `variant: 'book' | 'global'` 传播：global 时隐藏全书/本章分段控件与新建对话范围确认框、能力菜单第一行「书内检索」→「全库检索」、NmemBanner 抑制同步按钮。
- `AiGlobalChatView`（侧栏「对话」Tab 独立页）卸载时必须恢复书桶（仅当 `bookStore.getState().currentBook` 存在：用同一派生逻辑算 chapter key/title 再 initialize 回去），否则切走后 book 侧栏会话被 global 状态覆盖。
- 引用跳书：`navigateSource` 对 `source.bookId !== GLOBAL_CHAT_BOOK_ID` 走 `onOpenBookAt` → `loadFullBook` → clamp chapterIndex → `activateReadingBook`（currentView 切到 player）。