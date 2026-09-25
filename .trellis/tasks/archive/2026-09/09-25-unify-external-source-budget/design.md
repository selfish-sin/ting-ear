# 技术设计：外部数据源统一预算

## 1. 模块与依赖

```
                 ┌──────────────────────────┐
                 │ text-budget.ts（新，纯）  │
                 │ 常量 + clipTextHeadTail   │
                 │ + perItemBudget           │
                 │ + fitToolPayload          │
                 └───────┬─────────┬────────┘
                         │         │
        ┌────────────────┘         └──────────────┐
        ▼                                          ▼
  tool-registry.ts                            chat-prompt.ts
  （内置工具结果装配）                          （预取证据注入）
        ▲
        │ import type
  mcp-host.ts（MCP 结果）──┐
        │                 │
        └─────────────────┘ 也直接 import text-budget
```

- `text-budget.ts` **不 import 任何模块**（只有类型可来自 `src/global` 之外无依赖），
  因此 `tool-registry ↔ chat-prompt ↔ mcp-host` 之间不会新增环。
- `tool-registry` 继续 re-export `clipTextHeadTail` / `fitToolPayload`，兼容既有导入方
  （`tests/toolAgent.test.ts`、`mcp-host`）。

## 2. 算法（唯一实现）

```ts
perItemBudget(count, limit) = clamp(floor((limit - 800) / count), 300, min(2000, 4000))
clipTextHeadTail(text, max):
  text.length <= max → 原样
  否则 head = 70% × (max - markRoom)，tail = 其余；截断点吸附 \n / 。（只减不增）
  中间插 `…（此处省略 N 字）…`（计入 max）；不变量：返回长度 ≤ max
fitToolPayload(items, plan, build, limit):
  per = perItemBudget(items.length, limit)（考虑 PER_ITEM_CAP_CHARS 硬顶）
  逐条 clipTextHeadTail → JSON.stringify(build(kept, dropped))
  超限 → 从尾部丢条重试（保条数优先的最终降级）→ 全丢仍超 → 合法 error JSON
```

## 3. 各路径改造点

| 文件 | 函数 | 改法 |
|---|---|---|
| `text-budget.ts` | 新增 | 承载常量 / `perItemBudget` / `clipTextHeadTail` / `fitToolPayload` |
| `tool-registry.ts` | 顶部 | 删本地常量与实现；`import { … } from './text-budget'` + `export { clipTextHeadTail, fitToolPayload }` |
| `mcp-host.ts` | `clip()` | 删本地 `RESULT_CHAR_LIMIT`/`clip`；`formatMcpToolResult(result)` 后调 `clipTextHeadTail(text, RESULT_CHAR_LIMIT)`；导出 `formatMcpToolResult` 供单测 |
| `chat-prompt.ts` | `sourcePrompt` | `per = perItemBudget(sources.length, maxContextChars)` → 每条 `clipTextHeadTail(content, per)`；条目全保留，超出 budget 时才丢尾部条目 |
| `chat-prompt.ts` | `scaleWebResults` | 先 `per = perItemBudget(webResults.length, room)` 逐条裁剪（保留 `digest`）再试算；仍超才丢尾条 |

## 4. 不变量（改后仍需成立）

1. 任何返回给模型的字符串都不得是「序列化后又被切断」的 JSON（`fitToolPayload` 保持只裁正文）。
2. `parsed.count + (parsed.dropped || 0) === items.length`（丢条必须如实计数）。
3. 单条裁剪结果长度 ≤ 预算（`clipTextHeadTail` 的数学保证）。
4. 预取证据条数不再随前缀长度塌缩：相同预算下条目数由 `perItemBudget` 决定，与顺序无关。

## 5. 测试

- `tests/toolAgent.test.ts`：既有 `fitToolPayload` / `clipTextHeadTail` 断言不变（验证 re-export 与行为一致）；
  新增 `perItemBudget` 边界与 `formatMcpToolResult` 头尾分保。
- `tests/ragOrchestration.test.ts`：`buildPromptMessages` 注入 8 条长书内证据 →
  断言 `<book-evidence>` 含全部 8 条 `来源 [n]` 且含「此处省略」；
  另测预算守卫触发时 web 层保条数。
- 既有 `vectorStore` / `globalRetrieval` 测试不应受影响（未改检索）。

## 6. 回滚

| 改动 | 回滚点 |
|---|---|
| 共享模块 | 单文件删除 + 两处 import 还原（同一 commit 内） |
| MCP 裁剪 | `mcp-host.ts` 一行调用 |
| 预取证据 | `sourcePrompt` 单函数 |
| 预取 web | `scaleWebResults` 单函数 |
