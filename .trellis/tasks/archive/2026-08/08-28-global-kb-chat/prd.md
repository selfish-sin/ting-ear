# PRD：全库 AI 对话页（侧栏「对话」Tab，IMA 式综合问答）

日期：2026-08-28 | 等级：M1（跨模块但方案清晰） | 分支：feat/outline-summary-redesign

## 需求

侧栏新增顶级入口「对话」，进入**不绑任何书**的全局 AI 对话页（类似腾讯 ima 的综合对话形态）：

- 提问同时检索**全部已同步知识库**（nmem 全局 + 本地向量全库）与**联网/学术**，回答带跨书引用（来源显示书名）。
- 对话历史独立存放（全局桶），与每书对话互不污染；新对话/改名/删除/继续对话复用现有交互。
- 书内 AI 面板（本章/全书）完全不动。

用户原话要点：入口做一个对话页；全库对话不在单一书那里做；检索/搜索/数据策略要做好。

## 例子

问：「《变量》和《规模》这两本书里，关于城市的观点有什么异同？顺便看看网上最新的城市规划讨论。」

- 期望：回答正文引用 `《变量》 [1]`、`《规模》 [2]`（来自知识库检索），以及 `[W1]`（联网搜索结果）；引用可点开查看书名/来源片段/网页地址；不要求打开这两本书中的任何一本。

问（nmem 离线时）：「帮我查《XX》里关于 YY 的说法。」

- 期望：降级到本地向量库仍能作答，UI 有可见的降级提示；nmem 与本地向量都无结果时给出明确错误提示，不静默出空答案。

## 检索策略（本轮重点）

无书上下文，检索源按以下优先级融合：

1. **nmem 全局检索**（主源）：`nmem-bridge.search` 的 `/memories/search` 本来就无 bookId 过滤 → 自然覆盖全部已整本同步的书，复用 `resolveMemorySourceLabels` 解析书名。
2. **本地向量全库检索**（辅源）：遍历 `vectors/*.json`，每库 topK（沿用现有进程内缓存 mtime 失效 + 相对分数阈值），**跨库 RRF 融合**（与现有 `combinedRetrieve` 双源 RRF 同构）。未建向量库的书跳过。
3. **双源并行**：任一源失败（nmem 离线 / 本地未建库）降级另一源；全失败 → 错误可见（横幅 + 日志），禁止静默吞错。
4. **工具侧**：无书语境不下发 `search_book`（`tool-registry` 已有 `bookId?` 分支）；`web_search` / `academic_search` / MCP 照常由模型按需调用（能力菜单默认值沿用：联网开、学术关）。
5. **prompt 层**：跳过 `chapterFullText` / `bookOutline`（无书），注入全局 bookEvidence（带书名），总预算守卫自然更小。

## 数据策略

- **全局桶**：`ai-history.json` 用保留键 `'__global__'` 独占一个 `BookHistoryState`（bookId 生成规则不可能撞此哨兵）；上限沿用 80 会话 / 200 消息。
- `AiConvScope` 增加 `'global'`：类型、`isConversation` 校验、历史列表小标（「全库」）同步。
- 跨书引用的 `AiSourceRef`：`bookId`=来源书真实 id、`chapterIndex=-1`（全书粒度）、`chapterTitle`=章节名或空；引用卡片显示书名 + 片段。
- 状态隔离：切到对话页 `initialize('__global__', …, scope='global')`，进书重新 `initialize(bookId)`，与现有书内会话互斥切换，不共享 active 会话。

## 验收标准

1. 不打开任何书，侧栏「对话」入口可用，进入后能新建/继续/改名/删除全库对话。
2. 一次提问能同时命中多本书与网页：回答带 `[N]`（书名）+ `[W1]`，引用可点开（网页走系统浏览器；书内引用显示书名与片段）。
3. nmem 离线 → 仅本地向量可用时检索仍工作且降级提示可见；两源皆无 → 明确错误，不静默。
4. 书内 AI 对话回归：进书后「本章/全书」行为与现状完全一致（跑既有 AI 相关测试 + 亲测）。
5. `npm run typecheck` / `npm run lint` / `npm test` 绿；新增全局桶（ai-history）与全局检索/跨书引用测试。

## 不做项（范围锁）

- 不在书内「新建对话」对话框加「全库」选项。
- 不做共享知识库 / 发现广场 / 多用户。
- 不引入新检索后端/新服务；不为跨书检索做本地向量增量索引。
- 不做「引用点击跳转到书内定位」（v1 只展示书名与片段，跳转留后续）。
- 不做跨书对话的 `search_book` 工具。

## 影响范围

| 文件 | 改动 |
|---|---|
| `src/global.d.ts` | `AiConvScope` + `'global'`（连带 `AiConvSummary`/标签类型） |
| `electron/services/ai/ai-history.ts` | global 桶/scope 支持（哨兵键、校验、`isEmptyNewConversation` 排除、标题默认「全库问答」） |
| `electron/services/ai/ai-service.ts` | 无书 chat 路径（哨兵分支：跳过章全文/大纲层、全局检索接入、跨书 `buildSourceRefs` 模式） |
| `electron/services/ai/vector-store.ts`（或新 `global-retrieval.ts`） | 跨库全量检索 + RRF 融合函数 |
| `electron/services/ai/tool-registry.ts` | 无书时不发 `search_book`（核对现有分支） |
| `src/stores/aiStore.ts` | scope='global' 分支、哨兵初始化、payload 无书参数化 |
| 新 `src/components/ai/AiGlobalChatView.tsx` | 对话页视图（复用 ChatMessages/ChatInput/CapabilityMenu/历史列表子组件） |
| `src/App.tsx` / `src/components/SideNav.tsx` / `SideNavView.tsx` | 视图路由 + 「对话」入口（MessageSquare 图标，书签/历史同组「我的」上方或独立） |
| `tests/*` | global 桶、全局检索、跨书引用用例 |

不动：`preload.ts` / IPC 通道（`ai:conv:*` 保持 bookId 入参，传哨兵即可）；`kbHandlers`；书内 AI 面板组件结构。

## 风险 / 回滚

- **性质**：纯新增视图 + 独立全局桶键，不动书内任何现有数据与逻辑；回滚 = 移除侧栏入口 + 删除 `__global__` 历史键即还原。
- **R1 状态切换**：全局页与书页共享 `aiStore`，切换初始化时序用哨兵 bookId 统一走 `initialize`，避免 null 分支失控。
- **R2 跨库检索性能**：本地向量进程内已缓存（mtime 失效），每库 topK(~6) 合并可控；书库数量大时给出上限（如最多遍历 50 库，超出按最近 mtime 截断），设计阶段定。
- **R3 引用标签解析**：nmem 新版 `source=library:src_xxx` 已有 `resolveMemorySourceLabels` 解析为书名，全局模式无「当前书匹配」需求，直接可用；本地向量块带 `chapterTitle` 可显示章节。