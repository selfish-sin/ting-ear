/**
 * Markdown surfaces（AI 对话 / 章节大纲）的 LaTeX 定界符归一化。
 *
 * remark-math v6 只认 `$...$` 与「分隔符独占一行」的 `$$ ... $$`，
 * 不认 `\(...\)` / `\[...\]`，也不把单行 `$$x$$` 当独立公式。
 * 模型输出两种写法都常见，这里先归一，再交给 ReactMarkdown 的 remark-math。
 *
 * 围栏代码块原样保留（代码里的 `\(` 不该被改写）。
 */

import { looksLikeInlineMath } from './mathSegments'

/** 围栏代码块 + 行内代码：内容原样保留 */
const CODE = /```[\s\S]*?```|`[^`\n]*`/g

/**
 * 把「不像公式」的 `$...$` 转义成 `\$`，防止聊天里$5、$US 被 remark-math 渲染成公式。
 * `$$...$$`（display）原样保留。
 */
function escapeNonMathDollars(segment: string): string {
  let out = ''
  let index = 0
  while (index < segment.length) {
    // 已转义的美元符原样保留
    if (segment[index] === '\\' && segment[index + 1] === '$') {
      out += '\\$'
      index += 2
      continue
    }
    // display 数学交给 remark-math
    if (segment[index] === '$' && segment[index + 1] === '$') {
      out += '$$'
      index += 2
      continue
    }
    if (segment[index] !== '$') {
      out += segment[index]
      index += 1
      continue
    }

    const lineEnd = segment.indexOf('\n', index)
    const limit = lineEnd === -1 ? segment.length : lineEnd
    let close = -1
    for (let cursor = index + 1; cursor < limit; cursor += 1) {
      if (segment[cursor] === '\\') {
        cursor += 1
        continue
      }
      if (segment[cursor] === '$') {
        close = cursor
        break
      }
    }

    if (close > index) {
      const body = segment.slice(index + 1, close)
      if (looksLikeInlineMath(body)) {
        out += segment.slice(index, close + 1)
        index = close + 1
        continue
      }
    }

    out += '\\$'
    index += 1
  }
  return out
}

function convert(segment: string): string {
  if (!segment.includes('$') && !segment.includes('\\(') && !segment.includes('\\[')) {
    return segment
  }
  const normalized = segment
    .replace(/\\\[([\s\S]+?)\\\]/g, (_match, body: string) => `\n$$\n${String(body).trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (match, body: string) => {
      const inner = String(body).trim()
      // 内含美元符的不动，避免和 $...$ 规则打架
      return inner.includes('$') ? match : `$${inner}$`
    })
    .replace(
      /^([ \t]*)\$\$([^\n]+?)\$\$[ \t]*$/gm,
      (match, indent: string, body: string) => {
        const inner = String(body).trim()
        if (!inner || inner.includes('$')) return match
        return `${indent}$$\n${inner}\n${indent}$$`
      }
    )

  return escapeNonMathDollars(normalized)
}

/** 归一化 LaTeX 定界符 + 价格守卫（跳过围栏与行内代码） */
export function normalizeMathDelimiters(input: string): string {
  if (!input) return input
  if (!input.includes('$') && !input.includes('\\(') && !input.includes('\\[')) return input

  let result = ''
  let cursor = 0
  for (const match of input.matchAll(CODE)) {
    const start = match.index ?? 0
    result += convert(input.slice(cursor, start))
    result += match[0]
    cursor = start + match[0].length
  }
  result += convert(input.slice(cursor))
  return result
}
