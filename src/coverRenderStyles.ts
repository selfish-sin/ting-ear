/**
 * AI 封面的「成品设计语言」：成品质感、标题风格、系列化配色。
 *
 * 与艺术方向（画什么）正交：这里决定**怎么呈现**——
 * 是自然插画、双色孔版，还是把书名本身做成画面。
 * 纯数据 + 纯函数，主进程与渲染层共用，方便 node 测试。
 */

export type CoverFinish = 'natural' | 'duotone'
export type CoverTitleStyle = 'classic' | 'artistic'

export const COVER_FINISHES: Array<{ id: CoverFinish; name: string; description: string }> = [
  {
    id: 'natural',
    name: '自然插画',
    description: '保留 AI 原图的色彩与光影，程序只叠字'
  },
  {
    id: 'duotone',
    name: '双色孔版',
    description: '压成 2–3 色 + 网点 + 套印错位，像 Risograph 印刷，书架上一眼成套'
  }
]

export const COVER_TITLE_STYLES: Array<{
  id: CoverTitleStyle
  name: string
  description: string
}> = [
  {
    id: 'classic',
    name: '经典叠字',
    description: '插画在上、标题在下，稳但克制'
  },
  {
    id: 'artistic',
    name: '文字即图形',
    description: '超大书名占据画面，字内透出插画纹理；长标题自动回落经典叠字'
  }
]

export interface DuotonePalette {
  /** 暗部颜色 */
  shadow: string
  /** 亮部颜色 */
  light: string
  /** 强调色：细线与角标 */
  accent: string
}

/**
 * 双色配色库：深底 + 暖亮面，全部保证白字可读。
 * 选色不追求“像原图”，而是让整排书架有统一的印刷气质。
 */
export const DUOTONE_PALETTES: DuotonePalette[] = [
  { shadow: '#0E1116', light: '#D9C89A', accent: '#C9B978' },
  { shadow: '#2A0F14', light: '#EFE3CB', accent: '#C0553F' },
  { shadow: '#0E2238', light: '#E8D9B8', accent: '#7FA3C4' },
  { shadow: '#13241B', light: '#E6E0C8', accent: '#9BAE7A' },
  { shadow: '#2A1020', light: '#E7C9C0', accent: '#C97A8E' },
  { shadow: '#241608', light: '#E3B36A', accent: '#C98B3E' },
  { shadow: '#0C2426', light: '#D9A06A', accent: '#5FA6A0' },
  { shadow: '#141414', light: '#C8463C', accent: '#E0D6C4' }
]

function hashString(input: string): number {
  let hash = 0
  for (let i = 0; i < input.length; i++) hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0
  return Math.abs(hash)
}

/** 按 seed 稳定取一套双色；同一作者/同一本书反复生成保持一致 */
export function pickDuotonePalette(seed: string): DuotonePalette {
  return DUOTONE_PALETTES[hashString(seed || 'cover') % DUOTONE_PALETTES.length]
}

export function normalizeCoverFinish(value: unknown): CoverFinish {
  return value === 'duotone' ? 'duotone' : 'natural'
}

export function normalizeCoverTitleStyle(value: unknown): CoverTitleStyle {
  return value === 'artistic' ? 'artistic' : 'classic'
}

/**
 * 系列化配色键：同一作者（或同一丛书前缀）共用一套双色，
 * 单本仍有各自构图，整排书架看起来像一个出版系列。
 */
export function coverSeriesKey(author: string | undefined, title: string): string {
  const by = String(author ?? '').trim()
  if (by) return `author:${by}`
  // 没有作者时用书名冒号/破折号前的丛书名
  const prefix = title.split(/[：:—]/)[0]?.trim()
  return `series:${prefix || title}`
}
