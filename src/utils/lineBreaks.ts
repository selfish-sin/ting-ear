import type { Block } from '../global'

/**
 * 原文换行保留（诗句 / 列表 / OCR 断行）。
 *
 * 句子切分本身会把换行当句界，但渲染层只拿到 sentences 数组，换行信息丢失，
 * 于是一整段被拼成一堵墙。这里不改句子切分（不改索引、不改分章），
 * 只在块上记下「哪几句之后原本有换行」，渲染层补 <br/>。
 *
 * 数据落在 Block.meta.lineBreaks = "1,4"（块内句子下标，升序）。
 */

export const LINE_BREAK_META_KEY = 'lineBreaks'

/** 单块超过这个长度就跳过换行映射（超大块 indexOf 组合退化成 O(n²)） */
const MAX_MAPPING_TEXT_LENGTH = 200_000

const WHITESPACE = /[\s\u00a0]+/g

function isSkippable(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\u00a0'
}

/**
 * 计算「哪些句子末尾原本有换行」。
 * 返回块内句子下标数组；无法可靠映射时返回空数组（宁可不加换行，也不错位）。
 */
export function computeLineBreaks(text: string, sentences: string[]): number[] {
  if (sentences.length < 2 || !text.includes('\n') || text.length > MAX_MAPPING_TEXT_LENGTH) {
    return []
  }

  // 压缩空白后的字符流 + 每字符在原文的位置，容忍切句时被吞掉的空格/换行
  const chars: string[] = []
  const positions: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (isSkippable(char)) continue
    chars.push(char)
    positions.push(i)
  }
  if (chars.length === 0) return []
  const stream = chars.join('')

  const starts: number[] = []
  const ends: number[] = []
  let cursor = 0
  for (const sentence of sentences) {
    const key = sentence.replace(WHITESPACE, '')
    if (!key) return []
    const index = stream.indexOf(key, cursor)
    if (index < 0) return []
    starts.push(positions[index])
    ends.push(positions[index + key.length - 1])
    cursor = index + key.length
  }

  const breaks: number[] = []
  for (let i = 0; i + 1 < ends.length; i += 1) {
    if (text.slice(ends[i] + 1, starts[i + 1]).includes('\n')) breaks.push(i)
  }
  return breaks
}

/** 把计算结果写进 block.meta（没有换行则不写，保持旧数据形状） */
export function applyLineBreaks(block: Pick<Block, 'meta'> & { text: string }, sentences: string[]): void {
  const breaks = computeLineBreaks(block.text, sentences)
  if (breaks.length === 0) {
    if (block.meta && LINE_BREAK_META_KEY in block.meta) {
      const rest = { ...block.meta }
      delete rest[LINE_BREAK_META_KEY]
      block.meta = Object.keys(rest).length > 0 ? rest : undefined
    }
    return
  }
  block.meta = { ...(block.meta || {}), [LINE_BREAK_META_KEY]: breaks.join(',') }
}

/** 读取块内「换行句尾」下标集合；无数据返回空集合 */
export function readLineBreaks(block: Pick<Block, 'meta'> | null | undefined): Set<number> {
  const raw = block?.meta?.[LINE_BREAK_META_KEY]
  if (!raw) return new Set()
  const set = new Set<number>()
  for (const part of raw.split(',')) {
    const value = Number(part)
    if (Number.isInteger(value) && value >= 0) set.add(value)
  }
  return set
}
