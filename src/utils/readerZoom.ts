/**
 * AI 阅读页「自由缩放」倍率单点定义（纯函数，渲染层与测试共用）。
 *
 * 为什么不用 CSS zoom / transform: scale：
 * ContentCards 是 JS 虚拟列表，靠 offsetHeight 测块高、scrollTop 定位、
 * scrollIntoView + getBoundingClientRect 做句级自动跟随。zoom 会让「布局像素」
 * 与「视觉像素」分裂（offsetHeight 不跟随缩放、getBoundingClientRect 跟随），
 * 垫片高度与滚动定位会错位。因此缩放只驱动 font-size，保持单一坐标系。
 */
export const READER_ZOOM_MIN = 0.5
export const READER_ZOOM_MAX = 2
export const READER_ZOOM_DEFAULT = 1
/** 顶栏按钮 / 键盘一次步进 10% */
export const READER_ZOOM_STEP = 0.1
/** Ctrl/⌘ + 滚轮一格 5%（连续手感） */
export const READER_ZOOM_WHEEL_STEP = 0.05
export const READER_ZOOM_STORAGE_KEY = 'ting-ear.ai-reader.zoom'
/** AI 阅读正文基准字号：原 ContentCard 硬编码 17px */
export const READER_BASE_FONT_PX = 17

const ZOOM_GRID = 100

/** 钳到 [0.5, 2] 并收敛到 1% 网格；非有限值回默认 */
export function clampReaderZoom(value: number): number {
  if (!Number.isFinite(value)) return READER_ZOOM_DEFAULT
  const bounded = Math.min(READER_ZOOM_MAX, Math.max(READER_ZOOM_MIN, value))
  // 消掉 0.1 + 0.2 = 0.30000000000000004 这类浮点尾巴
  return Math.round(bounded * ZOOM_GRID) / ZOOM_GRID
}

export function stepReaderZoom(current: number, delta: number): number {
  if (!Number.isFinite(delta)) return clampReaderZoom(current)
  return clampReaderZoom(clampReaderZoom(current) + delta)
}

/** 缩放后的正文基准字号（px） */
export function readerFontPx(zoom: number): number {
  return Math.round(READER_BASE_FONT_PX * clampReaderZoom(zoom) * ZOOM_GRID) / ZOOM_GRID
}

export function formatReaderZoom(zoom: number): string {
  return `${Math.round(clampReaderZoom(zoom) * ZOOM_GRID)}%`
}

type ZoomStorageReader = Pick<Storage, 'getItem'>
type ZoomStorageWriter = Pick<Storage, 'setItem'>

function browserStorage(): Storage | null {
  // SSR / Node 测试环境没有 localStorage：回默认倍率，不抛错
  return typeof localStorage === 'undefined' ? null : localStorage
}

/** 读取持久化倍率；损坏值 / 禁用存储一律回默认，不阻断阅读 */
export function readReaderZoom(storage: ZoomStorageReader | null = browserStorage()): number {
  if (!storage) return READER_ZOOM_DEFAULT
  try {
    const raw = storage.getItem(READER_ZOOM_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return READER_ZOOM_DEFAULT
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return READER_ZOOM_DEFAULT
    return clampReaderZoom(parsed)
  } catch {
    // 隐私模式 / 存储被禁用：降级为默认倍率（可读错误不影响主流程）
    return READER_ZOOM_DEFAULT
  }
}

/** 写入持久化倍率；写失败时本次会话内 state 仍然生效，只是不跨重启记忆 */
export function writeReaderZoom(
  value: number,
  storage: ZoomStorageWriter | null = browserStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(READER_ZOOM_STORAGE_KEY, String(clampReaderZoom(value)))
  } catch {
    // 配额 / 隐私模式：无法持久化，交由 state 维持本会话缩放
  }
}
