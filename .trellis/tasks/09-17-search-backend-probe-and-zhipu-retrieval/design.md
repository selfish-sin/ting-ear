# Design（M1 · 一页）

## 架构与改动面

```
渲染层 ToolsSection.tsx
  ├─ 测试按钮 ──► window.api.aiWebSearchTest({ settings, backend })
  │                 │
主进程 aiHandlers.ts │
  ipcMain.handle('ai:websearch:test') ──► 复用 web-search-service 的渠道函数
                                            （zhipuSearch / ollamaSearch / ddgSearch
                                             / semanticScholarSearch / sciverseMetaSearch）
  ai-service.ts 预取 ──► webSearch() ──► resolveProviderOrder(auto: zhipu→ollama→ddg)
```

**关键设计：测试按钮复用「真实检索函数」，不另写一套探测逻辑。**
理由：MCP 的 `aiMcpProbe` 是独立探测（协议握手），但搜索的"通不通"只能靠真打一次；另写一套探测等于把渠道逻辑实现两遍，正是项目明令禁止的 leaky pipeline。做法是把 5 个渠道函数各加一个薄封装调用点，测试与正式链路共用同一段代码——测试通过 ⇒ 正式链路参数也正确。

## 契约（新增 IPC）

```ts
// src/global.d.ts + electron/preload.ts
aiWebSearchTest: (payload: {
  settings: AiSettings
  backend: 'zhipu' | 'ollama' | 'ddg' | 'semantic-scholar' | 'sciverse'
}) => Promise<{
  ok: boolean
  provider: string
  durationMs: number
  resultCount: number
  samples: string[]      // 前 3 条标题，给用户"确实搜到了"的实感
  error?: string         // 真实错误原文（401 / 域名不通 / 无结果）
}>
```

- 入参带 `settings`（沿用 `aiEmbedTest` 既有形态）：**测的是表单当前值**，含未保存的 Key，用户不必先保存再测。
- `backend` 用联合字面量而非布尔组，避免 5 个近乎重复的通道。
- 测试词常量 `'test'`（论文源用 `'machine learning'`，中文词在 S2 命中差）。

## 智谱接口改造

| 项 | 改造前 | 改造后 |
|---|---|---|
| 端点 | `POST /chat/completions` | `POST /web_search` |
| 参数 | `model` + `tools[web_search]` + `stream:false` | `search_query` + `search_engine:'search_pro'` + `count` |
| 结果 | `choices[0].message.content` + `citations[]` → 需 `splitZhipuBlocks` 切块拼装 | `search_result[]` 直接映射：`title` / `link→url` / `content→snippet` |
| 是否含 LLM 生成 | 是（慢的根因） | 否（纯检索） |
| 超时 | 20s | 10s |

映射后 `WebSearchResult` 结构不变 → 下游 `toWebSourceRefs` / `formatWebToolResult` / 证据面板**零改动**。

## 实现顺序（= commit 切分）

同 prd 的 S1 / S2 / S3。S1 与 S2 无依赖，但按顺序做（S1 先落地才能让 S2 的测试按钮测出新形态）。

S1 内部顺序：
1. `zhipuSearch` 重写 + 超时 10s + 删 `splitZhipuBlocks`
2. `resolveProviderOrder` auto 顺序调整
3. `src/webSearch.ts` `WEB_SEARCH_BACKENDS` auto 描述 + `ToolsSection.tsx` `<option value="auto">` 文案
4. `tests/webSearchService.test.ts`：新增智谱映射用例 + auto 顺序用例

S2 内部顺序：
1. `aiHandlers.ts` handler（复用渠道函数，测词常量、`AbortController` 5s~10s 超时、错误原样回传）
2. `preload.ts` + `global.d.ts` 三方同步
3. `ToolsSection.tsx`：抽一个 `probeChannel(backend)` 局部函数 + 复用一个状态 map（沿用 `mcpProbe` 的 `AsyncState` 形态），5 个按钮

## 回滚

每切片独立 commit。S1 回滚 = revert（旧 chat 形态在 git 历史）；S2 回滚 = revert（纯新增通道 + 新按钮，无存量调用方）；S3 回滚 = revert（只影响日志与痕迹文案）。

## 风险

- `/web_search` 若在用户账号未开通 → S1 上线后智谱链直接失败回退。**S2 的测试按钮正好是这条风险的验证手段**，故 S1、S2 必须在同一轮收尾，不能只上 S1。
- 收紧到 10s：纯检索正常 1~4s，若真机出现偶发超时，回退链仍在（不阻断对话），可回调常量。