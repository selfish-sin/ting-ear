# Design：nmem 一等工具化 + 工具结果预算装配

## 架构

### 1. fitToolPayload（tool-registry.ts，纯函数，导出供测试）

```
RESULT_CHAR_LIMIT 8000 → 12000；PER_ITEM_MIN_CHARS=300（均摊下限）；PER_ITEM_CAP_CHARS=4000（单条硬顶）
策略（JSON 永不破损——绝不截断序列化后的字符串）：
  1) 按条数均摊每条正文预算 per = clamp((limit-800)/count, 300, 4000)，clipText 截每条正文
  2) 序列化后仍超限 → 从尾部丢条目重试（至少保 1 条），payload.dropped 如实报告
  3) 单条仍放不下 → 削正文重试；终极兜底返回 {"error":"结果超长无法注入","dropped":N}（合法 JSON）
```

消费方：`executeBuiltinTool` 的 search_book / search_nmem 与 `formatWebToolResult`（web+academic）。旧 `clip()` 删除。
payload 结构：`{ count: kept.length, dropped?, results: [...] }`——count 语义 = 模型可见条数。

### 2. search_nmem 工具（tool-registry.ts）

- `BUILTIN_TOOL_NAMES.searchNmem = 'search_nmem'`；注册条件 `settings.nmem?.enabled`
- `ToolExecutionContext` 新增 `retrieveNmem?: (query, limit, signal) => Promise<NmemMemory[]>`
- 执行：15s 超时保护（抽 `rejectAfter` helper，search_book 一并复用）；`buildSourceRefs(memories, { currentChapterIndex: 0, category: 'book_wide' })` 无 bookId 过滤=跨书全局；raw_hits>0 但 sources=0 时给可行动 hint（同 search_book 模式）
- `toolsSystemPrompt` 加 nmem 引导行（工具在列时）

### 3. 强制映射修正（chat-prompt.ts）

`FORCE_CAP_TO_TOOL.nmem: search_book → search_nmem`。修复全库页强制 nmem 空池（search_book 在 global 被过滤、search_nmem 不被过滤）。

### 4. 接线（ai-service.ts + aiHandlers.ts）

- `AiServiceDependencies` 新增 `retrieveNmem`；chatWithAgent 的 executeBuiltinTool ctx 传入
- aiHandlers：`retrieveNmem: (q, limit, signal) => nmem.search(q, limit, signal)`（nmem.search 自带 resolveMemorySourceLabels：src_xxx → 书名 [bookId=..]）
- trace 分解：`retrieve` 依赖 options 新增 `onFusionStats?: (nmemHits, localHits) => void`；combinedRetrieve 在 RRF 融合前回调两源原始命中数；ai-service 预检索 trace summary 显示「命中 N 条 · nmem a / 本地 b」

### 5. UI（ToolTraceCard.tsx / EvidencePanel.tsx）

- `toolLabel('search_nmem') = '知识库检索'`；`toolKind` 新增 'nmem' → Database 图标（indigo）
- EvidencePanel 的 renderHits：`t.name === 'search_book' || t.name === 'search_nmem'` 渲染书内来源列表

## 实现顺序（commit 切分）

1. `fix(tools)`: fitToolPayload 预算装配器替换 clip（四工具全部接入）+ toolAgent 测试
2. `feat(nmem)`: search_nmem 工具 + FORCE 映射 + 接线 + trace 分解 + UI + 测试

## 回滚

两个独立 commit，revert 即可；无数据迁移、无 IPC 契约变更。
