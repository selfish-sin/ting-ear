import type { AiSourceRef, AiToolTrace, AiWebSourceRef } from '../../../src/global'
import { assignWebCiteKeys } from './source-utils'

/**
 * 工具结果落盘/展示上限（4000→12000）：与工具结果预算（tool-registry 的 RESULT_CHAR_LIMIT=20000）同量级，
 * 避免「模型看得到 5 条、用户在痕迹里只看到被剪到 4000 字的裸 JSON」。
 */
const TOOL_RESULT_STORE_LIMIT = 12000

export function formatToolArguments(raw: string | undefined): string | undefined {
  const text = (raw || '').trim()
  if (!text || text === '{}') return undefined
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text.slice(0, 2000)
  }
}

export function clipToolResult(content: string, max = TOOL_RESULT_STORE_LIMIT): string {
  const text = (content || '').trim()
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…(已截断，共 ${text.length} 字)`
}

export function makeToolTrace(
  name: string,
  options: {
    id?: string
    ok: boolean
    durationMs?: number
    summary?: string
    arguments?: string
    result?: string
    phase?: 'running' | 'done'
  }
): AiToolTrace {
  return {
    id: options.id,
    name,
    ok: options.ok,
    durationMs: options.durationMs,
    summary: options.summary,
    arguments: formatToolArguments(options.arguments),
    result: options.result ? clipToolResult(options.result) : undefined,
    phase: options.phase || 'done'
  }
}

/** 把工具 JSON 结果压成一行 UI 摘要 */
export function summarizeToolResult(content: string): string {
  const raw = (content || '').trim()
  if (!raw) return '空结果'
  try {
    const parsed = JSON.parse(raw) as {
      error?: unknown
      count?: unknown
      hint?: unknown
      results?: unknown
      provider?: unknown
    }
    if (typeof parsed.error === 'string' && parsed.error) {
      return `失败: ${parsed.error.slice(0, 120)}`
    }
    if (typeof parsed.count === 'number') {
      if (parsed.count > 0) {
        const provider =
          typeof parsed.provider === 'string' && parsed.provider
            ? `（${parsed.provider}）`
            : ''
        return `命中 ${parsed.count} 条${provider}`
      }
      if (typeof parsed.hint === 'string' && parsed.hint) return parsed.hint.slice(0, 120)
      return '0 条'
    }
    if (Array.isArray(parsed.results)) return `命中 ${parsed.results.length} 条`
  } catch {
    /* plain text */
  }
  return raw.replace(/\s+/g, ' ').slice(0, 120)
}

export function mergeSources(existing: AiSourceRef[], incoming: AiSourceRef[]): AiSourceRef[] {
  const seen = new Set(existing.map((s) => s.content.slice(0, 80)))
  const merged = [...existing]
  for (const s of incoming) {
    const key = s.content.slice(0, 80)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push({ ...s, index: merged.length + 1 })
  }
  return merged
}

export function mergeWebSources(
  existing: AiWebSourceRef[],
  incoming: AiWebSourceRef[]
): AiWebSourceRef[] {
  const seen = new Set(existing.map((s) => s.url || s.title))
  const merged = [...existing]
  for (const s of incoming) {
    const key = s.url || s.title
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(s)
  }
  return assignWebCiteKeys(merged)
}
