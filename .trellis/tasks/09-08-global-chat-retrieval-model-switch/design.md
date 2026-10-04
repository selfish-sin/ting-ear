# Design —— 全库检索调用修复 + 前台模型切换（M1 一页）

## 目标与范围

- **S1 全库检索调用修复（用户拍板「仅书」）**：nmem 白名单只保留书源（含 srcId→index 解析，不再静默丢 70%），非书排除计数可见（trace summary + 日志），取回/融合窗口放大，本地绝对余弦地板收紧，trace 改名「预检·全库检索」如实标注 prefetch。
- **S2 前台模型切换**：全库页 + 书内 AI 面板头栏加引擎下拉，写 `taskAssignment.chat` 落盘持久。
- **范围锁**：不改书内检索默认语义（vector-store 缺省行为不变）；不加检索工具（用户否决 search_global）；不动 nmem 协议；保留 prefetch「先检索后回答」时序（用户拍板）。

## 契约 / 数据模型变化

| 位置 | 变化 |
|---|---|
| `GlobalRetrieveEnv` | + `bookSourceIndex?: ReadonlyMap<string,string> \| null`（srcId→original_name；非空=启用仅书白名单）；+ `onExcluded?: (info:{count:number; sampleSource?:string})=>void`；+ `minAbsoluteScore?: number`（缺省 0.45，仅全局检索传入） |
| `AiServiceDependencies.retrieveGlobal` | 签名 `(query, limit, signal, onRetrievalError?, bookIds?)` → `(query, limit, signal, options:{ onError?; bookIds?; onExcluded? })`（bookSourceIndex 在 aiHandlers 侧解析，不进依赖） |
| `NmemBridge` | + `loadBookSourceIndex(signal?, ttlMs=5min)`：listSources 翻页扫一遍，只收 `name` 含 `[bookId=` 的源 → Map<srcId, original_name>；TTL 缓存 |
| `SearchOptions`(vector-store) | + `minAbsoluteScore?: number`（缺省 0.3 不变 → 书内检索零影响） |
| `AiChatPanelContentProps` | + `chatEngines?` / `activeChatEngineId?` / `onSelectChatEngine?: (id)=>void`（全可选，向后兼容） |

## 关键实现细节

### S1 分类函数（global-retrieval.ts 内，纯函数可单测）
```
classifyNmemSource(source, index):
  1. 含 [bookId=     → { bookId, via:'label' }        （保留，不查索引）
  2. srcId+索引命中  → { bookId, via:'index' }         （label 提取 [bookId=）
  3. 其它（非书）    → null                            （排除并累计进 onExcluded）
```
- 有 `bookSourceIndex`：全部走 classify，非书排除计数；`bookFilter` 基于 classify 出的 bookId 判断（比旧的 extractSourceBookId 更可靠，src_id 也能解析）。
- 无 `bookSourceIndex`（loadBookSourceIndex 失败降级）：保持现有按 `[bookId=` 的过滤（`!bookFilter || bookFilter.has(extractSourceBookId)`），并 `onRetrievalError('书源索引加载失败，未做仅书过滤')` —— 不静默、不空结果。

### S1 窗口/阈值
- `nmemFetchLimit = Math.min(Math.max(limit * 6, 40), bookFilter ? 200 : 120)`（原：0 过滤时 = limit=6，窗口过窄是「第一步选书不相关」根因之一）
- `perBookTopK` 默认 6 → **3**（配合更大融合窗口 + 地板收紧，少而准）
- 融合窗口：`rrfFuse([nmem, ...local], Math.max(limit * 2, 12))` → 按书聚焦 → `slice(0, limit)` 截回（结果条数仍 ≤ limit，但候选池大 2 倍，8 本书机会均等）
- 本地绝对地板：`searchBookVectors(..., { minAbsoluteScore: env.minAbsoluteScore ?? 0.45 })`；`searchVectors` cutoff 改 `Math.max(options.minAbsoluteScore ?? 0.3, topScore * minRatio)`

### S1 trace 如实化（ai-service.ts prefetch，938-980）
- `工具名 '全库检索'` → **'预检·全库检索'**（让「没正式调用」一目了然）
- 命中分支 summary：`命中 N 条 · M 本书` + 追加 ` · 排除非书 X 条`（X>0 时）

### S1 aiHandlers 接线（globalRetrieve，132-158）
- options 增 `onExcluded`；内部 `await nmem.loadBookSourceIndex(signal).catch(() => null)` → env.bookSourceIndex；排除 >=1 时 `logService.info('AI', '全库检索：跳过非书源 N 条')`
- service 构造（165-166）与 ai-service 调用点（845-851）同步改新签名

### S2 引擎下拉
- `AiChatPanelContent` 头栏（433-524 行 `<div className="flex items-center gap-1">`，插在 NewConversationButton 前）：原生 `<select>`，仅在 `chatEngines?.length > 1 && onSelectChatEngine` 时渲染；label = `e.name || e.model || e.id`；title「切换对话模型」。
- 书内侧栏：`AiChatPanel` 包装层（681-756 已有 aiSettings/assigned/setSettings）→ 830 行传 props，`onSelectChatEngine` 写 `setSettings({ ai: { ...mergedAi, taskAssignment: { ...(mergedAi.taskAssignment || {}), chat: id } } })`。
- 全库页：`AiGlobalChatView`（142-158 已有 assigned/mergedAi/setSettings）→ 217 行传同款 props。

## 提交切分（= commit 顺序）

1. **S1a** vector-store `minAbsoluteScore` 可选参数（缺省 0.3）
2. **S1b** nmem-bridge `loadBookSourceIndex` + TTL
3. **S1c** global-retrieval：classify 白名单 + onExcluded + 窗口/阈值 + 单测（新增：白名单过滤与计数、src_id 经索引保留、索引缺失降级、窗口放大、绝对地板，现有用例保持绿）
4. **S1d** ai-service 依赖签名 + aiHandlers 接线 + trace 改名/计数
5. **S2** AiChatPanelContent 头栏下拉 + AiChatPanel / AiGlobalChatView 接线
6. **S3** 全量门禁 + 亲测清单

## 验收标准（用户可验）

- [ ] 全库提问 trace 显示「预检·全库检索」，命中摘要含「排除非书 N 条」（N>0 时）
- [ ] 命中来源全部带 `[bookId=`（book 源），无「AI 笔记/知识卡片」等非书源混入
- [ ] 指定书模式：只命中指定书；未指定模式：按书聚焦后命中书数 ≤ 6
- [ ] 全库页与书内 AI 面板头栏均可切换引擎；重启后保持（settings.json taskAssignment.chat）
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿

## 风险与回滚

- **白名单误杀**：索引只收 `[bookId=` 源；loadBookSourceIndex 抛错 → 降级不启用白名单并 onRetrievalError 提示，绝不为空结果。索引 TTL 5 分钟，新入库书最多延迟生效一次检索。
- **书内回归**：minAbsoluteScore 缺省 0.3 完全不变，只有全局检索显式传 0.45。
- **样式回归**：下拉为原生 select + 现有灰色系，两页共用同一组件路径。
- 回滚 = revert（全可选新增 + TTL 缓存，无数据迁移）。