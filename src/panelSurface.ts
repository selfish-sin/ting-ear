/**
 * 背景开启时组件叠层：只用「不透明度 + 可选毛玻璃」。
 * 颜色固定跟日夜（auto），不再提供白/黑/六套风格。
 */

export type PanelEffectId = 'plain' | 'frost'

export const DEFAULT_PANEL_OPACITY = 0.72
export const DEFAULT_PANEL_EFFECT: PanelEffectId = 'plain'
/**
 * 浅色模式面板不透明度下限：白卡透出底图会把整页压成"脏灰"，
 * 且文字对比度随底图波动。浅色下强制≥0.86，深色保留用户低浓度偏好。
 */
export const LIGHT_MIN_PANEL_OPACITY = 0.86

/** 把设置里的颜色解析成 CSS `r, g, b`（仅 auto：浅白 / 深灰） */
export function resolvePanelRgb(isDark: boolean): string {
  return isDark ? '38, 42, 53' : '255, 255, 255'
}

export function clampPanelOpacity(v: unknown, isDark = true): number {
  const n = typeof v === 'number' ? v : DEFAULT_PANEL_OPACITY
  const min = isDark ? 0.15 : LIGHT_MIN_PANEL_OPACITY
  if (Number.isNaN(n)) return Math.max(min, DEFAULT_PANEL_OPACITY)
  return Math.min(1, Math.max(min, n))
}

/** 阅读正文遮罩浓度，默认 0.9，范围 0.5–1 */
export const DEFAULT_CONTENT_OPACITY = 0.9
/** 浅色正文遮罩下限：低于 0.9 时正文区会透出底图花纹，影响阅读 */
export const LIGHT_MIN_CONTENT_OPACITY = 0.9

export function clampContentOpacity(v: unknown, isDark = true): number {
  const n = typeof v === 'number' ? v : DEFAULT_CONTENT_OPACITY
  const min = isDark ? 0.5 : LIGHT_MIN_CONTENT_OPACITY
  if (Number.isNaN(n)) return DEFAULT_CONTENT_OPACITY
  return Math.min(1, Math.max(min, n))
}

/** 深色模式正文遮罩浓度，默认 0.65，范围 0.4–1 */
export const DEFAULT_DARK_CONTENT_OPACITY = 0.65

export function clampDarkContentOpacity(v: unknown): number {
  const n = typeof v === 'number' ? v : DEFAULT_DARK_CONTENT_OPACITY
  if (Number.isNaN(n)) return DEFAULT_DARK_CONTENT_OPACITY
  return Math.min(1, Math.max(0.4, n))
}

/**
 * 解析当前效果：优先 glass 开关；兼容旧 panelEffect=frost。
 */
export function resolvePanelEffect(bg: {
  glass?: boolean
  panelEffect?: string
} | null | undefined): PanelEffectId {
  if (bg?.glass === true) return 'frost'
  if (bg?.glass === false) return 'plain'
  if (bg?.panelEffect === 'frost') return 'frost'
  return 'plain'
}

export function resolvePanelBlur(opacity: number, effect: PanelEffectId): string {
  if (effect === 'frost') return '20px'
  if (opacity >= 0.95) return '0px'
  return '12px'
}
