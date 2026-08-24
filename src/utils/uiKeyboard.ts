/** 可聚焦控件选择器：确认框焦点陷阱用来收集 Tab 循环目标 */
export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** 下拉列表高亮：到头绕回。length<=0 时返回 0 */
export function wrapIndex(index: number, delta: number, length: number): number {
  if (length <= 0) return 0
  return (((index + delta) % length) + length) % length
}

/** Tab 循环：from<0 表示当前焦点不在集合里，正向落到第一项、反向落到最后一项 */
export function nextFocusIndex(from: number, dir: 1 | -1, count: number): number {
  if (count <= 0) return 0
  if (from < 0) return dir === 1 ? 0 : count - 1
  return wrapIndex(from, dir, count)
}
