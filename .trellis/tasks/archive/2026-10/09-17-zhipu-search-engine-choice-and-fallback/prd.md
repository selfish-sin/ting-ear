# 智谱搜索：引擎可选 + 摘要加长 + 额度耗尽轮换到其他智谱引擎

## Goal

把已购的智谱搜索套餐在过期前用掉，且用得明白：

1. **引擎做成设置项**：可选 `search_pro` / `search_pro_sogou` / `search_pro_quark` / `search_std`（默认 `search_pro`），而非写死。
2. **摘要加长**：请求体带 `content_size: 'high'`，拿到更长正文，减少「点进去才知道讲了啥」。
3. **额度耗尽轮换**：某个引擎失败或 0 条时，**先续到其他智谱引擎**，而不是直接掉到 Ollama / DDG。

## Background（2026-09-17 官方文档 + 账户账单核实）

**账户额度（用户提供，均 2026-10-02 17:17:26 到期）**
- `search_pro`：250 次
- `search_pro_quark` + `search_pro_sogou`：**共享** 250 次
- `search_std`：476 次
- 官方定价：std 0.01 / pro 0.03 / sogou 0.05 元每次

**接口事实**（`POST {baseUrl}/web_search`）
- body：`search_engine`(四枚举) / `search_query`(≤70 字符) / `search_intent`(bool，默认 false) / `count` / `content_size`(`medium` 默认 | `high`) / `search_domain_filter` / `search_recency_filter`
- **坑 1**：`search_pro_sogou` 的 `count` 只接受 **10/20/30/40/50**；其余引擎 1~50。当前代码发的是 `maxResults`（UI 上限 10，默认 5）→ 选 sogou 时 5 不是合法值。
- **坑 2**：`content_size: 'high'` 四引擎都支持（当前未传，拿的是 medium 摘要）。
- **坑 3**：错误形态是 HTTP 200 + `{ error: { code, message } }`（4xx 同结构），已在上一任务里拦住。
- quark 特长：约 3000 字长全文，覆盖 95% 网页；sogou 特长：腾讯生态 + 知乎，百科/医疗垂直强。

**上游现状（上一任务的产物，本任务在其上叠加）**
- [web-search-service.ts](../../../electron/services/ai/web-search-service.ts) 的 `zhipuSearch` 已改纯检索，但 `search_engine` **写死 `'search_pro'`**，且失败即整条链结束。
- 设置项 `webSearch` 有 `backend` / `maxResults` / `zhipuApiKey` / `zhipuBaseUrl`，**没有引擎选项**。
- `ai:websearch:test` 已能真打一次各渠道（智谱分支直接调 `zhipuSearch`）。

## Requirements

- **R1 引擎可选**：新增设置项 `webSearch.zhipuEngine`，四选一，默认 `search_pro`。改动三方同步：`src/aiSettings.ts`（`AI_DEFAULTS` + 深合并归一化）、`src/global.d.ts`（类型）、`src/components/settings/ai/ToolsSection.tsx`（智谱条目下的下拉）。引擎元数据（id/label/说明）单点定义在 `src/webSearch.ts`。
- **R2 摘要加长**：`zhipuSearch` 请求体加 `content_size: 'high'`，并显式传 `search_intent: false`（文档标注该字段 required、默认 false；显式传避免因缺字段被拒，同时不做查询改写以保住 1~4s 延迟）。
- **R3 count 合法化**：`normalizeZhipuCount(count, engine)` —— `search_pro_sogou` 向上取整到 10/20/30/40/50（5 → 10），其余引擎 clamp 到 1~50。避免选中 sogou 直接 400。
- **R4 智谱内轮换**：新增 `zhipuSearchCascade(query, maxResults, config, signal, engines)`，按 `resolveZhipuEngineOrder(主引擎)` 顺序（主引擎在前，其余按质量降序 `sogou → quark → std`）依次尝试；**任一引擎抛错或返回 0 条就推进下一个**；返回 `{ results, engine?, errors }`。`webSearch` 的 zhipu 分支改走 cascade，四个引擎全挂时才按原逻辑回退 Ollama / DDG。
- **R5 引擎可见（可诊断）**：`WebSearchResult` 新增可选字段 `providerDetail?: string`（= 实际服务引擎）；`ai-service` 组装 `onWebSearch` 的 provider 标签时带上（`zhipu(search_pro_sogou)`），使 `logs.json` 能看出**是哪个引擎吃掉了额度**。`ai:websearch:test` 的智谱分支改走 cascade，返回体加 `engine`，UI 显示 `可用 · search_pro_sogou · 10 条 · 1200ms`。

## Acceptance Criteria

- [ ] 设置 → 工具 → 网页（外部搜索）→「渠道与 Key 配置」里能看到「智谱引擎」下拉，四选项带定价/特长说明；保存后重开设置页选中项不丢。
- [ ] 真机：智谱引擎选 `search_pro_sogou` → 点「测试连接」→ **不报 400**，成功且提示里能看到实际引擎名（预期 `search_pro_sogou`）。
- [ ] 真机：引擎选 `search_pro`，在 `search_pro` 额度耗尽（或临时把 Key 换成本次仍可调但无权限的场景）时，一次联网搜索能自动落到其他智谱引擎并返回结果，`logs.json` 的 provider 带实际引擎名；**不直接掉到 DDG**。
- [ ] 单测覆盖：`normalizeZhipuCount`（5 → sogou 10；1 → sogou 10；45 → sogou 50；非 sogou 保持 5）、`resolveZhipuEngineOrder`（主引擎在首位且不重复；非法值回落 `search_pro`）、`normalizeZhipuEngine`、`mergeAiSettings` 默认值与归一化。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿。
- [ ] 一句话代价说清：最坏情况变成「4 个智谱引擎各自超时」→ 在 prd 风险节写明，且每次尝试的超时仍为 10s／引擎（不叠加成无限等待）。

## IPC / 契约变化

- **无新增 IPC 通道**。`ai:websearch:test` 返回体加字段 `engine?: string` → 三方同步：`electron/ipc/aiHandlers.ts`（`WebSearchProbeResult`）↔ `electron/preload.ts`（类型透传，通常无需改）↔ `src/global.d.ts`（`window.api` 的 `aiWebSearchTest` 返回类型）。
- `AiSettings['webSearch']` 新增 `zhipuEngine`，`electron` 侧读同一份类型。
- `WebSearchResult` 新增可选 `providerDetail`（向后兼容，不传则行为不变）。

## 不做项

- **不做长期引擎选型**（用户原话：「我还没想好这个搜索引擎应该用什么服务啊？…当前还是先把这个已经购买的套餐用完再说」）→ 只把已购四引擎做成可选 + 轮换。
- 不动 Embedding-3 资源包（用户选「暂不动」）。
- 不做引擎自动探测/健康检查缓存（不记「哪个引擎挂了」，每次独立尝试；额度耗尽无官方错误码，识别不可靠）。
- 不改 `search_domain_filter` / `search_recency_filter`（无需求）。
- 不改论文源、不改书内检索、不改 MCP。
- 不做额度计数/计费面板（本地记不准，官方控制台才是准的）。

## 风险与回滚

- **延迟叠加**：轮换 = 最多 4 次尝试 × 10s 超时 = 最坏约 40s。缓解：cascade 只在**前一个失败/0 条**时才继续，正常路径仍是 1~4s；每次尝试独立 10s 超时（不共享总预算），避免慢引擎把整条链拖死。若验收发现体感差，回滚 R4（cascade 换回单引擎）即可，R1~R3 独立成立。
- **`content_size: 'high'` 变慢/变长**：返回正文更长（可能数千字/条），会挤占上下文。缓解：现有 snippet 截断（3000 字/条）与 `maxResults` 上限（10）不变；若上下文压力大，回滚点就是这一行。
- **备用引擎语义差异**：`search_std` 返回字段与 pro 同构（`title/content/link`），映射函数不变，无解析风险。
- 回滚粒度：每切片独立 commit，可单独 revert；`zhipuEngine` 是新增可选字段，旧配置文件缺字段时 `mergeAiSettings` 补默认值，不炸。

## 切片（= commit 顺序）

1. **S1 引擎元数据 + 服务层**：`src/webSearch.ts`（`ZhipuSearchEngineId` / `ZHIPU_SEARCH_ENGINES` / `DEFAULT_ZHIPU_ENGINE` / `normalizeZhipuEngine` / `resolveZhipuEngineOrder`）+ `web-search-service.ts`（`zhipuSearch` 收 engine 参数、`content_size: high`、`search_intent: false`、`normalizeZhipuCount`、新增 `zhipuSearchCascade`、`WebSearchResult.providerDetail`、`webSearch` 走 cascade）+ 单测。commit。
2. **S2 设置项三方同步**：`src/global.d.ts`（`zhipuEngine`）+ `src/aiSettings.ts`（默认值 + 归一化）+ `ToolsSection.tsx`（下拉）+ `ai-service.ts`（透传 `zhipuEngine`、provider 标签带 `providerDetail`）+ 单测。commit。
3. **S3 测试连接体现引擎 + 门禁 + 亲测**：`aiHandlers.ts`（智谱分支走 cascade、`WebSearchProbeResult.engine`、`global.d.ts` 返回类型）+ `ToolsSection.tsx` 展示 + typecheck/lint/test/build + 真机亲测。commit。