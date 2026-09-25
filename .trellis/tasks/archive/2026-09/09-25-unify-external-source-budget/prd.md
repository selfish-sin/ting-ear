# 外部数据源统一预算策略（不止联网）

## Goal

上一任务（`09-25-web-tool-result-budget-and-display`）只修了**联网工具路径**。用户指出：
「不光是联网，其他的各种需要来自外部数据源的检索，应该都要符合这样的原则。」
本任务把已拍板的预算原则收敛为**单点共享实现**，并覆盖所有外部数据进模型上下文的路径。

## 审计（2026-09-25，逐路径取证）

| # | 路径 | 位置 | 现状 | 判定 |
|---|---|---|---|---|
| 1 | 工具：`search_book` / `search_nmem` | `tool-registry.ts` → `fitToolPayload` | 保条数优先 + 头尾分保 | ✅ 已合规 |
| 2 | 工具：`web_search` / `academic_search` | 同上 | 同上（上任务刚修） | ✅ 已合规 |
| 3 | 工具：**MCP**（任意外部服务） | `mcp-host.ts` `clip()`：`text.slice(0, max) + '…(已截断)'` | **纯头部硬切**；且自己定义 `RESULT_CHAR_LIMIT = 12000`（与 tool-registry 的 20000 **不同源不同值**） | ❌ 违反原则 + 违反「单点定义」 |
| 4 | 预取：书内证据（nmem/本地向量） | `chat-prompt.ts` `sourcePrompt`：`source.content.trim().slice(0, remaining)`，剩余用尽 `break` | **纯头部硬切 + 切开句子 + 先到先吃满、后面的整条丢弃** | ❌ 违反原则 |
| 5 | 预取：联网 / 学术 | `chat-prompt.ts` `scaleWebResults`：`snippet.slice(0, Math.max(60, room - 300))` | **纯头部硬切**；条数按原始长度试算 → 长片段时只塞得进 1~2 条 | ❌ 违反原则 |
| 6 | 预取：web/学术渲染 | `chat-prompt.ts` `webResultsPrompt` | 原样塞 snippet（3000 字 × N），靠 #5 兜底 | ⚠️ 由 #5 修复覆盖 |
| 7 | 当前章全文 / 全书大纲层 | `fullTextPrompt` / `bookOutlinePrompt` / `buildPromptMessages` 丢弃顺序 | 按**层**整体丢弃（非条目级裁剪） | 内部数据，非检索结果，本轮不动 |

进一步核查：`ai-service.ts` 的 MCP 分支（`resultContent = result.content` 直接回填 `working`）无额外裁剪 —— 修 #3 即可覆盖。

## Requirements

- **R1 单点共享实现**：新增 `electron/services/ai/text-budget.ts`（纯模块，无依赖），承载全部预算常量与算法：
  - 常量：`RESULT_CHAR_LIMIT = 20000`、`PER_ITEM_BUDGET_CHARS = 2000`、`PER_ITEM_HEAD_RATIO = 0.7`、
    `PER_ITEM_MIN_CHARS = 300`、`PER_ITEM_CAP_CHARS = 4000`
  - `clipTextHeadTail(text, max)`：短文本原样；超长留头 70% + 尾 30%，截断点吸附换行/句末，
    中间插 `…（此处省略 N 字）…`（计入预算）；不变量「长度 ≤ max」
  - `perItemBudget(count, limit)`：`min(2000, max(300, (limit-800)/count))` —— 「保条数优先」的单点表达
  - `fitToolPayload(items, plan, build, limit)`：JSON 装配（保条数 + 头尾分保 + `dropped` 如实报告）
- **R2 `tool-registry.ts`**：删除本地常量与 `clipTextHeadTail` 实现，改从 `text-budget` 引用；
  对既有导入方（测试 / `mcp-host`）保持 re-export 兼容。
- **R3 `mcp-host.ts`**：删除本地 `RESULT_CHAR_LIMIT` 与 `clip()` 的头部硬切，改 `clipTextHeadTail(…, RESULT_CHAR_LIMIT)`
  （与工具路径同档）；导出 `formatMcpToolResult` 供单测。
- **R4 `chat-prompt.ts` `sourcePrompt`**：改为 `perItemBudget(sources.length, maxContextChars)` 算单条预算 +
  `clipTextHeadTail` 裁剪，**条目全保留**（仅在压到下限仍不够时才丢尾部条目），
  不再「先到先吃满、后面的整条丢弃」，也不再切开句子。
- **R5 `chat-prompt.ts` `scaleWebResults`**：改为按 `perItemBudget` 逐条裁剪后再试算总长，
  极端情况下才从尾部丢条；`digest` 保留。
- **R6 测试**：`perItemBudget` 边界；`sourcePrompt` 保全部条目 + 含省略标记；
  `scaleWebResults` 保条数；`formatMcpToolResult` 超长走头尾分保；既有 `toolAgent` 测试不回归。
- **R7 文档**：`CONTEXT.md` 文件索引新增 `text-budget.ts` + 行为说明；`.trellis/spec/ai-sidebar.md` §8.5
  明确「所有外部数据源路径」都用同一套预算（含 MCP / 预取证据）。

## Acceptance Criteria

- [ ] 单测：`perItemBudget(5, 20000) === 2000`、`perItemBudget(20, 3000) === 300`（下限）、`perItemBudget(6, 12000) < 2000`。
- [ ] 单测：`buildPromptMessages` 注入 8 条书内证据（每条 3000 字，`maxContextChars=12000`）→
      `<book-evidence>` 里 **8 条全在**、每条 ≤ ~1866 字、含「此处省略」。
- [ ] 单测：`scaleWebResults` 路径（预算守卫触发）下 web 结果保条数、含省略标记。
- [ ] 单测：`formatMcpToolResult` 超长结果含「此处省略 N 字」且头尾都在（不再 `…(已截断)` 头部硬切）。
- [ ] 全仓仅 `text-budget.ts` 定义预算常量（`rg "RESULT_CHAR_LIMIT"` 只在 text-budget 与 re-export 处出现）。
- [ ] `npm run typecheck` / `lint` / `npm test` / `npm run build` 全绿。
- [ ] 真机：MCP 工具返回超长内容时不炸上下文，痕迹/回答里能看到省略标记。
  （无 MCP 服务时可跳过，以单测为准）

## 不做项

- 不改 `fullTextPrompt` / `bookOutlinePrompt` / `buildPromptMessages` 的**按层丢弃**顺序（内部数据，非检索结果）。
- 不改 `retrieval.maxContextChars`（12000）与 `maxResults`（5）的默认值——它们是用户可配设置项。
- 不做 Anthropic 式「清除历史旧工具结果」（`clear_tool_uses`）。
- 不做 VFS/offload 存储 + 句柄回读。
- 不改 MCP 工具**定义**（`toOpenAiTools`）与协议实现，只管结果裁剪。

## 风险与回滚

- **MCP 结果变大**：12000 → 20000（与工具路径同档），MCP 常返回结构化长文本，头尾分保后模型可读性更好。
  回滚点 = `mcp-host.ts` 的调用参数。
- **预取证据形态变化**：书内证据从「首条可吃满 12000 字」变成「每条 ≤2000 字、全部保留」——
  信息更均衡但单条更短。若某场景依赖「首条全文」，回滚点 = `sourcePrompt` 单函数。
- **JSON 不变量**：`fitToolPayload` 逻辑不变（只搬家 + 复用），既有 `toolAgent` 测试继续作为守护。
- 全部改动为纯函数/局部替换，无 IPC、无数据结构变化，可单文件 revert。

## 切片（= commit 顺序）

1. **S1 共享模块**：新增 `text-budget.ts`；`tool-registry` / `mcp-host` 改为复用（含 re-export）+ 单测。commit。
2. **S2 预取路径**：`chat-prompt` 的 `sourcePrompt` / `scaleWebResults` 改用共享策略 + 单测。commit。
3. **S3 文档回写**：`CONTEXT.md` 文件索引 + 行为段落 + spec §8.5 扩写。commit。
