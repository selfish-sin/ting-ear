/**
 * 封面文字的**最小**预处理与安全闸门。
 *
 * 设计原则（2026-11-23 重构）：书名/作者是语义问题，交给 aux 判断；
 * 这里只做两件不花钱、不出错的事：
 * 1. 预处理：去扩展名、书名号、占位作者（未知作者/佚名/—/Administrator）；
 * 2. 安全闸门：AI 可以纠错，但不能把《三体》改成别的书，也不能在作者缺失时瞎编。
 *
 * 刻意**不做**：下划线分段、译者/来源站黑名单、版本词清理、作者后缀规则——
 * 这些细则只会越堆越多、互相误伤，AI 读一遍书名+版权页比正则准。
 */

export interface DerivedCoverText {
  title: string
  author: string
}

const EXT = /\.(?:txt|epub|pdf|mobi|azw3|docx?|md)$/i
const PLACEHOLDER_AUTHOR =
  /^(?:未知(?:作者)?|佚名|无名|不详(?:作者)?|不明|作者|著者|admin(?:istrator)?|user|anonymous|unknown|n\/a|none|[-—－]+)$/i

/** 去扩展名与最外层书名号；其余一概不动 */
export function preprocessCoverTitle(raw: string | undefined | null): string {
  let text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  text = text.replace(/^《(.+)》$/s, '$1').trim()
  text = text.replace(EXT, '').trim()
  return text
}

/** 去「作者：」前缀与占位作者；其余一概不动（译者、著、国籍前缀都保留给 AI 判断） */
export function preprocessCoverAuthor(raw: string | undefined | null): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:作者|著者|by)\s*[:：]?\s*/i, '')
    .trim()
  if (!text || PLACEHOLDER_AUTHOR.test(text)) return ''
  return text.slice(0, 40)
}

/**
 * 仅当 AI 不可用时使用的兜底：从「标题_作者_译者_扫描版」里取第一段当书名、
 * 第二段像人名就当作者。不处理版本词、来源站、译者——那是 AI 的活。
 */
export function fallbackCoverText(
  rawTitle: string | undefined | null,
  rawAuthor: string | undefined | null
): DerivedCoverText {
  const raw = String(rawTitle ?? '').trim()
  const parts = raw
    .split(/[_|｜]+/)
    .map((part) => part.trim())
    .filter((part) => part && !/^\d{1,3}$/.test(part))
  const title = preprocessCoverTitle(parts[0] ?? raw) || raw
  // 副标题可能排在作者前面，所以在后续段里找第一个「像人名」的短段
  const namePart = parts.slice(1).find((part) => /^[\u4e00-\u9fa5·]{2,6}$/.test(part)) ?? ''
  const author = namePart || preprocessCoverAuthor(rawAuthor)
  return { title, author }
}

/**
 * 字符级 Dice 系数：1 = 完全相同，0 = 毫无共同字。
 * 用单字而不是二元组：两字书名的错字（「三休」→「三体」）二元组交集为 0，
 * 会把本该接受的纠错判成「换书」。
 */
export function titleSimilarity(a: string, b: string): number {
  const left = String(a ?? '').trim()
  const right = String(b ?? '').trim()
  if (!left || !right) return left === right ? 1 : 0
  const counts = new Map<string, number>()
  const leftChars = Array.from(left)
  const rightChars = Array.from(right)
  for (const ch of leftChars) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let hit = 0
  for (const ch of rightChars) {
    const n = counts.get(ch) ?? 0
    if (n > 0) {
      hit += 1
      counts.set(ch, n - 1)
    }
  }
  return (2 * hit) / (leftChars.length + rightChars.length)
}

/** 原标题是否「看起来就不是书名」：文件名混排、长数字串、符号乱码、超长 */
export function looksLikeJunkTitle(title: string): boolean {
  const text = String(title ?? '').trim()
  if (!text) return true
  if (/^\d{1,4}$/.test(text)) return false
  if (/[_\\/]/.test(text)) return true
  if (/\d{4,}/.test(text)) return true
  // 纯 ASCII 且数字混排、无空格连字符：多半是文件名（book2024）；Catch-22 这类要排除
  if (/^[\p{ASCII}]+$/u.test(text) && /[0-9]/.test(text) && !/[\s'’-]/.test(text)) return true
  if (/[~!@#$%^&*+=|<>]/.test(text)) return true
  if (text.length > 30) return true
  return false
}

/**
 * 决定封面最终书名。AI 可以纠错，但不能换书：
 * - 原标题像垃圾（文件名/乱码）→ 接受 AI 建议；
 * - 原标题正常 → 只有和 AI 建议足够像（错字级）才接受，避免《三体》被改成《星际往事》。
 */
export function pickCoverTitle(ruleTitle: string, suggested: string | undefined | null): string {
  const base = String(ruleTitle ?? '').trim()
  const advice = preprocessCoverTitle(suggested)
  if (!advice || advice.length > 20) return base
  if (!base) return advice
  if (advice === base) return base
  if (looksLikeJunkTitle(base)) return advice
  return titleSimilarity(base, advice) >= 0.5 ? advice : base
}

/**
 * 决定封面最终作者。AI 可以纠错、也可以补公认作者（书名/版权页里的名字），
 * 但原名存在时只接受相似写法，避免张冠李戴；缺失时接受干净的人名/署名。
 */
export function pickCoverAuthor(ruleAuthor: string, suggested: string | undefined | null): string {
  const base = preprocessCoverAuthor(ruleAuthor)
  const advice = preprocessCoverAuthor(suggested)
  if (!base) {
    if (!advice || advice.length > 20) return ''
    if (/[。！？；]/.test(advice)) return ''
    return advice
  }
  if (!advice || advice === base) return base
  if (advice.includes(base)) return advice
  // 「萨米尔阿明」与「[埃及] 萨米尔·阿明 著，王麟进 译」：去掉标点/国籍/角色词后仍应视为同一作者
  const compact = (text: string): string => text.replace(/[^\u4e00-\u9fa5a-z0-9]/gi, '')
  if (compact(advice).includes(compact(base))) return advice
  return titleSimilarity(base, advice) >= 0.5 ? advice : base
}

/** native 模式的书名排版提示：超过八个字时让模型按语义断行，而不是硬缩或截断 */
export function shouldSplitCoverTitle(title: string): boolean {
  return String(title ?? '').trim().length > 8
}
