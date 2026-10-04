# 全库问答：检索质量调优 + 知识库调用修复 + 前台模型切换

## Goal

侧栏「对话」页（全库问答）检索选书与问题不相关、且「痕迹说调用了知识库但实际没正式运行」→ 修知识库（nmem）调用链路 + 检索质量；并在前台（全库页 + 书内 AI 面板）提供直接切换对话引擎的控件。

## Background（2026-09-08 实测取证）

- **检索链路**：`prefetchEvidence`（`ai-service.ts`）静默调 `retrieveGlobal`（`global-retrieval.ts`）→ nmem 全局 ‖ 本地向量库（6 本，5 本与当前嵌入 Qwen3-Embedding-4B 兼容）→ `rrfFuse`（纯排名和 k=60，绝对分不参与）→ `focusBooksByRelevance`（≤6 本）。书内 `combinedRetrieve` 不动。
- **实锤问题（真实数据验证）**：
  1. **检索范围错位**：页面称「全部藏书 / 可检索 N/M 本」，nmem 检索实际跑在**全部 856 个源**上——其中 **597 个（70%）无 `[bookId=]` 标签的非书源**（哲学课笔记/讲稿/杂文/外部 AI 导读）。
  2. **约半数命中被静默丢弃**：证据构建 `buildSourceRefs → parseSourceMetadata` 对无 bookId 标签的命中整条丢弃，无日志无提示。实测保留率：长句问 3/6、问笔记类 2/6、精确问 4/6。痕迹却显示「命中 N 条 · K 本书」→ 「说是调用、没正式调用」的技术实锤。
  3. **nmem 响应无 score**（实测 `score=None` 被置 0）→ RRF 对 nmem 侧仅采信后端顺序，融合形同采信；本地绝对分无从参与。
  4. **窗口太窄**：global limit = `settings.retrieval.topK`(6)：nmem 每问只取 6 条、融合只留 6 条。
  5. **内容多为二手导读**：命中 content 是「## 标题 + 转述 + 来源：某书第 N 章」的知识卡片（`created_via:mcp`、`unit_type:fact`），非整书原文（数据来源待用户确认，不影响本任务手段）。
  6. **痕迹伪称工具调用**：`makeToolTrace('全库检索', {arguments:{query, via:'prefetch'}})` 伪装成模型主动调用，实际工具池里无检索工具（`search_book` 被过滤）。

## 用户拍板（2026-09-08）

- 检索质量方案：**只修检索质量/调用链路，不加模型自助检索工具**（不加 `search_global`）。
- 调用时机：**保留「先检索后回答」** prefetch 现状。
- 全库检索范围：**仅书**——nmem 侧只保留书源（带 `[bookId=]` 标签），非书命中排除并计数可见（不再静默）。
- 前台模型切换按钮：**全库页 + 书内 AI 面板都放**。

## Requirements

- **R1 检索范围限定为书**：无指定书时，nmem 命中按「书源白名单」过滤（白名单 = nmem 源中 original_name 含 `[bookId=]` 的 sourceId→label 映射，会话级缓存 + TTL 刷新；`listSources` 一次分页拉取构建，替代逐 id `getSource` 解析）。非书命中（含无法判定、`mcp` 源、解析失败）**排除并计数**：主进程 `logService.info` + 痕迹 summary 标注「另排除 X 条非书源」，不静默。指定书（bookFilter）时沿用现有「按 bookId 后过滤」，天然只留书。
- **R2 检索窗口放大**：`retrieveGlobal` 内部熔断 limit：融合窗口 ≥ max(limit×2, 12)；无指定书时 nmem 取回窗口 max(limit×6, 40) 封顶 120（过滤丢一半后仍有量）；每书本地取样 6→3。`maxContextChars` 预算仍截断；`focusBooksByRelevance` 仍 ≤6 本。
- **R3 本地绝对相关门槛**：本地 cosine 融合前剔除 < 全局绝对门槛（常量默认 0.45，env 可覆盖供测试/真机校准）的块——弱书整本出局，杜绝「6 条勉强沾边」霸榜。
- **R4 痕迹如实**：「全库检索」痕迹更名「预检·全库检索」，summary 明示「预检注入 N 条 · K 本书」+ 排除计数；arguments 保留 `via:'prefetch'`。
- **R5 前台切模型**：全库对话页头部 + 书内 AI 面板头部各放「当前对话引擎」下拉（列已配置 baseUrl+model 的引擎，点选即写 `taskAssignment.chat` 走现有 `setSettings` 持久化）；空列表占位「去设置添加引擎」。
- **R6 不动范围**：不加模型自助检索工具；不改「先检索后回答」时机；不改书内 `combinedRetrieve`；不重建向量库；不动 nmem 协议；无 IPC/契约变化。

## Acceptance Criteria

- [ ] 真机（用户）：全库问答问明确主题 → 「预检·全库检索」引用书出现强相关书；问指向笔记/杂项内容 → 不再出现"随机书"，痕迹可见「排除 X 条非书源」。
- [ ] 全库页 + 书内 AI 面板头部均有引擎下拉；点选即切换（日志/回答可验证），重启保留；全部未配置时占位引导不报错。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿；单测覆盖：书源白名单过滤与排除计数、窗口放大、绝对门槛出局、痕迹备参、既有行为（共识叠加/标签保真/降级/无错/双源空/bookFilter）不回退。

## 数据模型 / IPC 变化

- 主进程仅改 `global-retrieval.ts` + `nmem-bridge.ts`（新增 `loadBookSourceIndex` 供书源白名单）+ `aiHandlers.ts` 接线；**无 IPC / preload / global.d.ts 契约变化**。
- 渲染层：`AiChatPanelContent` 增可选 props `chatEngines` / `activeChatEngineId` / `onSelectChatEngine`（缺省不渲染），书内与全库两入口接线。

## 不做项

- 不加模型自助「全库检索」工具；不改调用时机；不做 nmem 协议改动；不下发参数设置面板（门槛/窗口用常量，校准后固定）。
- 不处理「内容形态是导读而非原文」（数据来源问题，待用户确认后另议）。

## 切片（= commit 顺序）

1. **S1 主进程知识库调用修复**：`nmem-bridge.loadBookSourceIndex`（TTL 缓存）+ `global-retrieval` 书源白名单过滤/排除计数/窗口放大/绝对门槛 + 痕迹如实化 + `tests/globalRetrieval.test.ts` 更新与新增。commit。
2. **S2 前台模型切换**：`AiChatPanelContent` 头栏引擎下拉 + `AiReaderView`/`AiGlobalChatView` 接线。commit。
3. **S3 验证**：typecheck + lint + 全量单测；真机亲测（选书相关性 + 排除计数可见 + 切模型）；用户验收。

## 风险与回滚

- 每切片独立 commit 可回滚；单测兜底既有行为不回退。
- 白名单 TTL 缓存可能短暂滞后于新同步 → 封面小差异可接受；`listSources` 失败回退逐 id 解析 + `[bookId=` 判断（保「仅书」口径不破）。
- 门槛系数需真机校准（常量 0.45 起步，实测微调；不设设置项）。
- R5 仅加可选 props + 复用持久化，回滚 = revert。
