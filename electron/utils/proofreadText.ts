/**
 * 校对稿通道的纯文本工具（主进程侧）：
 * - stripProofreadMarkup：剥掉外部校对稿（多为 Agent 生成的 .md）里的格式标记，只留纯文本正文
 * - diffSentenceStats：句子级对比统计，供导入前预览确认「是否真的是校对版」
 */

/**
 * 剥掉格式标记，保留正文内容：
 * 1. HTML 注释（可能内嵌 < >）
 * 2. 所有 HTML 标签——含 `<a id="…">`/`<h1 id="…">` 这类锚点；标签内文字保留（`<b>重要</b>` → `重要`）
 * 3. pandoc 风格标题属性 `{#id .class}`
 */
export function stripProofreadMarkup(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{#[^{}]*\}/g, '')
}

export interface SentenceDiffStats {
  oldCount: number
  newCount: number
  /** 新旧都出现的句数（多重集取小，粗略「保留」量） */
  unchanged: number
  added: number
  removed: number
}

/** 句子级对比统计：按句文本多重集求交，供导入前预览（O(n)，不逐句对齐 diff） */
export function diffSentenceStats(oldSentences: string[], newSentences: string[]): SentenceDiffStats {
  const counts = new Map<string, number>()
  for (const s of newSentences) counts.set(s, (counts.get(s) || 0) + 1)
  let unchanged = 0
  for (const s of oldSentences) {
    const c = counts.get(s)
    if (c && c > 0) {
      unchanged += 1
      counts.set(s, c - 1)
    }
  }
  return {
    oldCount: oldSentences.length,
    newCount: newSentences.length,
    unchanged,
    added: newSentences.length - unchanged,
    removed: oldSentences.length - unchanged
  }
}
