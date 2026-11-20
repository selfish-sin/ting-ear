/**
 * 引文规范化与文本相似度单点：
 * - 原文锚定（允许模糊兜底）
 * - 伴读记忆 claim 的 origin=user_stated 精确校验（禁止模糊）
 * - 记忆注入的 bigram 相关性
 * 规范化规则与既有 transcript-analysis 实现保持一致。
 */
const QUOTE_PUNCTUATION =
  /[\s，。！？、；：""''（）()《》〈〉【】…—\-.,!?;:'"`~]/g

export function normalizeQuote(value?: string): string {
  return (value || '').toLowerCase().replace(QUOTE_PUNCTUATION, '')
}

/** 单行折叠：控制字符、换行与连续空白压成一个空格（注入/存储防伪造） */
export function foldInline(value: string): string {
  let cleaned = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    cleaned += code < 32 || code === 127 ? ' ' : char
  }
  return cleaned.replace(/\s+/g, ' ').trim()
}

export function bigrams(text: string): Set<string> {
  const set = new Set<string>()
  for (let index = 0; index < text.length - 1; index++) set.add(text.slice(index, index + 2))
  return set
}

/** 对称相似度（原文锚定的模糊兜底） */
export function similarity(left: string, right: string): number {
  const a = bigrams(normalizeQuote(left))
  const b = bigrams(normalizeQuote(right))
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const item of a) if (b.has(item)) shared++
  return (2 * shared) / (a.size + b.size)
}

/**
 * 非对称 bigram 覆盖率（记忆注入的相关性筛选）：
 * 交集 / min(claim, query)；claim 有效 bigram 少于 6 视为过短，返回 0。
 */
export function bigramCoverage(claimText: string, queryText: string): number {
  const claim = bigrams(normalizeQuote(claimText))
  const query = bigrams(normalizeQuote(queryText))
  if (claim.size < 6 || query.size === 0) return 0
  let shared = 0
  for (const item of claim) if (query.has(item)) shared++
  return shared / Math.min(claim.size, query.size)
}
