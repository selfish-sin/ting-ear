# Design（v2.0）：全库 AI 对话页（侧栏「对话」Tab）

日期：2026-08-28 | M1 | 前置：prd.md 已定；**调研结论见 research.md**（本机实测 6 向量库/59MB、nmem 为 dayyanj/nmem 自带 hybrid、本地记录不可信需真实请求判定）

## 架构总览（复用最大化）

```
侧栏「对话」Tab（SideNav 'chat' 视图）
  └─ AiGlobalChatView（新，薄包装）              ← 复用 AiChatPanelContent（纯展示，零改造主结构）
       ├─ initialize('__global__', '全库问答')    ← aiStore 现有签名，哨兵 bookId 走同一条 IPC
       ├─ 能力菜单/强制 pill/追问建议/版本回看     ← 全部复用，行1标签换「全库检索」
       └─ NmemBanner（仅 nmem 健康，无书同步行）
主进程
  ├─ ai-history.ts：__global__ 键 = 独立桶（80 会话/200 消息上限沿用）
  ├─ ai-service.ts：scope='global' 分支（无章全文/无大纲层/全局检索/跨书引用）
  ├─ global-retrieval.ts（新）：nmem 全局 ‖ 本地向量全库 RRF
  └─ tool-registry.ts：无书不下发 search_book
```

**零改造项**：`preload.ts` / IPC 通道（`ai:conv:*` 本就吃 bookId，传哨兵即用）；书内面板数据结构不改。

## 契约变化

| 类型 | 变化 |
|---|---|
| `AiConvScope`（src/global.d.ts） | `'chapter' \| 'book'` → 加 `'global'`（联动 `AiConvScopeOptions`/`AiConvEnsureOptions`/`AiConvSummary.scope`/`AiChatPayload.scope`） |
| `AiHistoryMessage.scope` 校验（ai-history.ts `isConversation`） | 接受 `'global'` |
| `CapabilityMenu` | 加 `variant?: 'book' \| 'global'`，行1标签 书内检索/全库检索（均「始终开启」） |
| `AiChatPanelContent` | 加 `onNewConversation?: () => void`（存在时不弹范围对话框直接新建）+ scope 标签第三分支（全库/文案） |
| `AiChatPayload` | scope 可省省缺 `chapter` 不变；global 时无 bookId 依赖 |

## 数据模型

- 全局桶键：`'__global__'`（renderer 常量 `GLOBAL_CHAT_BOOK_ID` 导出自 aiStore；仓库以字符串为键，天然分桶）。
- `ensureActiveConversation(bookId, {scope:'global'})`：找已有 `scope:'global'` 会话置 active，无则 `createConversation('全库问答', {scope:'global'})`。
- 跨书引用：`AiSourceRef.bookId`=来源书真 id、`chapterIndex=-1`、`chapterTitle`=章名或空；渲染层引用卡片显示「书名」。

## 检索策略（主进程，v2 已按调研修订）

1. `global-retrieval.ts` `retrieveGlobal(query, limit, signal)`：
   - 并行：a) `nmemBridge.search`——**nmem 本体即 hybrid（pgvector cosine 主排 + BM25 封顶加成），且 /memories/search 无 bookId 过滤，天然全局**（research.md B 节实证）；b) 遍历 `vectors/*.json` 每库 topK(6)（复用 getCachedVectors 缓存 + 相对分数阈值），**实测全库仅 6 库 59MB → 全扫，不设上限**；未建库跳过。
   - **RRF 融合**（nmem 一个 rank list + 每本书一个 rank list）：两源 score 语义不同（nmem 混合分 / 本地 cosine）**不可直接比较**，只用排名融合；不设绝对高分阈值。来源标签天然 `[bookId=..]` 格式。
   - 降级：单源失败保留另一源（返回 `meta.degraded`），双源全失败抛错走现有 retrieval error 可见路径。
   - **覆盖不预判**：nmem 在线与否、本地有多少向量库，全部以请求结果为准（本地 ingest/对账记录陈旧不可信，research.md A 节）。
2. chat 流程（ai-service `payload.scope === 'global'`）：
   - 跳过 `chapterFullText` / `bookOutline` 注入；`bookOutlineDegraded` 不适用。
   - 证据注入复用现有 bookEvidence prompt 块（sources 带书名）；去重：跨书同片段按 source+content 去重。
   - 工具：`listBuiltinToolDefs` 的 `search_book` 在无 bookId 时不下发（web/academic/mcp 照旧）。
   - `buildSourceRefs` 加跨书模式：不按当前书过滤，任何 `[bookId=..]` 命中均保留，书名即来源。
3. **覆盖提示**（对应用户「检索策略要做好」）：回复落定后按实际 hits 的书数给一行小字「本次命中 N 本书」（evidence 面板来源按书分组展示）；nmem 离线横幅复用；全库对话首次检索时若无任何本地向量库，提示去各书 AI 面板建向量库。
4. **rerank：明确 v2 候选，本轮不做**（bge-reranker GGUF 进程内可行，需交付模型文件；先验证两路 RRF 召回质量再谈精排）。

## 渲染层

- **aiStore**：`startGeneration` scope 推导三态（global→不注入自动上下文/全文）；`newConversation('global')` 标题「全库问答」；`clearHistory` 加 wasGlobal 分支。
- **AiGlobalChatView**（`src/components/ai/AiGlobalChatView.tsx`）：挂载时 `initialize('__global__','全库问答')`；nmem 轮询同书内；能力菜单 wired 同书内（settings 读写，抽 `src/utils/aiCapability.ts` 共用避免双份）；`onNavigateSource` v1 空操作（无阅读器可跳）；删除确认框同书内；全局无 `KnowledgeBaseButton`/新建范围对话框。
- **SideNav**：`SideNavViewId` + `'chat'`，书架下、正在读上的 NavItem（MessageSquare 图标）；App.tsx 路由。

## 明确不做（v1 边界，对应 prd 不做项）

- 「社媒联网」无数据源，挂 change-backlog（需先定目标渠道：微博/知乎/小红书）。
- 「新的外部数据商」= 现有 MCP（设置→工具可加服务，对话页能力菜单 MCP 行已暴露），不新做后端。

## 验证

- 门禁：`npm run typecheck` / `lint` / `test`。
- 新增测试：ai-history 全局桶（ensure/create/load/clear/delete with scope global）；global-retrieval（mock nmem + 假向量库 RRF/降级）；scope 透传（startGeneration payload scope='global' 单测可沿用 aiStore 测试设施）。
- 亲测（DevTools）：不开书开对话页 → 提问命中多书+网页引用；断 nmem 只留本地向量 → 降级横幅；书内面板回归（本章/全书不变）。

## 风险

- **R1 状态切换**：全局页与书页共享 `aiStore`，切换初始化时序用哨兵 bookId 统一走 `initialize`，避免 null 分支失控。
- **R2 跨库检索性能**：实测 6 库 59MB（全解码 ≈118MB 内存，进程内缓存 mtime 失效）——本问题已不存在；保留「按 mtime 排序 + 上限（200 库）」兜底代码路径，默认不启用。
- **R3 引用标签解析**：nmem 新版 `source=library:src_xxx` 已有 `resolveMemorySourceLabels` 解析为书名，全局模式无「当前书匹配」需求，直接可用；本地向量块带 `chapterTitle` 可显示章节。
- **R4 覆盖不确定性（调研新增）**：本地 ingest/对账记录陈旧（research.md A 节）——全库检索**绝不预判覆盖，以真实请求结果为准**；nmem 离线只退本地向量，两者皆无给出明确提示。

## 回滚

纯新增：摘掉侧栏 'chat' 入口 + 删 `__global__` 历史键即完全还原；书内路径仅在展示组件加第三分支（不改变书内行为分支）。所有新增分支以 `scope === 'global'` 守卫，不影响 chapter/book 路径。

## 实现顺序（Build 切片，逐切片 commit）

1. c1 类型 + ai-history global（校验/ensure/create/标题）
2. c2 主进程 global-retrieval + ai-service 无书分支 + tool-registry 无书不发 search_book（含测试）
3. c3 渲染层：aiStore global 分支 → capability 抽取 → AiChatPanelContent/CapabilityMenu 分支 → AiGlobalChatView → SideNav/App 路由
4. c4 全量验证 + 回归亲测