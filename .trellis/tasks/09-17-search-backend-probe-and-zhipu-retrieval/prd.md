# 搜索渠道测试连接 + 智谱改纯检索提速 + 默认优先智谱

## Goal

1. **智谱联网搜索提速**：把当前「Chat + web_search 工具」改成智谱官方「Web Search API 纯检索」，消除「模型必须写完一整段回答才返回」的等待。
2. **默认优先走智谱**：auto 模式下智谱排最前，把用户快过期的智谱额度用掉。
3. **各搜索渠道可测试连接**：设置页「网页（外部搜索）」与「论文（学术检索）」每条渠道各给一个「测试连接」，显示耗时 / 命中条数 / 真实错误。

## Background（2026-09-17 静态取证）

- 网页搜索三条链，串行回退：Ollama Cloud `POST /api/web_search`（纯检索）→ 智谱 `zhipuSearch` → DuckDuckGo。
- **慢的根因**：`zhipuSearch`（[web-search-service.ts](../..//../electron/services/ai/web-search-service.ts) 约 L206-L275）走的是 `POST {baseUrl}/chat/completions`，`model: 'glm-4-flash'`，`tools: [{ type: 'web_search', web_search: { search_engine: 'search-pro' } }]`，`stream: false`。
  这是智谱归类为「Web Search in Chat / 问答增强」的形态——**不是搜索接口，是聊天接口挂了联网工具**：模型必须把整段回答生成完才一次性返回。耗时 = 检索 + 整段生成，普遍 8~20s，正好压在代码里的 20s 超时线上；超时后回退 DDG，用户体感就是"很久才回来且质量一般"。
- **三个疑点**（官方文档比对）：
  1. 引擎名传的是 `'search-pro'`（连字符）；官方取值为 `search_std` / `search_pro` / `search_pro_sogou` / `search_pro_quark` / `search_pro_jina`（下划线）→ 疑为无效值。
  2. 官方 FAQ 明确：web_search 工具 `enable` 参数默认为 `false`，需传 `true` 才真正开启联网；当前代码未传 `enable` → 疑为「画了联网的框、实际用自己的知识回答」。
  3. auto 模式串行回退：Ollama 20s → 智谱 20s → DDG 8s，最坏约 48s。
- **官方纯检索接口**：`POST https://open.bigmodel.cn/api/paas/v4/web_search`，body `{ search_query, search_engine, search_intent, count, search_recency_filter, search_domain_filter, request_id, user_id }`，返回 `search_result[]`：`{ title, content, link, media, icon, refer, publish_date }`。**无 LLM 生成层**，结构化结果可直接映射成 `WebSearchResult`，`content` 即 snippet，`publish_date` 可留作后续时效排序。
- **测试入口缺失**：目前只有 MCP 服务（`aiMcpProbe` / `ai:mcp:probe`）与嵌入模型（`aiEmbedTest` / `ai:embed:test`）有「测试连接」；网页搜索 4 条渠道（智谱 / Ollama / DDG / 论文源）**完全没有**，配完 Key 只能靠发一轮对话猜。
- **错误静默**：`ai-service.ts` 预取处 `webSearch(...).catch(() => [])` 把「全部渠道失败」的错误吞掉，`onWebSearch` 只能记到 `provider=auto 结果=0`，真实原因（401 / 余额不足 / 域名不通）不进日志也不进痕迹 → 违反项目「禁止静默吞错」硬规则。

## 用户拍板（2026-09-17）

- 测试连接覆盖：**智谱 + Ollama + DuckDuckGo + 论文源（Semantic Scholar / SciVerse）全都要**。
- 智谱这条链：**换成官方 `/web_search` 纯检索**。
- 「智谱很多、要到期、还没用完」= **额度快过期，想让搜索优先走智谱**。

## Requirements

- **R1 智谱改纯检索**：`zhipuSearch` 改为 `POST {baseUrl}/web_search`，body `{ search_query, search_engine: 'search_pro', count }`；把 `search_result[]` 映射为 `WebSearchResult`（`title` / `url=link` / `snippet=content` / `provider: 'zhipu'` / `sourceType: '智谱搜索'`）。`count` 用调用方 `maxResults`（接口上限 1~50，取 min(maxResults, 50)）。超时从 20s 收紧到 10s（纯检索无生成，10s 足够，失败快速回退）。**删除**随之无用的 `splitZhipuBlocks`（citation 切块只服务于旧的 chat 形态）。
- **R2 默认优先智谱**：`resolveProviderOrder` 的 `auto` 顺序改为 **智谱 → Ollama → DDG**（有哪个 Key 用哪个；智谱在前）。同步更新设置页「自动」选项与 `WEB_SEARCH_BACKENDS` 里 auto 的描述文案。显式选 `ollama` 的用户不受影响（仍 `['ollama','ddg']`）。
- **R3 测试连接（4 类渠道）**：新增单一 IPC `ai:websearch:test`，入参 `{ settings: AiSettings, backend: 'zhipu'|'ollama'|'ddg'|'semantic-scholar'|'sciverse' }`，用**表单当前值**（含未保存的 Key）发起一次真实检索（固定测试词如 `测试` / `artificial intelligence`），返回 `{ ok, provider, durationMs, resultCount, samples: string[], error? }`。设置页在智谱 / Ollama / DDG / Semantic Scholar / SciVerse 各条目旁各加一个「测试连接」按钮，展示 `可用 · N 条 · 1234ms` 或红色真实错误。
- **R4 错误可见**：预取处的 `webSearch(...).catch(() => [])` 不再静默——保留原始错误串，经 `onWebSearch` 记入 `logs.json`（`logService.warn`）并让痕迹 summary 能显示失败原因；测试连接同样把真实错误原样回传 UI。
- **R5 不动范围**：不改检索（nmem/向量）链路；不改论文源检索实现；不新增 Key 字段；不做引擎选择设置项（`search_pro` 用常量）；不动 `WebSearchResult` 结构（不加字段）。

## Acceptance Criteria

- [ ] 真机：设置 → 工具 → 网页（外部搜索）渠道选「智谱」填 Key → 点「测试连接」→ 显示真实耗时与命中条数（预期 1~4s 量级，明显快于改造前的 8~20s）；故意填错 Key → 显示 401/鉴权失败原文，而非"无结果"。
- [ ] 真机：渠道选「自动」且智谱 Key 已配 → 一轮对话触发联网，`logs.json` 出现 `provider=zhipu`，且总耗时较改造前显著下降。
- [ ] 真机：Ollama / DuckDuckGo / Semantic Scholar / SciVerse 四个测试按钮各自可点，能区分「通」「不通」与原因。
- [ ] 真机：把智谱 Key 改成非法值 → 预取日志与痕迹能看到失败原因（不再只显示 `结果=0`）。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿；单测覆盖：智谱 `search_result[]` → `WebSearchResult` 映射、auto 优先级顺序（智谱在 Ollama 前）、显式渠道不回归、无 Key 时错误提示可读。

## IPC / 契约变化

- 新增通道 `ai:websearch:test`，三方同步：`electron/ipc/aiHandlers.ts`（handler）↔ `electron/preload.ts`（`aiWebSearchTest`）↔ `src/global.d.ts`（`window.api` 类型）。
- `AiSettings['webSearch']` 类型**不变**（不新增字段）。
- 渲染层：`src/components/settings/ai/ToolsSection.tsx` 新增测试按钮与状态。

## 不做项

- 不做搜索渠道的引擎选择器（`search_std` / `search_pro_*` 不设配置项）。
- 不做搜索结果缓存 / 并发竞速（多渠道路由改造）；不引入 `publish_date` 时效排序。
- 不改论文源（Semantic Scholar / SciVerse）的检索实现，只加测试入口。
- 不动书内检索 `combinedRetrieve` 与全库检索 `retrieveGlobal`。

## 风险与回滚

- 智谱接口形态变更属**外部契约**：若 `/web_search` 在用户账号下不可用（未开通 / 权限不足），`zhipuSearch` 会抛错并被现有回退链接住（→ Ollama → DDG），不会白屏；测试连接会把原文错误直接暴露。回滚 = revert 该切片，旧 chat 形态仍在 git 历史。
- R2 改优先级：若智谱额度耗尽，会比改造前多一次失败往返（10s），故 R1 的超时收紧（20s→10s）是配套项，两者必须同一 commit 落地。
- 每切片独立 commit，可单独回滚；单测兜底 `resolveWebSearchHttpBackend` 既有行为不回退。

## 切片（= commit 顺序）

1. **S1 智谱纯检索 + auto 优先级**：`web-search-service.ts`（`zhipuSearch` 重写、删 `splitZhipuBlocks`、超时 10s、`resolveProviderOrder` 顺序）、`src/webSearch.ts`（auto 描述文案）、`ToolsSection.tsx`（auto 选项文案）+ `tests/webSearchService.test.ts` 新增映射与顺序用例。commit。
2. **S2 测试连接**：`aiHandlers.ts` 新增 `ai:websearch:test` + `preload.ts` + `global.d.ts` + `ToolsSection.tsx` 5 个按钮与状态展示。commit。
3. **S3 错误可见 + 验证**：`ai-service.ts` 去掉静默 `catch`、错误进日志与痕迹 + typecheck/lint/test + 真机亲测 + 用户验收。commit。