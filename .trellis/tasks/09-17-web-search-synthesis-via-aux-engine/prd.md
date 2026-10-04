# 联网搜索结果由辅助模型先综合要点（LLM 综合层）

## Goal

智谱纯检索上线后搜索变快了，但结果没有经过 LLM 加工：`content_size: 'high'` 让单条最多 3000 字，
10 条可达约 3 万字，主对话模型得硬啃原文。给预取的联网/学术结果加一层 **LLM 综合**，
由**辅助任务引擎**（`resolveEngine(settings,'aux')`）产出逐条要点，主模型拿要点 + 原文。

## Background（2026-09-17 静态取证）

- 当前无综合层：[chat-prompt.ts](../../../electron/services/ai/chat-prompt.ts#L153-L166) 的 `webResultsPrompt`
  把结果按 `[W1] 标题（类型）\n{snippet}\n链接: {url}` 直塞进 `<web-results>`。
- 预取链：[ai-service.ts](../../../electron/services/ai/ai-service.ts#L779-L852) `webPromise` 并行跑
  webSearch / semanticScholar / sciverse，`results = [...sciverse, ...academic, ...web]`，
  随后进 `buildPromptMessages` → `webResultsPrompt`。预算守卫 `scaleWebResults` 会按 `maxContextChars` 逐条裁剪。
- 辅助引擎基础设施已存在：`resolveEngine(settings, 'aux')` 已用于「推荐跟进问题」「对话标题精修」「章节标题」。
- **前提**：`taskAssignment.aux` 默认 `'auto'` = 跟随对话引擎。要真正"交给辅助模型"，
  用户需在 设置 → 模型 → 「辅助任务使用」钉一个便宜档（如 glm-4-flash）。本任务只负责按 aux 引擎调用。

## 用户拍板（2026-09-17）

- 注入形态：**逐条要点 + 原文附后**（要点在前，原始 snippet 保留在后，证据链不断）。
- 触发条件：**仅当片段总长超阈值才综合**（阈值取 6000 字，硬编码常量，不新增设置项）。
- 超时兜底：**3s 超时即放弃综合，改用原始片段**（综合是增值项，不能成为单点）。

## Requirements

- **R1 综合服务**：新增 `electron/services/ai/web-synthesis.ts`
  - `WEB_SYNTHESIS_MIN_CHARS = 6000`（导出，供单测与后续调参）
  - `shouldSynthesize(results, minChars)`：结果非空且 snippet 总长 **>** 阈值
  - `buildSynthesisMessages(results)`：单次调用（不是每条一次，避免 N 倍往返），
    要求模型按 `[1] [2] …` 顺序输出要点，每条 100~200 字，只依据给定内容、不编造、不加评论
  - `parseSynthesisDigests(text, count)`：按 `[n]` 解析成 `index → 要点`；缺号/解析失败返回部分结果
  - `summarizeWebResults(results, config, signal, timeoutMs = 3000)`：**一次调用**拿全部要点，
    超时/失败返回 `{ applied: false, reason }`（调用方据此降级为原始片段）
- **R2 注入形态**：`WebSearchResult` 新增 `digest?: string`；`webResultsPrompt` 在有 digest 时渲染
  ```
  [W1] 标题（来源类型）
  要点: {digest}
  原文: {snippet}
  链接: {url}
  ```
  无 digest 时保持现状（不回归）。个别条目解析缺号 → 该条只渲染原文，其余照常。
- **R3 接入预取链**：`ai-service` 的 `webPromise` 内，`webSearch` 出结果后按 R1 判定并调用辅助引擎综合；
  成功则把要点写回 `results[].digest`。不改预取并行结构，不改预算守卫。
- **R4 降级可见**：`onWebSearch` 的 info 增加可选 `synthesis?: string`；成功记 `aux 综合 N 条 / Xms`，
  超时或失败记 `降级：{reason}`。`aiHandlers` 把这条并入现有 `联网搜索:` 日志（降级时 warn 级），不静默。

## Acceptance Criteria

- [ ] 真机：联网开、辅助任务钉一个便宜引擎 → 提一个会搜到多条长结果的问题 →
      `logs.json` 出现 `联网搜索: provider=… 结果=N 耗时=…ms` 且带 `synthesis=aux 综合 N 条`。
- [ ] 真机：回答里能看到模型复述要点（而非大段粘原文）且仍能给出 `[W1]` 这类引用。
- [ ] 真机：把辅助引擎的 baseUrl 改成不可达地址 → 3s 内降级、正常出字，`logs.json` 有 warn 记「降级」原因。
- [ ] 单测：`shouldSynthesize` 阈值边界（= 阈值不触发、> 阈值触发、空数组不触发）、
      `parseSynthesisDigests`（正常 / 缺号 / 乱序 / 空文本）、`summarizeWebResults` 超时降级路径（假 config）、
      `webResultsPrompt` 有/无 digest 两种渲染。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿。

## IPC / 契约变化

- **无 IPC 变化**：综合在主进程内部完成，渲染层拿到的仍是同一份 `webResults`（多一个可选 `digest`）。
- `WebSearchResult` 加可选字段 `digest`（向后兼容）。
- `AiServiceDependencies.onWebSearch` 的 info 加可选 `synthesis`（主进程内部契约，仅 aiHandlers 消费）。

## 不做项

- 不做开关设置项（用户没要；阈值 + 超时降级已能控成本）。若以后要关，加 `webSearch.synthesize` 即可。
- 不改**按需**工具调用的结果（模型主动调 `web_search` 工具那条路），只做**预取**综合。
- 不改检索（nmem/向量）、不改论文源检索实现、不改 `scaleWebResults` 预算守卫逻辑。
- 不对综合结果做二次质检/重试（超时即降级，不重试）。
- 不加流式展示（综合结果不进 UI 痕迹面板，只进日志）。

## 风险与回滚

- **延迟**：仅在片段总长 > 6000 字时触发，且 3s 硬超时 → 最坏给首字多 3s，正常 1~2s。若体感差，
  回滚点 = `ai-service` 里那一次调用（R3），R1/R2 留着不影响任何行为（不调用即不生效）。
- **要点失真**：模型可能压缩掉关键细节。缓解 = **原文附后**（用户选的形态），主模型仍可读原文，
  要点只是导引；prompt 明确「只依据给定内容、不编造」。
- **解析失败**：单次调用返回的编号可能错位 → 逐条容错（缺号条目退回原文渲染），不会整层丢失。
- 回滚粒度：切片独立 commit，可单独 revert；`digest` 是可选字段，旧数据/旧链路不受影响。

## 切片（= commit 顺序）

1. **S1 综合服务 + 注入渲染**：新增 `web-synthesis.ts`、`WebSearchResult.digest`、
   `webResultsPrompt` 双形态渲染 + `tests/webSynthesis.test.ts`。commit。
2. **S2 接入预取 + 降级可见**：`ai-service` 调 aux 引擎综合、`onWebSearch.synthesis`、
   `aiHandlers` 日志并入 + 门禁 + 真机亲测。commit。