# Implement：全库 AI 对话页 — 执行清单

前置：prd.md + research.md + design.md（v2.0）已确认（2026-08-28 用户拍板继续，社媒/rerank 不进本轮）。

## 切片与提交（逐切片 git commit，禁止攒批）

### c1 类型 + 历史桶（scope 'global' / `__global__` 哨兵键）
- `src/global.d.ts`：`AiConvScope` 加 `'global'`（核查 `AiConvScopeOptions`/`AiConvEnsureOptions`/`AiConvSummary`/`AiConversation`/`AiChatPayload` 引用传播）。
- `electron/services/ai/ai-history.ts`：`isConversation` 校验接受 global；`ensureActiveConversation({scope:'global'})` 分支（找/建「全库问答」）；`createConversation` global 默认标题。
- 渲染层哨兵常量导出（`src/stores/aiStore.ts` `GLOBAL_CHAT_BOOK_ID='__global__'`）。
- 测试：`tests/aiHistory.test.ts` 加 global 桶用例（ensure 建/复用、create、load、delete、clear）。
- commit：`feat(ai): 全库对话——AiConvScope 加 global + ai-history 全局桶哨兵`

### c2 主进程全局检索 + 无书 chat 路径
- 新 `electron/services/ai/global-retrieval.ts`：`retrieveGlobal(query, limit, signal)` = nmem 全局（bridge.search）‖ 遍历 `vectors/*.json` 每库 topK(6)（复用 vector-store 缓存）→ **RRF 融合**（不设绝对阈值）；单源失败降级返回 `meta.degraded`；全失败抛错。
- `electron/services/ai/ai-service.ts`：`payload.scope==='global'` 分支——跳过 chapterFullText/bookOutline；证据走全局检索；`buildSourceRefs` 跨书模式（不按当前书过滤，`chapterIndex=-1` 全书粒度，来源=书名）；去重。
- `electron/services/ai/tool-registry.ts`：无书（bookId 缺省）不下发 `search_book`。
- 测试：`tests/` 新增 global-retrieval（mock nmem + 假向量库：RRF 序、降级、全败抛错）。
- commit：`feat(ai): 主进程全库检索——nmem‖本地全库 RRF + scope=global 无书对话路径`

### c3 渲染层全局对话视图
- `aiStore`：startGeneration 三态 scope（global 不注入正文/自动上下文）；`newConversation('global')`；`clearHistory` wasGlobal 分支。
- `CapabilityMenu`：`variant` prop，行1「全库检索/书内检索」。
- `AiChatPanelContent`：scope 标签三态（全库）；`onNewConversation` 直建（跳过范围对话框）；`standalone` 布局模式（去收起/去 resize，全页宽）。
- 新 `src/components/ai/AiGlobalChatView.tsx`：`initialize('__global__','全库问答')` + nmem 轮询 + 能力菜单 + 删除确认；复用 AiChatPanelContent。
- `SideNav.tsx`/`SideNavView.tsx`：`'chat'` 视图 id + 入口（书架下）；`App.tsx` 路由。
- commit：`feat(ai): 全库对话页——侧栏「对话」Tab + AiGlobalChatView`

### c4 全量验证 + 归档
- `npm run typecheck` / `lint` / `test` 全绿；跑书内对话相关既有测试回归。
- 亲测清单（用户验收）：不开书开对话页提问（多书+网页引用）、断 nmem 降级、书内面板回归。
- `task.py archive` + CONTEXT.md 同步 + 归档 commit（含本任务 4 文件）。

## 门禁与纪律
- 改 IPC/类型后 `npm run typecheck`；改清洗/数据后相关测试。
- 每个逻辑单元当场 commit；错误可见，不静默吞错。