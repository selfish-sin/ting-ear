/**
 * AI 封面 overlay 版式的**纯函数**：标题拆分、竖排判定、署名拆分、防孤字。
 *
 * 刻意不碰 DOM：canvas 绘制与字号自适应留在 `coverGenerator`，
 * 这里只做可 node 测试的决策，避免版式规则藏在画布代码里没法验证。
 */
import type { AiCoverTitleLayout } from '../coverProviders'

export interface TitleSplit {
  main: string
  sub: string
}

const TITLE_DELIMITERS = ['：', ':', '——'] as const

/** 书名按冒号/破折号拆成主标题与副标题；没有分隔或任一侧为空时返回 null */
export function splitTitle(title: string): TitleSplit | null {
  for (const delimiter of TITLE_DELIMITERS) {
    const index = title.indexOf(delimiter)
    if (index <= 0) continue
    const main = title.slice(0, index).trim()
    const sub = title.slice(index + delimiter.length).trim()
    if (main.length >= 1 && sub.length >= 1) return { main, sub }
  }
  return null
}

/** 竖排只对「2–6 个汉字」的短书名成立：英文、数字、长标题竖排会挤成一列噪点 */
const VERTICAL_MIN_CHARS = 2
const VERTICAL_MAX_CHARS = 6
const VERTICAL_FRIENDLY = /[\u3400-\u4dbf\u4e00-\u9fff\u3000-\u303f]/

function isVerticalFriendly(text: string): boolean {
  const chars = [...text.replace(/\s+/g, '')]
  if (chars.length < VERTICAL_MIN_CHARS || chars.length > VERTICAL_MAX_CHARS) return false
  return chars.every((char) => VERTICAL_FRIENDLY.test(char))
}

/**
 * 决定标题排法。
 * `auto`：无副标题 + 2–6 个汉字时竖排，其余横排；
 * `horizontal` / `vertical`：用户显式选择，长度不合适时由绘制层回落横排。
 */
export function resolveTitleLayout(input: {
  title: string
  hasSubtitle: boolean
  setting?: AiCoverTitleLayout
}): 'horizontal' | 'vertical' {
  if (input.setting === 'vertical') return 'vertical'
  if (input.setting === 'horizontal') return 'horizontal'
  if (input.hasSubtitle) return 'horizontal'
  return isVerticalFriendly(input.title) ? 'vertical' : 'horizontal'
}

export interface AuthorParts {
  /** 作者（及「著」这类署名后缀） */
  primary: string
  /** 译者等次级署名；空串表示没有 */
  secondary: string
}

/**
 * 拆作者与译者：先按逗号/顿号/分号分段，含「译」的段再在「著/编」处切开。
 *
 * 例：`黑格尔 著，先刚 译` → `{ primary: '黑格尔 著', secondary: '先刚 译' }`；
 * `[埃及] 萨米尔·阿明 著 彭姝祎 贾瑞坤 译` → 前半留作者，后半做译者行。
 */
export function splitAuthorParts(author: string | undefined): AuthorParts {
  const text = String(author ?? '').trim()
  if (!text) return { primary: '', secondary: '' }
  const segments = text
    .split(/[，,、;；]/)
    .map((segment) => segment.trim())
    .filter(Boolean)

  const primary: string[] = []
  const secondary: string[] = []
  for (const segment of segments) {
    if (!segment.includes('译')) {
      primary.push(segment)
      continue
    }
    const authorMark = Math.max(segment.lastIndexOf('著'), segment.lastIndexOf('编'))
    if (authorMark >= 0) {
      const head = segment.slice(0, authorMark + 1).trim()
      const tail = segment.slice(authorMark + 1).trim()
      if (head) primary.push(head)
      if (tail) secondary.push(tail)
      continue
    }
    // 没有「著/编」标记：整段都是译者信息
    secondary.push(segment)
  }
  return { primary: primary.join(' ').trim(), secondary: secondary.join(' ').trim() }
}

/**
 * 防孤字：末行只剩一个字时，从上一行末尾借一个字下来。
 * 上一行本身只有两个字时不借（借完上一行又变孤字）。
 */
export function avoidOrphanLine(lines: string[]): string[] {
  if (lines.length < 2) return lines
  const out = [...lines]
  const last = [...out[out.length - 1]]
  const prev = [...out[out.length - 2]]
  if (last.length === 1 && prev.length > 2) {
    last.unshift(prev.pop() as string)
    out[out.length - 2] = prev.join('')
    out[out.length - 1] = last.join('')
  }
  return out
}
