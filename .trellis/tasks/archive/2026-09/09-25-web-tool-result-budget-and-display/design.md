# 技术设计：联网工具结果预算与来源展示

## 1. 链路定位

```
agent.mode=auto（默认）
  → AiService.chatWithAgent
  → prefetchEvidence（allowExternal=false，不预检索联网）
  → 模型第一轮 tool_call: web_search
  → executeBuiltinTool('web_search', ...)            ← 本次改动点 A（接综合层）
      → webSearch() → WebSearchResult[]（snippet ≤3000）
      → summarizeWebResults()（新，aux 引擎，3s 超时降级）
      → formatWebToolResult() → fitToolPayload()      ← 本次改动点 B（预算/截断）
  → working.push({ role:'tool', content })（回填模型的正文）
  → makeToolTrace(...) → clipToolResult()             ← 本次改动点 C（trace 上限）
  → 前端 ToolTraceCard → EvidencePanel.WebChip        ← 本次改动点 D（编号列表）
```

预取路径（`agent.mode='prefetch'`）不动：`webResultsPrompt` + `scaleWebResults`。

## 2. 后端设计

### 2.1 常量（`tool-registry.ts`）

| 常量 | 旧 | 新 | 依据 |
|---|---|---|---|
| `RESULT_CHAR_LIMIT` | 12000 | **20000** | ≈10k token，仍比 Anthropic `clear_tool_uses` 默认 50k token 阈值保守 5 倍 |
| `PER_ITEM_BUDGET_CHARS` | —（隐含 4000 cap） | **2000** | 单条预算上限，头 1400 + 尾 600 |
| `PER_ITEM_HEAD_RATIO` | — | **0.7** | 与 OpenClaw 头主/尾 0.3 一致 |
| `PER_ITEM_MIN_CHARS` | 300 | 300（不变） | 均摊下限，低于它才丢条 |
| `PER_ITEM_CAP_CHARS` | 4000 | 4000（不变） | 硬顶（2000 预算下不触发，防未来调参越界） |

### 2.2 `clipTextHeadTail(text, max)`（新，导出）

```
text.length <= max            → 原样
否则:
  markRoom = len(`\n…（此处省略 {text.length} 字）…\n`)   // 用 text.length 当上界，位数只会更小，安全
  budget   = max - markRoom
  headLen  = floor(budget * 0.7)
  tailLen  = budget - headLen
  headEnd  = headLen 吸附到最近 \n / 。/ .（回退 ≤40 字，只减不增）
  tailStart= len - tailLen 吸附到其后最近 \n / 。（前进 ≤40 字，只减不增）
  omitted  = len - headEnd - (len - tailStart)
  return text[0..headEnd] + mark(omitted) + text[tailStart..]
```

不变量：返回值长度 **≤ max**（JSON 预算可信）。

### 2.3 `fitToolPayload` 策略（改）

```
per = min(PER_ITEM_CAP_CHARS, PER_ITEM_BUDGET_CHARS, max(PER_ITEM_MIN_CHARS, floor((limit-800)/count)))
shaped = kept.map(item => withText(item, clipTextHeadTail(textOf(item), per)))
json = JSON.stringify(build(shaped, dropped))
超限 → count-1 重试（保条数优先：只有压到 300 仍放不下才丢尾部条目）
全丢仍超 → 合法 error JSON（保持）
```

效果对照（`maxResults=5`，智谱 `content_size:high` 单条 3000 字）：

| | 旧 | 新 |
|---|---|---|
| 模型看到条数 | 4（丢 1 条） | **5** |
| 单条内容 | 前 2800 字（尾部丢） | 头 ~1400 + 尾 ~600（中间省略，尾部结论保住） |
| 总字符 | ≈12000 | ≈10000（5×2000） |

### 2.4 综合层接入（改）

`web_search` 分支：

```ts
const results = await webSearch(...)
if (shouldSynthesize(results)) {
  const outcome = await summarizeWebResults(results, resolveEngine(ctx.settings, 'aux'), ctx.signal)
  // outcome.reason 走 onWebSearch 日志（沿用 09-17 的可见性约定，不静默）
}
return formatWebToolResult(results, '联网搜索')
```

- `resolveEngine` 从 `./ai-config` 取（与 `ai-service` 同源，避免第二份实现）。
- `summarizeWebResults` 内部已处理超时/失败降级；只有 `signal.aborted` 时上抛（由上层取消逻辑处理）。
- `formatWebToolResult` 的 build 增加 `digest`（`WebSearchResult.digest` 按 `index` 映射，
  `assignWebCiteKeys` 不改 index，可直接用 `source.index` 回查原 results 数组）。

### 2.5 trace 上限（`tool-trace-utils.ts`）

`TOOL_RESULT_STORE_LIMIT` 4000 → **12000**（与工具结果预算同量级；超出仍写「已截断，共 N 字」）。

## 3. 前端设计

### 3.1 `EvidencePanel`：胶囊 → 编号列表

新增 `WebSourceList({ sources, academic })`：

```
[W1] 标题（粗体，可点开链接）
     摘要（line-clamp 或 max-h + overflow-y-auto，whitespace-pre-wrap）
     域名 · 类型 · provider · 时间        [打开原始链接 ↗]
```

- 用在三处：tool trace 的 `renderHits`（`web_search` / `academic_search`）、展开详情的「联网搜索」/「学术检索」段。
- `WebChip` 保留给**头部 chips 行**（`[W2]` 引用跳转用）？——不保留：chips 行只显示计数徽标，
  来源明细统一走列表，避免两套展示。
  → 结论：删除 `WebChip`，列表项内联 `SourcePopover` 的详情语义（标题/摘要/链接直接铺开）。
- 编号取 `source.citeKey || 'W' + index`，与模型回答里的 `[W1]` 对齐（这是"看得清哪 5 条"的关键）。
- 四态：0 条时列表不渲染（已有"已调用联网，但未命中可用结果"文案兜底）。
- 中文文案、Tailwind token、`cn()`（遵守 `ai-sidebar.md` §7）。

### 3.2 数据流

无需改 `AiWebSourceRef`（已有 `title/url/snippet/provider/sourceType/fetchedAt/citeKey/index`）。
`EvidencePanel.webSources` 已接收完整列表（`clipToolResult` 只裁 trace.result 字符串，不影响 `webSources`）。

## 4. 测试计划

- `tests/toolAgent.test.ts`（既有 `runFitPayloadTest`）
  - 更新：宽预算用例断言每条 ≤2000（原 ≤4001）且无 `dropped`；
  - 新增：5×3000 字 + 20000 预算 → 5 条全在、无 dropped、每条含「此处省略」；
  - 新增：`clipTextHeadTail` 单元（短文本原样 / ≤max / 首尾都在 / 省略字数正确）；
  - 保留：20 条紧预算丢条 + `count+dropped=20`。
- 新增/扩展：`web_search` 工具在综合层生效时 JSON 带 `digest`（用 stub 引擎，参考 `webSynthesis` 测试的假 config）。
- `tests/aiComponents.test.ts`：`EvidencePanel` 渲染 `[W1]` 编号 + 标题 + 摘要。

## 5. 回滚

| 改动 | 回滚点 |
|---|---|
| 预算/截断 | `RESULT_CHAR_LIMIT`、`PER_ITEM_BUDGET_CHARS` 常量；`clipTextHeadTail` 单独函数可回退为 `clipText` |
| 综合层 | `executeBuiltinTool` web 分支那一次调用（删掉即回到原文直塞） |
| trace 上限 | `TOOL_RESULT_STORE_LIMIT` |
| 前端列表 | `EvidencePanel.tsx` 单文件 revert（数据结构未变） |

## 6. 调研来源（2026-09-25）

- Anthropic Engineering, *Effective context engineering for AI agents*（2025-09-29）
  <https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>
  —— attention budget / context rot / just-in-time / sub-agent 摘要（1–2k token）。
- Anthropic Platform Docs, *Context editing*：`clear_tool_uses_20250919` 默认
  `trigger: 50000 input_tokens` / `keep: 5 tool_uses`。
  <https://platform.claude.com/docs/en/build-with-claude/context-editing>
- Cherry Studio `@cherrystudio/ai-core` `core/context/truncator.ts`（`truncateToolResults` /
  `computeHeadTailExcerpt`）：head/tail 分保、行边界吸附、`--- truncated (N lines, M chars total) ---`、
  可选 VFS offload + 句柄回读。
- OpenClaw `truncateToolResultText`：head + tail（尾部 0.3 预算，尾部重要时优先保尾）。
- OpenAI, *Function calling* 官方指南（经中文转载核对）：只约束 tools 数量（≤20）与参数描述计费，
  **未**约束工具返回结果长度。
