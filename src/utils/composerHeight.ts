// 初始高度只放两行：空态下把纵向空间留给欢迎区与消息列表，需要写长文时输入框自己会长
export const COMPOSER_MIN_PX = 56
export const COMPOSER_CAP_PX = 240

export function clampComposerHeight(scrollHeight: number, panelHeight: number): number {
  const forty = panelHeight > 0 ? Math.floor(panelHeight * 0.4) : COMPOSER_CAP_PX
  const maxAllowed = Math.min(COMPOSER_CAP_PX, Math.max(COMPOSER_MIN_PX, forty))
  return Math.min(maxAllowed, Math.max(COMPOSER_MIN_PX, scrollHeight))
}
