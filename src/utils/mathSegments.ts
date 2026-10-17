/**
 * 正文里的 LaTeX 公式识别（渲染层专用，不改句子/索引）。
 *
 * 支持：`$...$`、`\(...\)`（行内），`$$...$$`、`\[...\]`（独立成块）。
 * `$...$` 加了「像不像公式」的守卫：中文书里 `$5`、`$US` 这类价格/货币不当公式。
 */

export interface MathSegment {
  type: 'text' | 'math'
  /** math 段是不含定界符的 LaTeX 源码 */
  value: string
  display: boolean
}

/** 行内公式长度上限，超了按普通文本（多半是误判） */
const MAX_INLINE_MATH_LENGTH = 200

/** 明显的数学符号/命令 */
const MATH_HINTS = /[\\^_=+\-*/<>±×÷≤≥≠≈∑∏∫√∂∞]/

/** `$...$` 内容是否真像公式 */
export function looksLikeInlineMath(body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed || trimmed.length > MAX_INLINE_MATH_LENGTH) return false
  if (/^\d+(?:[.,]\d+)?$/.test(trimmed)) return false // $5 / $5.00
  if (trimmed.includes('\\')) return true // \alpha、\frac…
  if (MATH_HINTS.test(trimmed)) return true
  // 单变量 $x$、$n$
  return /^[a-zA-Z]$/.test(trimmed)
}

/** 找行内 `$...$` 的结束位置；不是公式返回 -1 */
function findInlineMathEnd(input: string, from: number): number {
  if (from >= input.length) return -1
  // 开头就空白 → 不是公式（CommonMark 数学扩展同样规则）
  if (/\s/.test(input[from])) return -1
  for (let i = from; i < input.length; i += 1) {
    const char = input[i]
    if (char === '\\') {
      i += 1
      continue
    }
    if (char === '\n') return -1
    if (char !== '$') continue
    const body = input.slice(from, i)
    if (!body.trim() || /\s$/.test(body)) return -1
    return looksLikeInlineMath(body) ? i : -1
  }
  return -1
}

/** 纯文本快速判断：没有 `$` 也没有 `\(`/`\[` 就不用走分割 */
export function hasMathMarkup(text: string): boolean {
  if (!text) return false
  return text.includes('$') || text.includes('\\(') || text.includes('\\[')
}

/** 把一段文本切成 文本/公式 片段（保持顺序，文本一字不丢） */
export function splitMathSegments(input: string): MathSegment[] {
  if (!input) return []
  const segments: MathSegment[] = []
  let buffer = ''
  let index = 0

  const flushText = (): void => {
    if (!buffer) return
    segments.push({ type: 'text', value: buffer, display: false })
    buffer = ''
  }
  const pushMath = (value: string, display: boolean): void => {
    flushText()
    segments.push({ type: 'math', value, display })
  }

  while (index < input.length) {
    const char = input[index]

    // 转义美元符按普通字符处理
    if (char === '\\' && input[index + 1] === '$') {
      buffer += '$'
      index += 2
      continue
    }

    if (char === '$' && input[index + 1] === '$') {
      const end = input.indexOf('$$', index + 2)
      if (end > index + 2) {
        pushMath(input.slice(index + 2, end).trim(), true)
        index = end + 2
        continue
      }
      buffer += '$'
      index += 1
      continue
    }

    if (char === '$') {
      const end = findInlineMathEnd(input, index + 1)
      if (end > 0) {
        pushMath(input.slice(index + 1, end).trim(), false)
        index = end + 1
        continue
      }
      buffer += '$'
      index += 1
      continue
    }

    if (char === '\\' && input[index + 1] === '(') {
      const end = input.indexOf('\\)', index + 2)
      if (end > index + 2) {
        pushMath(input.slice(index + 2, end).trim(), false)
        index = end + 2
        continue
      }
    }

    if (char === '\\' && input[index + 1] === '[') {
      const end = input.indexOf('\\]', index + 2)
      if (end > index + 2) {
        pushMath(input.slice(index + 2, end).trim(), true)
        index = end + 2
        continue
      }
    }

    buffer += char
    index += 1
  }

  flushText()
  return segments
}
