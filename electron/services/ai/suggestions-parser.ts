/**
 * 把 LLM 返回的推荐追问文本解析成干净的问题列表（最多 3 条）。
 * 模型输出五花八门：多行、单行编号并列、单行多问句、markdown/引号包裹、整段话等，
 * 这里统一兜底，宁可给出带轻微前缀的条目，也不整个丢弃。
 */
export function parseSuggestionList(raw: string): string[] {
  const parts: string[] = []
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    // 单行里多个编号项（“1. … 2. …”）→ 按编号边界切（排除小数点，如“1.5倍”）
    const numbered = trimmed.split(/(?=\d{1,2}[.、)）](?!\d))/)
    if (numbered.length > 1) {
      parts.push(...numbered)
      continue
    }
    // 单行多个问句（“A？B？”）→ 按问号切
    if ((trimmed.match(/[？?]/g)?.length ?? 0) >= 2) {
      parts.push(...trimmed.split(/(?<=[？?])/))
      continue
    }
    // 有句读（“A。B。C。”整段挤一行）→ 按句读切
    if (/[。！；]/.test(trimmed)) {
      parts.push(...trimmed.split(/(?<=[。！；])/))
      continue
    }
    // 超长无句读单句 → 按逗号/顿号切兜底
    if (trimmed.length > 50) {
      parts.push(...trimmed.split(/[，,、]/))
      continue
    }
    parts.push(trimmed)
  }

  const seen = new Set<string>()
  const out: string[] = []
  for (let part of parts) {
    part = cleanSuggestion(part)
    if (!part) continue
    if (part.length < 6 || part.length > 60) continue
    if (seen.has(part)) continue
    seen.add(part)
    out.push(part)
  }

  // 模型若给出了带问号的条目，优先用它们；一个问号都没有才退而求其次
  const questionItems = out.filter((s) => /[？?]$/.test(s))
  return (questionItems.length >= 2 ? questionItems : out).slice(0, 3)
}

/** 兜底问题：解析不出有效问题时保底用，保证推荐追问永远有内容显示 */
export function fallbackSuggestions(bookTitle?: string): string[] {
  const first = bookTitle?.trim()
    ? `关于《${bookTitle.trim()}》，还有哪些值得深入了解的内容？`
    : '刚才的内容能再展开讲讲吗？'
  return [first, '这个说法有什么依据？', '能举个具体例子说明吗？']
}

/** 解析结果不足 3 条时用兜底问题补齐（去重、保序） */
export function withSuggestionFallbacks(parsed: string[], bookTitle?: string): string[] {
  const seen = new Set(parsed)
  for (const fallback of fallbackSuggestions(bookTitle)) {
    if (seen.size >= 3) break
    seen.add(fallback)
  }
  return [...seen].slice(0, 3)
}

function cleanSuggestion(raw: string): string {
  let s = raw.trim()
  // 编号 / 无序列表标记
  s = s.replace(/^[-*•·▪◦]\s*/, '').replace(/^\d{1,2}[.、)）]\s*/, '')
  // “问题1：/问题：/追问：/你也可以追问：/也可以问：”等引导前缀（必须带冒号，避免误伤“问心无愧”这类词）
  s = s.replace(/^(你|我|也|请)?(可以|建议)?(问题\d{0,2}|追问|接着问|继续问|试试问|问问|问)\s*[：:]\s*/, '')
  // markdown 粗斜体 / 行内码包裹
  s = s.replace(/^[*_`]+|[*_`]+$/g, '')
  // 成对引号 / 括号包裹
  s = s.replace(/^[「『“"'‘（(]|[」』”"'’）)]$/g, '')
  // 句读切分留下的句号/感叹号结尾
  s = s.replace(/[。！]+$/, '')
  return s.trim()
}
