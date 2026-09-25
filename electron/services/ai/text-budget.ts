/**
 * 外部数据进模型上下文的**统一预算策略**（单点定义，纯模块无依赖）。
 *
 * 适用范围（所有来自外部数据源的检索 / 工具结果，不得各写一套）：
 * - 内置工具结果：`search_book` / `search_nmem` / `web_search` / `academic_search`（tool-registry）
 * - MCP 工具结果（mcp-host）
 * - 预取证据注入：书内证据（nmem / 本地向量）、联网 / 学术（chat-prompt）
 *
 * 原则（2026-09-25 调研 + 用户拍板）：
 * 1) **保条数优先**：单条预算与条数解耦（`perItemBudget`），压到下限仍放不下才丢尾部条目，
 *    并在载荷里如实报 `dropped`（模型知道有截缺，可换个词再查）；
 * 2) **头尾分保**：留头部 70% + 尾部 30%（搜索片段/工具输出的结论、数字常落在尾部），
 *    截断点吸附换行/句末；**禁止纯头部 `slice(0, n)`**；
 * 3) **明确告知**：中间插 `…（此处省略 N 字）…`（标记计入预算）；
 * 4) **结构不破损**：装配 JSON 时只裁条目正文，绝不裁序列化后的整体。
 *
 * 参照：Anthropic context editing（`clear_tool_uses_20250919` 默认 50000 input tokens 才触发）、
 * Cherry Studio `truncator.ts`（head/tail + 行边界吸附 + 截断标记）、OpenClaw `truncateToolResultText`。
 */

/**
 * 单批内容字符总预算（12000→20000，约 10k token）。
 * 业界对工具结果占上下文的容忍度在 5 万 token 级，这里仍保守约 5 倍。
 */
export const RESULT_CHAR_LIMIT = 20000
/** 单条正文预算上限（头 70% + 尾 30%） */
export const PER_ITEM_BUDGET_CHARS = 2000
/** 头尾分保的头部占比 */
export const PER_ITEM_HEAD_RATIO = 0.7
/** 均摊后单条正文至少保留这么多字符（低于此值宁可从尾部丢条目） */
export const PER_ITEM_MIN_CHARS = 300
/** 单条正文硬顶（fetch 层 provider 亦各有每条上限；此处防未来调参越界） */
export const PER_ITEM_CAP_CHARS = 4000
/** 装配 JSON 时为结构（键名 / provider / score 等）预留的余量 */
export const PAYLOAD_STRUCT_OVERHEAD = 800
/** 头尾分保时截断点吸附窗口（字符），避免把一句话切成两半 */
const TRUNCATE_SNAP_WINDOW = 40

/** 省略标记；本身也占预算，所以用 text.length 估上界（位数只会更小）保证最终长度不超 max */
export function omittedMark(chars: number): string {
  return `\n…（此处省略 ${chars} 字）…\n`
}

/**
 * 均摊单条正文预算（「保条数优先」的单点表达）：
 * 条数少时按单条预算上限走，条数多时优先压单条预算而不是丢条目。
 *
 * 下限语义：`PER_ITEM_MIN_CHARS`（300）只在**总预算本身够用**时生效——
 * 总预算比下限还小时（如 `maxContextChars=40` 这类极小配置）单条预算不得超过总预算，
 * 否则单条就能吃穿整轮预算（回归：证据不再被裁剪）。
 */
export function perItemBudget(count: number, limit = RESULT_CHAR_LIMIT): number {
  const safeCount = Math.max(1, Math.floor(count) || 1)
  const room = Math.max(0, limit - PAYLOAD_STRUCT_OVERHEAD)
  const single = Math.min(PER_ITEM_BUDGET_CHARS, PER_ITEM_CAP_CHARS)
  const evenShare = Math.floor(room / safeCount)
  const perItemFloor = Math.min(PER_ITEM_MIN_CHARS, Math.max(1, limit))
  return Math.min(single, Math.max(perItemFloor, evenShare))
}

/** 头部截断点回退到最近的换行/句末（只回退不前进，保证不超预算） */
function snapHeadEnd(text: string, headLen: number): number {
  const from = Math.max(0, headLen - TRUNCATE_SNAP_WINDOW)
  const window = text.slice(from, headLen)
  const idx = Math.max(
    window.lastIndexOf('\n'),
    window.lastIndexOf('。'),
    window.lastIndexOf('.')
  )
  return idx >= 0 ? from + idx + 1 : headLen
}

/** 尾部起点前移到最近的换行/句首（只让尾巴变短，保证不超预算） */
function snapTailStart(text: string, tailStart: number): number {
  const to = Math.min(text.length, tailStart + TRUNCATE_SNAP_WINDOW)
  const window = text.slice(tailStart, to)
  const idx = window.search(/[\n。]/)
  return idx >= 0 ? tailStart + idx + 1 : tailStart
}

/**
 * 头尾分保截断（对齐 Cherry Studio `computeHeadTailExcerpt` / OpenClaw `truncateToolResultText`）：
 * 搜索片段、工具输出常把结论/数字放尾部，纯头部硬切会直接丢信息，所以保留头部 70% + 尾部 30%，
 * 截断点吸附到换行/句末避免切开句子，中间插带字数的省略标记（标记计入预算）。
 * 不变量：返回值长度 ≤ max（让调用方的字符预算可信）。
 */
export function clipTextHeadTail(text: string, max: number): string {
  if (!text) return ''
  if (text.length <= max) return text
  const markRoom = omittedMark(text.length).length
  const budget = max - markRoom
  if (budget <= 2) return text.slice(0, Math.max(0, max))
  const headLen = Math.max(1, Math.floor(budget * PER_ITEM_HEAD_RATIO))
  const headEnd = snapHeadEnd(text, headLen)
  const tailLen = Math.max(1, budget - headEnd)
  const tailStart = Math.max(headEnd, snapTailStart(text, text.length - tailLen))
  const omitted = text.length - headEnd - (text.length - tailStart)
  if (omitted <= 0) return text.slice(0, max)
  return `${text.slice(0, headEnd)}${omittedMark(omitted)}${text.slice(tailStart)}`
}

export interface FitItemPlan<T> {
  textOf: (item: T) => string
  withText: (item: T, text: string) => T
}

/**
 * 条目列表 → 字符预算内载荷装配（JSON 永不破损——绝不截断序列化后的字符串）。
 * 策略：
 * 1) `perItemBudget` 算单条预算（保条数优先）；
 * 2) 单条正文 `clipTextHeadTail`（头 70% + 尾 30% + 省略标记）；
 * 3) 压到 `PER_ITEM_MIN_CHARS` 下限仍超限 → 才从尾部丢条目，`dropped` 如实报告；
 * 4) 单条仍放不下 → 兜底返回合法 error JSON。
 */
export function fitToolPayload<T>(
  items: T[],
  plan: FitItemPlan<T>,
  build: (kept: T[], dropped: number) => Record<string, unknown>,
  limit = RESULT_CHAR_LIMIT
): string {
  if (items.length === 0) return JSON.stringify(build([], 0))
  const shape = (count: number): string => {
    const kept = items.slice(0, count)
    const per = perItemBudget(count, limit)
    const shaped = kept.map((item) => plan.withText(item, clipTextHeadTail(plan.textOf(item), per)))
    return JSON.stringify(build(shaped, items.length - kept.length))
  }
  let json = shape(items.length)
  if (json.length <= limit) return json
  for (let count = items.length - 1; count >= 1; count--) {
    json = shape(count)
    if (json.length <= limit) return json
  }
  return JSON.stringify({ error: '结果超长无法注入', dropped: items.length })
}
