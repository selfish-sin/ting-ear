/**
 * 联网/学术搜索结果综合层（LLM 加工，走「小任务」档：aux 引擎 + 固定关思考）。
 *
 * 背景：智谱改纯检索后拉的是长正文（content_size: 'high'，单条最多 3000 字），
 * 10 条可达约 3 万字，主对话模型得硬啃原文。这里用小任务引擎先产出逐条要点，
 * 主模型拿到的是「要点 + 原文」——要点做导引、原文保溯源。
 *
 * 设计要点：
 * - **单次调用**：把全部结果一次交给模型按 [1][2]… 输出，避免 N 条 N 次往返。
 * - **超时降级**：3s 没回来就放弃综合、直接用原始片段（综合是增值项，不能成为单点）。
 * - **逐条容错**：解析缺号的条目退回只渲染原文，不会整层丢失。
 */
import type { AiLlmSettings, AiPromptMessage } from '../../../src/global'
import { collectStreamText } from './llm-caller'
import type { WebSearchResult } from './web-search-service'

/** 触发综合的最小片段总长（字）。低于此值没必要花一次辅助模型调用 */
export const WEB_SYNTHESIS_MIN_CHARS = 6000

/** 综合调用超时：超过即降级为原始片段，不让首字等太久 */
export const WEB_SYNTHESIS_TIMEOUT_MS = 3000

/** 片段总长超阈值才值得综合（空数组 / 短结果直接走原文） */
export function shouldSynthesize(
  results: WebSearchResult[],
  minChars = WEB_SYNTHESIS_MIN_CHARS
): boolean {
  if (results.length === 0) return false
  const total = results.reduce((sum, r) => sum + (r.snippet?.length || 0), 0)
  return total > minChars
}

/** 给模型的综合指令：编号顺序对应输入顺序，只依据给定内容，不编造 */
export function buildSynthesisMessages(results: WebSearchResult[]): AiPromptMessage[] {
  const blocks = results.map((r, i) => {
    const title = r.title || '未命名来源'
    return `[${i + 1}] ${title}\n${(r.snippet || '').trim().slice(0, 3000)}`
  })
  return [
    {
      role: 'system',
      content:
        '你是搜索结果综合助手。把用户给出的每一条检索结果压缩成要点，供另一位模型据此作答。' +
        '要求：只用给定内容，不编造、不推测、不添加外部知识；保留关键事实、数字、时间、结论；' +
        '简体中文；每条 100~200 字；不输出标题、不要小标题、不要解释。' +
        `严格按输入编号输出，格式为每行一条：\`[1] 要点\`、\`[2] 要点\`……共 ${results.length} 条，编号与输入一一对应，不得增删条目。`
    },
    { role: 'user', content: blocks.join('\n\n') }
  ]
}

/**
 * 解析模型输出的编号要点：`[n] 内容` → `{ n: 内容 }`（n 为 1-based）。
 * 容错：缺号 / 乱序 / 多输出编号都只取合法且非空的项，由调用方逐条兜底。
 * 注意分隔符只吃水平空白（`[ \t]*` 而非 `\s*`）——`\s` 会吞换行，
 * 让空正文条目（`[1]` 后面直接跟 `[2]`）把下一编号行当成自己的正文。
 */
export function parseSynthesisDigests(
  text: string,
  count: number
): Record<number, string> {
  const out: Record<number, string> = {}
  if (!text.trim()) return out
  const re = /\[(\d+)\][ \t]*([\s\S]*?)(?=\n[ \t]*\[\d+\]|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1])
    if (!Number.isInteger(n) || n < 1 || n > count) continue
    const body = m[2].trim().replace(/\s+/g, ' ')
    if (!body) continue
    out[n] = body
  }
  return out
}

export interface SynthesisOutcome {
  /** 是否真的应用了综合（false = 调用方应保持原始片段） */
  applied: boolean
  /** 应用/降级原因，用于日志（不静默） */
  reason: string
  /** 覆盖的条目数 */
  digested: number
}

/**
 * 调用辅助引擎综合搜索结果，把要点写回 `results[].digest`（原地修改）。
 * 超时、异常、解析不到任何要点时按降级返回 `applied: false`，结果集保持原样。
 */
export async function summarizeWebResults(
  results: WebSearchResult[],
  config: AiLlmSettings,
  signal: AbortSignal,
  timeoutMs = WEB_SYNTHESIS_TIMEOUT_MS
): Promise<SynthesisOutcome> {
  if (results.length === 0) return { applied: false, reason: '无搜索结果', digested: 0 }

  // 3s 硬超时：axios/stream 都可能挂住，这里统一收口（signal 由调用方主控，超时用独立 controller）
  const timeoutController = new AbortController()
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs)
  const raceSignal = AbortSignal.any
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal

  try {
    const text = await collectStreamText(config, buildSynthesisMessages(results), raceSignal)
    const digests = parseSynthesisDigests(text, results.length)
    const applied = Object.keys(digests).length
    if (applied === 0) {
      return { applied: false, reason: '模型未返回可用要点，降级原文', digested: 0 }
    }
    for (const [key, digest] of Object.entries(digests)) {
      const target = results[Number(key) - 1]
      if (target) target.digest = digest
    }
    return {
      applied: true,
      reason: `aux 综合 ${applied}/${results.length} 条`,
      digested: applied
    }
  } catch (error) {
    // 用户取消不算综合失败，交给上层按取消处理
    if (signal.aborted) throw error
    const aborted = timeoutController.signal.aborted
    return {
      applied: false,
      reason: aborted
        ? `综合超时 ${timeoutMs}ms，降级原文`
        : `综合失败（${error instanceof Error ? error.message : String(error)}），降级原文`,
      digested: 0
    }
  } finally {
    clearTimeout(timer)
  }
}