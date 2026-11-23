/**
 * 封面文字策划：书名/作者不是照抄元数据，而是先去掉「不是书名」的部分。
 *
 * 书库里的标题经常来自文件名或导入源：`三体(1).txt`、`【精校】活着 精校版`、
 * `01_万历十五年`、`XXX（校对稿）`。这些直接画到封面上会显得很业余。
 *
 * 这里只做**可解释的删除**：扩展名、序号前缀、明确的版本/来源噪音括号、尾部噪音词。
 * 绝不改写书名主体、不换词、不编新标题——认错书名比不清洗更糟。
 */

export interface CoverTitleRefine {
  title: string
  changed: boolean
  /** 命中的清洗类别，便于排查与日志 */
  notes: string[]
}

const NOISE_WORD =
  /(精校|校对|全本|全集|完结|修订|插图|彩图|扫描|文字版|下载|免费|无删减|典藏|珍藏|新版|最终版|排版|整理|作者|著者|txt|epub|pdf|docx?|z-?lib(?:rary)?|1lib|libgen|annas-archive|archive\.org)/i

/** 括号里只有册次/序号时也视为噪音（「（第一部）」「(2)」） */
const SEQUENCE_ONLY =
  /^(?:\d{1,3}|全\d*册|[上中下]|[第前]?[一二三四五六七八九十百\d]+[部卷册篇集])$/

const TAIL_NOISE =
  /[\s\-_·|]*(?:精校版?|校对稿?|全本|全集|完结|修订版?|插图版?|扫描版?|文字版|无删减|典藏版?|珍藏版?|新版|最终版?|txt|epub|pdf|docx?|下载|免费)$/i

const LEAD_SEQ = /^\s*(?:\d{1,3}|[ivxlcdm]{1,5})\s*[.、_\-|)\]]\s*/i
// 上限放宽到 60：像「(z-library.sk, 1lib.sk, z-lib.sk)」这种来源站串有 30+ 字符；
// 是否删除仍由回调里的噪音词判定，长副标题不会被误删
const BRACKET = /[(（[【]([^)）\]】]{1,60})[)）\]】]/g
const EXT = /\s*\.(?:txt|epub|pdf|mobi|azw3|docx?|md)\s*$/i

/** 「法哲学原理 -- 黑格尔 著，先刚 译」这类把作者拼进书名的：双横线后的署名段整体去掉 */
const DASH_AUTHOR_TAIL = /\s+--\s*[^。！？；]{2,20}$/

export function refineCoverTitle(raw: string | undefined | null): CoverTitleRefine {
  const original = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!original) return { title: '', changed: false, notes: [] }

  let text = original
  const notes: string[] = []

  // 外层书名号不属于书名
  const unquoted = text.replace(/^《(.+)》$/s, '$1').trim()
  if (unquoted !== text) {
    text = unquoted
    notes.push('书名号')
  }

  const stripped = text.replace(EXT, '')
  if (stripped !== text) {
    text = stripped
    notes.push('扩展名')
  }

  // 序号前缀：`01_`、`3.`、`[2]`
  for (let i = 0; i < 2; i += 1) {
    const next = text.replace(LEAD_SEQ, '')
    if (next === text) break
    text = next
    notes.push('序号')
  }

  // 括号里命中版本/来源噪音才删；普通括号（副标题、系列名）保留
  text = text.replace(BRACKET, (whole: string, inner: string) => {
    const value = inner.trim()
    if (NOISE_WORD.test(value) || SEQUENCE_ONLY.test(value)) {
      notes.push('版本标注')
      return ''
    }
    return whole
  })

  // 尾部噪音词可能连着多个
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(TAIL_NOISE, '').trim()
    if (next === text || !next) break
    text = next
    notes.push('尾部标注')
  }

  // 「书名 -- 作者」：只认双横线，单横线/破折号可能真是副标题
  const dashed = text.replace(DASH_AUTHOR_TAIL, '').trim()
  if (dashed && dashed !== text) {
    text = dashed
    notes.push('作者后缀')
  }

  text = text
    .replace(/^[\s\-_·|/、]+/, '')
    .replace(/[\s\-_·|/、]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()

  // 清完为空或过长（>60）说明规则误伤，回退原值
  if (!text || text.length > 60) return { title: original, changed: false, notes: [] }
  return { title: text, changed: text !== original, notes }
}

const NOISE_AUTHOR =
  /^(?:佚名|无名|未知(?:作者)?|不详(?:作者)?|不明|无作者|作者|著者|编者|admin(?:istrator)?|user|anonymous|unknown(?:\s*author)?|n\/a|none|[-—－]+)$/i

/**
 * 作者清洗：只去掉「作者：」前缀与占位（未知作者/佚名）。
 *
 * 「黑格尔 著，先刚 译」这种完整署名**保留**：用户明确说译者可以写，
 * 该显示作者还是作者+译者，由 aux 读版权页/介绍页后决定，规则层不擅自删。
 */
export function refineCoverAuthor(raw: string | undefined | null): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text || NOISE_AUTHOR.test(text)) return ''
  const cleaned = text.replace(/^(?:作者|著者|by)\s*[:：]?\s*/i, '').replace(/\s+/g, ' ').trim()
  if (!cleaned || NOISE_AUTHOR.test(cleaned)) return ''
  return cleaned.slice(0, 40)
}

/** native 模式的书名排版提示：超过八个字时让模型按语义断行，而不是硬缩或截断 */
export function shouldSplitCoverTitle(title: string): boolean {
  return String(title ?? '').trim().length > 8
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

/**
 * 原标题是否「看起来就不是书名」：文件名混排、长数字串、符号乱码、超长。
 * 《1984》这类纯短数字是合法书名，不能判垃圾。
 */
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
  const advice = refineCoverTitle(suggested).title
  if (!advice || advice.length > 20) return base
  if (!base) return advice
  if (advice === base) return base
  if (looksLikeJunkTitle(base)) return advice
  return titleSimilarity(base, advice) >= 0.5 ? advice : base
}

/**
 * 作者比书名更保守：原名缺失时**不让 AI 编造**；原名存在时只接受错字级修正。
 */
export function pickCoverAuthor(ruleAuthor: string, suggested: string | undefined | null): string {
  // 允许传入原始值或已清洗值：这里再清洗一次，避免「未知作者」被当成真作者比较
  const base = refineCoverAuthor(ruleAuthor)
  const advice = refineCoverAuthor(suggested)
  if (!base) {
    // 原名缺失或是「未知作者/佚名」：允许 AI 从正文推断。
    // 署名可以带逗号和译者（「黑格尔 著，先刚 译」），只拒绝句末标点与超长说明。
    if (!advice || advice.length > 20) return ''
    if (/[。！？；]/.test(advice)) return ''
    return advice
  }
  if (!advice || advice === base) return base
  // AI 保留原作者、补充了译者或国籍信息（「黑格尔」→「黑格尔 著，先刚 译」）：接受
  if (advice.includes(base)) return advice
  return titleSimilarity(base, advice) >= 0.5 ? advice : base
}
