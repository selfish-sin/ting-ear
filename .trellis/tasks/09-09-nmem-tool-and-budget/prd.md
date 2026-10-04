# PRD：nmem 一等工具化 + 工具结果预算装配

## 背景

1. **工具结果截断破坏 JSON**：`tool-registry.ts` 的 `RESULT_CHAR_LIMIT=8000` 用 `clip()` 对**序列化后的 JSON 字符串**粗暴 slice——超出后 JSON 破损、尾部条目整条丢失。智谱 search-pro 每 citation 块 2000 字、ollama 每条 3000 字，2~3 条即超限；`search_book` topK 调大同样中招。模型只看到前几条完整 + 一条残缺，实质影响回答质量。
2. **nmem 无真实调用入口**：内置工具仅 `search_book`/`web_search`/`academic_search`。nmem 藏在 `combinedRetrieve` 融合检索内部，痕迹不可区分（只显示融合总数）；能力菜单「知识库（NMEM）」强制按钮映射到 `search_book`（等效假按钮）；全库页强制 nmem 时 `search_book` 被过滤 → 工具池收窄成**空池**（其他工具全被砍）。

## 需求

1. 所有检索类工具（search_book / web_search / academic_search / search_nmem）回填模型的 JSON **永不破损**；超预算按条均摊正文预算、丢尾部条目时如实记 `dropped` 计数。
2. nmem 成为一等工具 `search_nmem`：模型可主动调用（跨书全局知识库检索）、能力菜单强制可用（真实映射）、痕迹卡可见、两个对话模块（书内 AI 面板 + 全库对话页）均可用。
3. 预检索 trace 透明化：书内融合检索显示「命中 N 条 · nmem a / 本地 b」分解。

## 验收标准

- [ ] 20 条 × 800 字 content 的 search_book 结果：`JSON.parse(content)` 成功、`json.length <= 12000`、`dropped` 如实报告被丢条数
- [ ] `listBuiltinToolDefs(nmem.enabled)` 含 `search_nmem`；`FORCE_CAP_TO_TOOL.nmem === 'search_nmem'`
- [ ] `executeBuiltinTool('search_nmem')` 正常返回 sources + 可解析 payload；nmem 离线/未接线返回可行动 error
- [ ] 全库模式强制 nmem：工具池非空（含 search_nmem）
- [ ] 预检索命中时 trace summary 含 nmem/本地分解计数
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿

## 不做项

- 不拆 search_book 的 nmem/本地融合（预检索融合行为保持）
- 不改 provider 层每条 snippet 上限（web-search-service 不动）
- 不改 IPC 通道 / preload / global.d.ts（纯主进程内部接线 + UI 展示）
- 不做 nmem 检索的书内过滤参数（nmem API 无此能力）

## 影响范围 / 风险

`tool-registry.ts`（核心）、`chat-prompt.ts`（FORCE 映射）、`ai-service.ts`（接线+trace）、`aiHandlers.ts`（接线）、`ToolTraceCard.tsx`/`EvidencePanel.tsx`（展示）、`tests/toolAgent.test.ts`/`tests/ragOrchestration.test.ts`。
风险：`RESULT_CHAR_LIMIT` 8000→12000 增大工具消息体积（现代模型上下文无压力，prompt 60000 守卫仍在上游）；旧测试对工具名列表的断言需同步更新。回滚 = revert 两个 commit。
