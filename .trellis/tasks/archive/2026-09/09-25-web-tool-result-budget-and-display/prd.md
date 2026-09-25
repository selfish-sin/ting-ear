# 联网搜索工具结果预算与来源展示优化

## Goal

默认 `agent.mode='auto'` 下联网搜索走**按需工具** `web_search`（不是预取，见
[chat-prompt.ts](../../../electron/services/ai/chat-prompt.ts) 的 `shouldPrefetchExternalEvidence`：
只有 `prefetch` 模式才预检索）。该路径的工具结果由
[tool-registry.ts](../../../electron/services/ai/tool-registry.ts) 的 `fitToolPayload` 装配后回填模型，
当前策略有两个真问题：

1. **按条数均摊 + 从尾部丢条目**：`PER_ITEM = (limit-800)/count`，5 条 → 每条 2240 字（从**头部硬切**），
   序列化后仍略超 12000 → 再丢尾部条目，最终模型只拿到 **4 条**（`dropped:1`）。
2. **只用头部截断**：搜索片段常把结论/数字放尾部，硬切头部直接丢信息；截断只加 `…`，
   不告诉模型省了什么。

前端另有两处"看不全"：

3. `EvidencePanel` 的联网来源用胶囊只显示「来自域名 + 类型」，标题/摘要藏在 hover 弹层 →
   用户看不清"哪 5 条"。
4. `tool-trace-utils.ts` 的 `TOOL_RESULT_STORE_LIMIT = 4000` 把 trace 结果硬顶到 4000 字
   （末尾写「已截断，共 N 字」），展开"返回结果"就是一坨被剪的裸 JSON。

## Background

- `09-17-web-search-synthesis-via-aux-engine` 的**不做项**明确排除了这条路径
  （"不改按需工具调用的结果，只做预取综合"）。本任务是该排除项的补全：
  agent 路径既没接综合层，截断策略也比预取路径更粗暴。
- 业界调研（2026-09-25，见 `design.md` 附来源）：
  - Anthropic 官方 *Effective context engineering for AI agents*：上下文是 attention budget，
    存在 context rot，目标是"最小的高信号 token 集合"、"informative yet tight"；
    大数据应 just-in-time 取，而非整体灌入。
  - Anthropic API `clear_tool_uses_20250919` 默认 `trigger: 50000 input_tokens` / `keep: 5 tool_uses`
    —— 业界对工具结果占上下文的容忍度是 5 万 token 级，我们 12000 **字符**（≈6000 token）就开始硬剪。
  - Cherry Studio `aiCore/core/context/truncator.ts`：`headChars`/`tailChars` 分开配，
    截断点**吸附行边界**，中间插 `--- truncated (N lines, M chars total) ---`。
  - OpenClaw `truncateToolResultText`：head + tail（尾部 0.3 预算）。
  - OpenAI 官方 function calling 指南**不涉及**工具返回结果长度（只管 tools 数量与参数描述计费）。

## 用户拍板（2026-09-25）

- 后端预算档位：**20000 字符总量 + 单条 2000 字（头 1400 / 尾 600），绝不因长丢整条，
  截断点吸附行/句边界并插「中间省略 N 字」，JSON 不破损**。
- 综合层：**接上**（auto/tools 的 `web_search` 也先由 aux 引擎出逐条要点，3s 超时降级）。
- 前端：**照做**（逐条列表 + trace 上限提高 + 结构化渲染）。

## Requirements

- **R1 保条数优先**：`fitToolPayload` 单条预算与条数解耦——`per = min(2000, max(300, (limit-800)/count))`。
  条数少时按单条预算 2000 走；条数多时优先压单条预算保条数；只有压到 300 下限仍放不下才丢尾部条目，
  并如实报 `dropped`（语义保留）。
- **R2 头尾分保截断**：新增 `clipTextHeadTail(text, max)`：
  - 短文本（`length <= max`）原样返回；
  - 超长时 head = 70%、tail = 30%，截断点吸附到最近换行/句末（只减不增，保证不超 max）；
  - 中间插 `…（此处省略 N 字）…`，**标记本身计入 max**；
  - 导出供单测。
- **R3 总量放宽**：`RESULT_CHAR_LIMIT` 12000 → **20000**（≈10k token）。
- **R4 JSON 永不破损**：只裁条目正文，不裁序列化后的整体（保持现有不变量）。
- **R5 agent 路径接综合层**：`executeBuiltinTool` 的 `web_search` 分支在 `shouldSynthesize(results)` 为真时
  调 `summarizeWebResults(results, resolveEngine(settings,'aux'), signal)`（复用 09-17 的现成实现，
  3s 超时/失败自动降级）；`formatWebToolResult` 把 `digest` 一并写进工具 JSON（有值才加字段）。
- **R6 前端来源逐条列表**：`EvidencePanel` 的联网/学术来源由胶囊改为**编号列表**：
  `[W1] 标题` + 摘要（限高可滚）+ 域名/类型 + 打开链接；保留 `SourcePopover` 作为备用详情入口或直接内联。
- **R7 trace 结果可读**：`TOOL_RESULT_STORE_LIMIT` 4000 → 12000；web/academic 工具痕迹的命中区
  用 R6 的编号列表结构化渲染（裸 JSON 仅作兜底）。

## Acceptance Criteria

- [ ] 单测：5 条 × 3000 字（预算 20000）→ `count=5`、无 `dropped`、每条正文 ≤2000 且含省略标记、JSON 可 `parse`。
- [ ] 单测：20 条 × 800 字 + 紧预算 3000 → 仍丢尾部条目且 `count + dropped = 20`、`count >= 1`（既有语义不回归）。
- [ ] 单测：`clipTextHeadTail` 边界——短文本原样、结果长度 ≤ max、head/tail 都在、省略字数正确。
- [ ] 单测：`web_search` 工具结果在综合层生效时带 `digest` 字段，未生效时无该字段。
- [ ] 单测：前端来源列表按 `[W1]` 编号逐条渲染出标题与摘要。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿。
- [ ] 真机：联网开 → 提一个会命中 5 条的结果 → 展开"返回结果"能看到 5 条编号列表（不再是一坨被剪 JSON）。

## 不做项

- 不改 `web-search-service.ts` 的单条抓取上限（`slice(0, 3000)`）——上游抓取本身要控网络/解析成本。
- 不改学术检索（`academic_search`）的截断与综合（本次只覆盖 `web_search`；学术 snippet 本身是摘要且短）。
- 不改预取路径（`prefetchEvidence` → `webResultsPrompt` → `scaleWebResults`）。
- 不做工具结果的 VFS/offload 存储 + 句柄回读（Cherry Studio 那套）；本项目片段体量不需要。
- 不动 `maxResults` 默认值与设置项（仍是 5，用户可调）。
- 不做 Anthropic 式"清除历史旧工具结果"（`clear_tool_uses`）——超出本轮范围。

## 风险与回滚

- **上下文变大**：20000 字符 ≈ 10k token/轮，仍比 Anthropic 默认触发阈值（50k token）保守 5 倍；
  长对话累积由模型自身上下文窗口与既有 60000 字符 prompt 守卫兜底。回滚点 = `RESULT_CHAR_LIMIT` 常量。
- **综合层延迟**：仅 `snippet 总长 > 6000` 时触发，3s 硬超时降级；最坏首字多等 3s。
  回滚点 = `executeBuiltinTool` web 分支那一次调用。
- **前端回落**：列表渲染替换胶囊，若样式异常可单独 revert 该组件文件；数据结构（`AiWebSourceRef`）不变，
  无 IPC/契约变化。
- **历史文件体积**：trace 上限 4000 → 12000 会让 `ai-history.json` 每轮最多多 8k 字；
  每书最多 200 条会话但单会话消息有限，量级可接受。回滚点 = `TOOL_RESULT_STORE_LIMIT` 常量。

## 契约变化

- **无 IPC / preload / global.d.ts 变化**（`AiWebSourceRef`、`AiToolTrace` 形状不变）。
- `WebSearchResult.digest` 已有（09-17 加的），本任务只是让 agent 路径也消费它。
- 主进程内部新增导出 `clipTextHeadTail`（供单测）。

## 切片（= commit 顺序）

1. **S1 后端预算与截断**：`clipTextHeadTail` + `fitToolPayload` 策略 + `RESULT_CHAR_LIMIT` 20000
   + `tests/toolAgent.test.ts` 更新断言。commit。
2. **S2 后端综合层接入**：`web_search` 分支接 `summarizeWebResults` + `formatWebToolResult` 带 `digest`
   + 单测。commit。
3. **S3 前端展示**：`EvidencePanel` 编号列表 + `TOOL_RESULT_STORE_LIMIT` 12000 + 单测。commit。
4. **S4 文档回写**：`CONTEXT.md` 同步（预算常量、agent 路径综合层、来源列表形态）。commit。
