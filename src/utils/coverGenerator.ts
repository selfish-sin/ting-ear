/**
 * 自动生成书籍封面（PNG data URL）。
 *
 * 设计目标：浅色书架与深色书架都好看（不再用「深夜厚色」一刀切）。
 * - 以浅色纸张 / 柔和色块为主底，深色文字保证可读
 * - 每本书标题哈希定色，书架上仍可一眼区分
 * - 轻阴影与纸边感，贴在白卡片上不「发脏」
 */

import { avoidOrphanLine, resolveTitleLayout, splitAuthorParts, splitTitle } from './coverLayout'
import type { AiCoverTitleLayout } from '../coverProviders'
import type { CoverTitlePlacement } from '../coverArtDirections'
import {
  coverSeriesKey,
  pickDuotonePalette,
  type CoverFinish,
  type CoverTitleStyle
} from '../coverRenderStyles'

// ── 配色方案（浅色友好：中浅底 + 深字） ───────────────────
interface Palette {
  bgFrom: string
  bgTo: string
  accent: string
  title: string
  subtitle: string
  pattern: string
  /** 封面外缘细线，浅色模式下与白卡片分离 */
  edge: string
}

const PALETTES: Palette[] = [
  // 雾蓝纸
  {
    bgFrom: '#E8F0FA',
    bgTo: '#D0E0F4',
    accent: '#3B6FB6',
    title: '#1A2B45',
    subtitle: '#4A6488',
    pattern: '#A8C4E4',
    edge: '#B8CEE8'
  },
  // 薄荷绿
  {
    bgFrom: '#E6F5EF',
    bgTo: '#CDEBD9',
    accent: '#2F8F6B',
    title: '#163D2E',
    subtitle: '#3D6B58',
    pattern: '#9DD4BB',
    edge: '#A8D9C4'
  },
  // 淡紫
  {
    bgFrom: '#F0EAF8',
    bgTo: '#DDD0F0',
    accent: '#6B4FA3',
    title: '#2A1F45',
    subtitle: '#5A4A78',
    pattern: '#C4B0E0',
    edge: '#C9B8E4'
  },
  // 暖杏
  {
    bgFrom: '#FBF3E8',
    bgTo: '#F0E0C8',
    accent: '#C07A2C',
    title: '#3D2A14',
    subtitle: '#7A5A38',
    pattern: '#E0C8A0',
    edge: '#E4CFA8'
  },
  // 柔珊瑚
  {
    bgFrom: '#FCEEEC',
    bgTo: '#F5D8D4',
    accent: '#C04A4A',
    title: '#3D1E1E',
    subtitle: '#7A4848',
    pattern: '#E8B8B4',
    edge: '#E8C0BC'
  },
  // 青灰
  {
    bgFrom: '#E8F2F4',
    bgTo: '#D0E4EA',
    accent: '#2E7A8A',
    title: '#163840',
    subtitle: '#3D6870',
    pattern: '#A8D0D8',
    edge: '#B0D4DC'
  },
  // 浅玫瑰
  {
    bgFrom: '#F8EAF2',
    bgTo: '#EDD4E4',
    accent: '#B04A80',
    title: '#3D1F32',
    subtitle: '#784A64',
    pattern: '#E0B0CC',
    edge: '#E4B8D0'
  },
  // 石灰蓝
  {
    bgFrom: '#ECEFF5',
    bgTo: '#D8DEEA',
    accent: '#4A5F9E',
    title: '#1E2740',
    subtitle: '#4A5678',
    pattern: '#B8C0D8',
    edge: '#C0C8DC'
  },
  // 米白绿
  {
    bgFrom: '#F4F6F0',
    bgTo: '#E4EAD8',
    accent: '#5A7A3A',
    title: '#2A341C',
    subtitle: '#5A6848',
    pattern: '#C8D4B0',
    edge: '#D0D8B8'
  },
  // 浅焦糖
  {
    bgFrom: '#F7F0E8',
    bgTo: '#EBDCCC',
    accent: '#8B5E3C',
    title: '#3A2818',
    subtitle: '#6B5040',
    pattern: '#D8C4B0',
    edge: '#DCC8B4'
  }
]

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

/**
 * 封面缓存键：含样式版本号，升级配色方案后自动触发重新生成。
 */
const COVER_STYLE_VERSION = 'v3-light'

export function computeCoverHash(title: string, author?: string): string {
  const raw = `${COVER_STYLE_VERSION}|${title.trim()}|${(author || '').trim()}`
  let h1 = 0x811c9dc5
  let h2 = 0x1000193
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ raw.charCodeAt(i), 0x85ebca6b) >>> 0
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

export const COVER_HASH_KEY_PREFIX = 'ting-ear-cover-hash-'

export function getStoredCoverHash(bookId: string): string | null {
  try {
    return localStorage.getItem(COVER_HASH_KEY_PREFIX + bookId)
  } catch {
    return null
  }
}

export function setStoredCoverHash(bookId: string, hash: string): void {
  try {
    localStorage.setItem(COVER_HASH_KEY_PREFIX + bookId, hash)
  } catch {
    // ignore
  }
}

function getPalette(title: string): Palette {
  return PALETTES[hashStr(title) % PALETTES.length]
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines: number,
  fontSize: number,
  fontFamily: string
): string[] {
  ctx.font = `${fontSize}px ${fontFamily}`
  const chars = text.split('')
  const lines: string[] = []
  let cur = ''

  for (const ch of chars) {
    const test = cur + ch
    if (ctx.measureText(test).width > maxW && cur.length > 0) {
      lines.push(cur)
      cur = ch
      if (lines.length >= maxLines) {
        let last = cur
        while (
          lines.length === maxLines - 1 &&
          ctx.measureText(last + '…').width > maxW &&
          last.length > 0
        ) {
          last = last.slice(0, -1)
        }
        lines.push(last + '…')
        return lines
      }
    } else {
      cur = test
    }
  }
  if (cur) lines.push(cur)
  return lines
}

export function generateCoverDataUrl(
  title: string,
  author?: string,
  width = 300,
  height = 400
): string {
  const canvas = document.createElement('canvas')
  const scale = 2
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)

  const w = width
  const h = height
  const pal = getPalette(title)

  // ── 圆角纸面背景 ──
  const r = 10
  const drawRoundRect = (x: number, y: number, rw: number, rh: number, radius: number) => {
    ctx.beginPath()
    ctx.moveTo(x + radius, y)
    ctx.arcTo(x + rw, y, x + rw, y + rh, radius)
    ctx.arcTo(x + rw, y + rh, x, y + rh, radius)
    ctx.arcTo(x, y + rh, x, y, radius)
    ctx.arcTo(x, y, x + rw, y, radius)
    ctx.closePath()
  }

  // 轻微外阴影（画在透明底上）
  ctx.save()
  ctx.shadowColor = 'rgba(30, 40, 60, 0.12)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 3
  const grad = ctx.createLinearGradient(0, 0, w * 0.2, h)
  grad.addColorStop(0, pal.bgFrom)
  grad.addColorStop(1, pal.bgTo)
  ctx.fillStyle = grad
  drawRoundRect(2, 2, w - 4, h - 4, r)
  ctx.fill()
  ctx.restore()

  // 内边框
  ctx.strokeStyle = pal.edge
  ctx.lineWidth = 1.5
  drawRoundRect(3, 3, w - 6, h - 6, r - 1)
  ctx.stroke()

  // 顶部色条
  ctx.fillStyle = pal.accent
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  ctx.moveTo(3 + r - 1, 3)
  ctx.lineTo(w - 3 - (r - 1), 3)
  ctx.arcTo(w - 3, 3, w - 3, 3 + r, r - 1)
  ctx.lineTo(w - 3, 3 + 6)
  ctx.lineTo(3, 3 + 6)
  ctx.lineTo(3, 3 + r - 1)
  ctx.arcTo(3, 3, 3 + r, 3, r - 1)
  ctx.closePath()
  ctx.fill()
  ctx.globalAlpha = 1

  // 右侧竖向装饰块
  ctx.fillStyle = pal.pattern
  ctx.globalAlpha = 0.55
  ctx.fillRect(w - 28, 48, 4, h - 100)
  ctx.globalAlpha = 0.35
  ctx.fillRect(w - 22, 64, 2, h - 120)
  ctx.globalAlpha = 1

  // ── 标题区域 ──
  const padX = 24
  const titleMaxW = w - padX * 2 - 12
  const authorH = author && author.trim() ? 36 : 0
  const titleAreaTop = 36
  const titleAreaBottom = h - 30 - authorH
  const titleAreaH = titleAreaBottom - titleAreaTop
  const fontFamily = '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  // 浅色底不需要重阴影
  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0

  const split = splitTitle(title)

  if (split) {
    const sepH = 12
    const subRatio = 0.48
    let mainSize = 16
    let mainLines: string[] = []
    let subSize = 12
    let subLines: string[] = []

    for (let fs = 34; fs >= 12; fs -= 1) {
      const sfs = Math.max(10, Math.round(fs * subRatio))
      const mL = wrapText(ctx, split.main, titleMaxW, 4, fs, fontFamily)
      const sL = wrapText(ctx, split.sub, titleMaxW, 4, sfs, fontFamily)
      const totalH = mL.length * fs * 1.22 + sepH + sL.length * sfs * 1.3
      if (totalH <= titleAreaH) {
        mainSize = fs
        mainLines = mL
        subSize = sfs
        subLines = sL
        break
      }
    }
    if (mainLines.length === 0) {
      mainLines = wrapText(ctx, split.main, titleMaxW, 4, 12, fontFamily)
      mainSize = 12
      subSize = 10
      subLines = wrapText(ctx, split.sub, titleMaxW, 4, 10, fontFamily)
    }

    const mainLH = mainSize * 1.22
    const subLH = subSize * 1.3
    const totalH = mainLines.length * mainLH + sepH + subLines.length * subLH
    let y = titleAreaTop + (titleAreaH - totalH) / 2 + mainLH / 2

    ctx.font = `600 ${mainSize}px ${fontFamily}`
    ctx.fillStyle = pal.title
    for (const line of mainLines) {
      ctx.fillText(line, w / 2 - 4, y)
      y += mainLH
    }

    y += sepH / 2
    ctx.strokeStyle = pal.accent
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(w / 2 - 22, y)
    ctx.lineTo(w / 2 + 18, y)
    ctx.stroke()
    ctx.globalAlpha = 1
    y += sepH / 2 + subLH / 2

    ctx.font = `400 ${subSize}px ${fontFamily}`
    ctx.fillStyle = pal.subtitle
    for (const line of subLines) {
      ctx.fillText(line, w / 2 - 4, y)
      y += subLH
    }
  } else {
    const maxLines = 7
    let bestSize = 16
    let bestLines: string[] = []

    for (let fs = 32; fs >= 11; fs -= 1) {
      const lines = wrapText(ctx, title, titleMaxW, maxLines, fs, fontFamily)
      const lh = fs * 1.24
      if (lines.length * lh <= titleAreaH) {
        bestSize = fs
        bestLines = lines
        break
      }
    }
    if (bestLines.length === 0) {
      bestLines = wrapText(ctx, title, titleMaxW, maxLines, 11, fontFamily)
      bestSize = 11
    }

    ctx.font = `600 ${bestSize}px ${fontFamily}`
    ctx.fillStyle = pal.title
    const lh = bestSize * 1.24
    const totalH = bestLines.length * lh
    const startY = titleAreaTop + (titleAreaH - totalH) / 2 + lh / 2
    for (let i = 0; i < bestLines.length; i++) {
      ctx.fillText(bestLines[i], w / 2 - 4, startY + i * lh)
    }
  }

  // ── 作者 ──
  if (author && author.trim()) {
    const authorText = author.trim()
    ctx.font = `400 12px ${fontFamily}`
    ctx.fillStyle = pal.subtitle
    let displayAuthor = authorText
    const authorMaxW = w - 56
    while (ctx.measureText(displayAuthor).width > authorMaxW && displayAuthor.length > 1) {
      displayAuthor = displayAuthor.slice(0, -1)
    }
    if (displayAuthor !== authorText) displayAuthor = displayAuthor.slice(0, -1) + '…'

    ctx.strokeStyle = pal.accent
    ctx.globalAlpha = 0.4
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(w / 2 - 18, h - 40)
    ctx.lineTo(w / 2 + 14, h - 40)
    ctx.stroke()
    ctx.globalAlpha = 1

    ctx.fillText(displayAuthor, w / 2 - 4, h - 24)
  }

  // 左上角小角标
  ctx.font = `600 10px ${fontFamily}`
  ctx.fillStyle = pal.accent
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(title.charAt(0).toUpperCase(), 22, 18)

  return canvas.toDataURL('image/png')
}

/**
 * 磁盘封面协议 URL（主进程 ting-cover 协议直读 PNG，不经 base64/IPC）。
 * 渲染层优先用此地址；404 时再回退生成。
 */
export function coverProtocolUrl(bookId: string): string {
  return `ting-cover://x/${encodeURIComponent(bookId)}`
}

// ── AI 封面（两种文字策略）─────────────────────────────────
//
// overlay：AI 只出背景，书名/作者由这里排版叠加 —— 文字一定正确；
// native ：模型直接把书名画进画面，这里只做缩放裁切，**不再叠字**（否则重复）。
//
// 背景图是 data URL，画进 canvas 不会污染（不触发 tainted canvas）。

const AI_FONT_FAMILY = '"Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'
const AI_INK = '#F8F4EA'
const AI_ACCENT = '#C9B978'
/** 底部信息带高度（逻辑像素）：压住免费档水印并承载作者/译者 */
const AI_BAND_H = 52
/** 信息带上方还有 16px 渐变过渡，标题区要再让开一点 */
const AI_TITLE_BOTTOM_PAD = 20

export interface AiCoverOptions {
  width?: number
  height?: number
  /** 标题排法；缺省按 auto（短中文书名竖排）处理 */
  titleLayout?: AiCoverTitleLayout
  /** 成品质感：自然插画 / 双色孔版 */
  finish?: CoverFinish
  /** 标题呈现：经典叠字 / 文字即图形 */
  titleStyle?: CoverTitleStyle
  /** 标题纵向位置：顶部 / 中部 / 底部 */
  titlePlacement?: CoverTitlePlacement
  /** 系列化配色：同作者共用一套双色 */
  seriesDesign?: boolean
  /** 双色配色的种子；缺省用书名 */
  paletteSeed?: string
}

function loadCoverImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('封面背景图加载失败'))
    img.src = src
  })
}

function createAiCoverCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas')
  const scale = 2
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  return { canvas, ctx }
}

/** 等比放大铺满（cover 语义），居中裁切多余部分 */
function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number
): void {
  const scale = Math.max(w / img.width, h / img.height)
  const dw = img.width * scale
  const dh = img.height * scale
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
}

/**
 * 背景平均亮度（0=全黑，1=全白）。
 * 压暗强度必须跟着画面走：亮插画压得浅一点就糊字，暗插画压太狠会变成黑块。
 */
function sampleAverageLuminance(canvas: HTMLCanvasElement): number {
  const ctx = canvas.getContext('2d')
  if (!ctx) return 0.5
  const { width, height } = canvas
  const step = Math.max(8, Math.round(Math.min(width, height) / 48))
  try {
    const data = ctx.getImageData(0, 0, width, height).data
    let sum = 0
    let count = 0
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const i = (y * width + x) * 4
        sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255
        count++
      }
    }
    return count > 0 ? sum / count : 0.5
  } catch {
    // 极少数被污染/超限的画布读不到像素：按中性亮度压暗，不阻断封面
    return 0.5
  }
}

/** 上浅下深压暗 + 暗角：保证白字在任何插画上都能读清，同时收住画面边缘 */
function drawAiScrim(ctx: CanvasRenderingContext2D, w: number, h: number, luminance = 0.5): void {
  const lift = Math.max(0, Math.min(1, luminance))
  const grad = ctx.createLinearGradient(0, 0, 0, h)
  grad.addColorStop(0, `rgba(10, 12, 16, ${(0.06 + lift * 0.1).toFixed(3)})`)
  grad.addColorStop(0.42, `rgba(10, 12, 16, ${(0.2 + lift * 0.14).toFixed(3)})`)
  grad.addColorStop(0.72, `rgba(10, 12, 16, ${(0.42 + lift * 0.18).toFixed(3)})`)
  grad.addColorStop(1, `rgba(10, 12, 16, ${(0.6 + lift * 0.22).toFixed(3)})`)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  const vignette = ctx.createRadialGradient(
    w / 2,
    h * 0.42,
    Math.min(w, h) * 0.3,
    w / 2,
    h * 0.5,
    Math.max(w, h) * 0.78
  )
  vignette.addColorStop(0, 'rgba(4, 6, 10, 0)')
  vignette.addColorStop(1, 'rgba(4, 6, 10, 0.38)')
  ctx.fillStyle = vignette
  ctx.fillRect(0, 0, w, h)
}

/** 细微颗粒：覆盖 AI 插画的塑料感，缩到书架小图时更像印刷品 */
function drawAiGrain(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const tile = document.createElement('canvas')
  tile.width = 64
  tile.height = 64
  const tileCtx = tile.getContext('2d')
  if (!tileCtx) return
  const image = tileCtx.createImageData(64, 64)
  for (let i = 0; i < image.data.length; i += 4) {
    const value = 110 + Math.random() * 145
    image.data[i] = value
    image.data[i + 1] = value
    image.data[i + 2] = value
    image.data[i + 3] = Math.random() * 22
  }
  tileCtx.putImageData(image, 0, 0)
  const pattern = ctx.createPattern(tile, 'repeat')
  if (!pattern) return
  ctx.save()
  ctx.globalCompositeOperation = 'overlay'
  ctx.globalAlpha = 0.32
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, w, h)
  ctx.restore()
}

/** 底部信息带：渐变压暗（不是一刀切实色块）+ 金色细线 */
function drawAiBand(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const bandTop = h - AI_BAND_H
  const grad = ctx.createLinearGradient(0, bandTop - 16, 0, h)
  grad.addColorStop(0, 'rgba(12, 16, 23, 0)')
  grad.addColorStop(0.42, 'rgba(12, 16, 23, 0.72)')
  grad.addColorStop(0.72, 'rgba(10, 13, 19, 0.9)')
  grad.addColorStop(1, 'rgba(8, 10, 15, 0.96)')
  ctx.fillStyle = grad
  ctx.fillRect(0, bandTop - 16, w, AI_BAND_H + 16)

  ctx.fillStyle = AI_ACCENT
  ctx.globalAlpha = 0.5
  ctx.fillRect(0, bandTop, w, 1)
  ctx.globalAlpha = 1
}

/** 叠字统一入口：先描边后填充（插画细节多，纯白字在浅色区域会糊） */
function drawCoverText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  weight = 600,
  alpha = 1,
  align: CanvasTextAlign = 'center'
): void {
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.font = `${weight} ${size}px ${AI_FONT_FAMILY}`
  ctx.lineWidth = Math.max(1.5, Math.round(size / 9))
  ctx.strokeStyle = `rgba(8, 10, 14, ${(0.45 * alpha).toFixed(3)})`
  ctx.strokeText(text, x, y)
  ctx.fillStyle = AI_INK
  ctx.globalAlpha = alpha
  ctx.fillText(text, x, y)
  ctx.globalAlpha = 1
}

/** 单行超宽时截断加省略号（量的是当前 ctx.font） */
function fitTextWidth(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  let display = text
  while (ctx.measureText(display).width > maxW && display.length > 1) {
    display = display.slice(0, -1)
  }
  return display === text ? display : `${display.slice(0, -1)}…`
}

interface FittedTitle {
  fontSize: number
  lines: string[]
}

/** 自动降号：放不下就缩，最小 11px 再截断 */
function fitTitleBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxH: number,
  maxLines: number,
  maxSize: number
): FittedTitle {
  for (let fs = maxSize; fs >= 11; fs -= 1) {
    const lines = avoidOrphanLine(wrapText(ctx, text, maxW, maxLines, fs, AI_FONT_FAMILY))
    if (lines.length * fs * 1.22 <= maxH) return { fontSize: fs, lines }
  }
  return {
    fontSize: 11,
    lines: avoidOrphanLine(wrapText(ctx, text, maxW, maxLines, 11, AI_FONT_FAMILY))
  }
}

function fitTitleWithSub(
  ctx: CanvasRenderingContext2D,
  split: { main: string; sub: string },
  maxW: number,
  maxH: number
): { mainSize: number; subSize: number; mainLines: string[]; subLines: string[] } {
  const GAP = 10
  for (let fs = 30; fs >= 12; fs -= 1) {
    const subSize = Math.max(9, Math.round(fs * 0.5))
    const mainLines = avoidOrphanLine(wrapText(ctx, split.main, maxW, 3, fs, AI_FONT_FAMILY))
    const subLines = avoidOrphanLine(wrapText(ctx, split.sub, maxW, 3, subSize, AI_FONT_FAMILY))
    const totalH = mainLines.length * fs * 1.2 + GAP + subLines.length * subSize * 1.28
    if (totalH <= maxH) return { mainSize: fs, subSize, mainLines, subLines }
  }
  const subSize = 9
  return {
    mainSize: 12,
    subSize,
    mainLines: avoidOrphanLine(wrapText(ctx, split.main, maxW, 3, 12, AI_FONT_FAMILY)),
    subLines: avoidOrphanLine(wrapText(ctx, split.sub, maxW, 3, subSize, AI_FONT_FAMILY))
  }
}

/** 横排：有副标题时主标题分级 + 金色细分隔线；无副标题走整体降号换行 */
function drawHorizontalTitle(
  ctx: CanvasRenderingContext2D,
  title: string,
  split: { main: string; sub: string } | null,
  w: number,
  top: number,
  bottom: number
): void {
  const maxW = w - 44
  const maxH = bottom - top
  ctx.lineJoin = 'round'

  if (split) {
    const { mainSize, subSize, mainLines, subLines } = fitTitleWithSub(ctx, split, maxW, maxH)
    const mainLH = mainSize * 1.2
    const subLH = subSize * 1.28
    const totalH = mainLines.length * mainLH + 10 + subLines.length * subLH
    let y = top + (maxH - totalH) / 2 + mainLH / 2
    for (const line of mainLines) {
      drawCoverText(ctx, line, w / 2, y, mainSize, 600)
      y += mainLH
    }

    const sepY = y - mainLH / 2 + 5
    ctx.strokeStyle = AI_ACCENT
    ctx.globalAlpha = 0.6
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(w / 2 - Math.max(16, mainSize), sepY)
    ctx.lineTo(w / 2 + Math.max(16, mainSize), sepY)
    ctx.stroke()
    ctx.globalAlpha = 1

    y = sepY + 5 + subLH / 2
    for (const line of subLines) {
      drawCoverText(ctx, line, w / 2, y, subSize, 400, 0.82)
      y += subLH
    }
    return
  }

  const fitted = fitTitleBlock(ctx, title, maxW, maxH, 4, 30)
  const lineH = fitted.fontSize * 1.22
  let y = top + (maxH - fitted.lines.length * lineH) / 2 + lineH / 2
  for (const line of fitted.lines) {
    drawCoverText(ctx, line, w / 2, y, fitted.fontSize, 600)
    y += lineH
  }
}

/** 竖排：逐字右侧纵排，放不下返回 false 由调用方回落横排 */
function drawVerticalTitle(
  ctx: CanvasRenderingContext2D,
  title: string,
  w: number,
  top: number,
  bottom: number
): boolean {
  const chars = [...title.replace(/\s+/g, '')]
  if (chars.length === 0) return false
  const availableH = bottom - top
  let size = 0
  for (let fs = 28; fs >= 12; fs -= 1) {
    if (chars.length * fs * 1.12 <= availableH) {
      size = fs
      break
    }
  }
  if (size === 0) return false

  const lineH = size * 1.12
  const blockH = chars.length * lineH
  const x = w - 34
  let y = top + (availableH - blockH) / 2 + lineH / 2
  ctx.lineJoin = 'round'
  for (const char of chars) {
    drawCoverText(ctx, char, x, y, size, 600)
    y += lineH
  }

  // 竖线给竖排一个落点，避免字悬在画面右侧
  const lineTop = top + (availableH - blockH) / 2 - 6
  ctx.strokeStyle = AI_ACCENT
  ctx.globalAlpha = 0.42
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(w - 16, lineTop)
  ctx.lineTo(w - 16, lineTop + blockH + 12)
  ctx.stroke()
  ctx.globalAlpha = 1
  return true
}

/** 作者/译者：两段时分两行（译者更小、右下），只有一段时居中 */
function drawAiAuthor(
  ctx: CanvasRenderingContext2D,
  author: string | undefined,
  w: number,
  h: number
): void {
  const { primary, secondary } = splitAuthorParts(author)
  if (!primary && !secondary) return
  const bandTop = h - AI_BAND_H

  if (primary && secondary) {
    ctx.font = `500 11px ${AI_FONT_FAMILY}`
    ctx.fillStyle = 'rgba(248, 244, 234, 0.92)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(fitTextWidth(ctx, primary, w - 32), w / 2, bandTop + 18)

    ctx.font = `400 9px ${AI_FONT_FAMILY}`
    ctx.fillStyle = 'rgba(248, 244, 234, 0.6)'
    ctx.textAlign = 'right'
    ctx.fillText(fitTextWidth(ctx, secondary, w * 0.58), w - 14, bandTop + 37)
    return
  }

  ctx.font = `400 12px ${AI_FONT_FAMILY}`
  ctx.fillStyle = 'rgba(248, 244, 234, 0.88)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(fitTextWidth(ctx, primary || secondary, w - 40), w / 2, bandTop + AI_BAND_H / 2)
}

/** 标题纵向区域：顶部/中部/底部三档，避免所有封面标题都贴顶 */
function titleRegion(
  h: number,
  placement: CoverTitlePlacement | undefined
): { top: number; bottom: number } {
  const top = 26
  const fullBottom = h - AI_BAND_H - AI_TITLE_BOTTOM_PAD
  if (placement === 'top') return { top, bottom: Math.round(h * 0.52) }
  if (placement === 'middle') return { top: Math.round(h * 0.24), bottom: Math.round(h * 0.74) }
  if (placement === 'bottom') return { top: Math.round(h * 0.5), bottom: fullBottom }
  return { top, bottom: fullBottom }
}

/**
 * overlay 模式：AI 背景 + 程序叠字。
 * 版式：自动压暗/暗角/颗粒 → 标题（竖排或横排，副标题分级）→ 渐变信息带 + 作者译者。
 * 可选：双色孔版（finished）与「文字即图形」（titleStyle）。
 */
function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = hex.replace('#', '')
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16)
  }
}

/** 双色孔版：亮度映射到暗/亮两色，再叠一层细网点，模拟 Risograph 印刷 */
function applyDuotoneFinish(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  paletteSeed: string
): void {
  const palette = pickDuotonePalette(paletteSeed)
  const { canvas } = ctx
  const shadow = hexToRgb(palette.shadow)
  const light = hexToRgb(palette.light)
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const px = image.data
  for (let i = 0; i < px.length; i += 4) {
    const lum = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255
    // 轻微提对比：暗部压到纯暗色，亮部推到纸色
    const t = Math.min(1, Math.max(0, (lum - 0.06) / 0.88))
    const smooth = t * t * (3 - 2 * t)
    px[i] = Math.round(shadow.r + (light.r - shadow.r) * smooth)
    px[i + 1] = Math.round(shadow.g + (light.g - shadow.g) * smooth)
    px[i + 2] = Math.round(shadow.b + (light.b - shadow.b) * smooth)
  }
  ctx.putImageData(image, 0, 0)

  const tile = document.createElement('canvas')
  tile.width = 4
  tile.height = 4
  const tileCtx = tile.getContext('2d')
  if (!tileCtx) return
  tileCtx.fillStyle = 'rgba(0, 0, 0, 0.55)'
  tileCtx.beginPath()
  tileCtx.arc(2, 2, 0.7, 0, Math.PI * 2)
  tileCtx.fill()
  const pattern = ctx.createPattern(tile, 'repeat')
  if (!pattern) return
  ctx.save()
  ctx.globalCompositeOperation = 'multiply'
  ctx.globalAlpha = 0.1
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, w, h)
  ctx.restore()
}

/**
 * 文字即图形：把书名放大到接近满幅，字内填充插画纹理，再描一圈暗边。
 * 放不下（长标题）返回 false，由调用方回落经典叠字。
 */
function drawArtisticTitle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  title: string,
  w: number,
  h: number,
  top: number,
  bottom: number
): boolean {
  const maxW = w - 36
  const maxH = bottom - top
  let size = 0
  let lines: string[] = []
  for (let fs = 76; fs >= 26; fs -= 2) {
    const candidate = wrapText(ctx, title, maxW, 3, fs, AI_FONT_FAMILY)
    if (candidate.length * fs * 1.08 <= maxH) {
      size = fs
      lines = candidate
      break
    }
  }
  if (size === 0) return false

  const lineH = size * 1.08
  const startY = top + (maxH - lines.length * lineH) / 2 + lineH / 2

  // 字内纹理：先把背景铺进离屏画布，再用文字做遮罩
  const off = document.createElement('canvas')
  off.width = ctx.canvas.width
  off.height = ctx.canvas.height
  const offCtx = off.getContext('2d')
  if (!offCtx) return false
  offCtx.scale(2, 2)
  drawImageCover(offCtx, img, w, h)
  offCtx.globalCompositeOperation = 'destination-in'
  offCtx.fillStyle = '#FFFFFF'
  offCtx.textAlign = 'center'
  offCtx.textBaseline = 'middle'
  offCtx.font = `900 ${size}px ${AI_FONT_FAMILY}`
  lines.forEach((line, index) => offCtx.fillText(line, w / 2, startY + index * lineH))

  ctx.save()
  ctx.drawImage(off, 0, 0, w, h)
  ctx.restore()

  // 描边：亮底上也能保住字形
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `900 ${size}px ${AI_FONT_FAMILY}`
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(1.5, size / 22)
  ctx.strokeStyle = 'rgba(8, 10, 14, 0.55)'
  lines.forEach((line, index) => ctx.strokeText(line, w / 2, startY + index * lineH))
  ctx.restore()
  return true
}

export async function generateAiCoverDataUrl(
  title: string,
  author: string | undefined,
  backgroundSrc: string,
  options: AiCoverOptions = {}
): Promise<string> {
  const w = options.width ?? 300
  const h = options.height ?? 400
  const img = await loadCoverImage(backgroundSrc)
  const { canvas, ctx } = createAiCoverCanvas(w, h)

  drawImageCover(ctx, img, w, h)
  const luminance = sampleAverageLuminance(canvas)
  if (options.finish === 'duotone') {
    const seed = options.paletteSeed || (
      options.seriesDesign === false ? title : coverSeriesKey(author, title)
    )
    applyDuotoneFinish(ctx, w, h, seed)
  }
  drawAiScrim(ctx, w, h, luminance)
  drawAiGrain(ctx, w, h)

  const region = titleRegion(h, options.titlePlacement)
  const titleTop = region.top
  const titleBottom = region.bottom
  const split = splitTitle(title)
  const artistic =
    options.titleStyle === 'artistic' &&
    drawArtisticTitle(ctx, img, title, w, h, titleTop, titleBottom)
  if (!artistic) {
    const layout = resolveTitleLayout({
      title: split ? split.main : title,
      hasSubtitle: Boolean(split),
      setting: options.titleLayout
    })
    const verticalDrawn =
      layout === 'vertical' &&
      !split &&
      drawVerticalTitle(ctx, title, w, titleTop, titleBottom)
    if (!verticalDrawn) drawHorizontalTitle(ctx, title, split, w, titleTop, titleBottom)
  }

  drawAiBand(ctx, w, h)
  drawAiAuthor(ctx, author, w, h)

  // 左上角角标：说明这是 AI 插画封面（不盖厂商水印以外的信息）
  ctx.font = `600 9px ${AI_FONT_FAMILY}`
  ctx.fillStyle = AI_ACCENT
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.globalAlpha = 0.85
  ctx.fillText('AI 插画', 12, 11)
  ctx.globalAlpha = 1

  return canvas.toDataURL('image/png')
}

/**
 * native 模式：模型已把书名/作者排进画面，这里只缩放裁切到封面比例。
 * **不再叠任何文字**——重复叠字会盖住模型排版，也违背这个模式的意义。
 */
export async function generateNativeCoverDataUrl(
  backgroundSrc: string,
  options: AiCoverOptions = {}
): Promise<string> {
  const w = options.width ?? 300
  const h = options.height ?? 400
  const img = await loadCoverImage(backgroundSrc)
  const { canvas, ctx } = createAiCoverCanvas(w, h)
  drawImageCover(ctx, img, w, h)
  return canvas.toDataURL('image/png')
}

function hashSeed(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function seededRandom(seed: number): () => number {
  let state = seed || 1
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

/**
 * 程序化生成封面：不调用生图服务，用书名/作者种子生成几何图案
 * （章节柱、句子波形、弧线）再叠字。零 API 成本，也可作为生图不可用时的兜底。
 */
export function generateGenerativeCoverDataUrl(
  title: string,
  author: string | undefined,
  options: AiCoverOptions = {}
): string {
  const w = options.width ?? 300
  const h = options.height ?? 400
  const { canvas, ctx } = createAiCoverCanvas(w, h)
  const seedText = options.paletteSeed || `${title}|${author || ''}`
  const seed = hashSeed(seedText)
  const rand = seededRandom(seed)
  const palette = pickDuotonePalette(seedText)

  const bg = ctx.createLinearGradient(0, 0, 0, h)
  bg.addColorStop(0, palette.shadow)
  bg.addColorStop(1, '#05070A')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  // 章节柱：数量与高度由种子决定，像一组书架节奏
  const bars = 14 + Math.floor(rand() * 10)
  const barW = w / bars
  for (let i = 0; i < bars; i++) {
    const barH = (0.08 + rand() * 0.34) * h
    ctx.globalAlpha = 0.08 + rand() * 0.1
    ctx.fillStyle = i % 4 === 0 ? palette.accent : palette.light
    ctx.fillRect(i * barW, h * 0.9 - barH, Math.max(2, barW * 0.55), barH)
  }

  // 句子长度波形
  const amplitude = h * (0.06 + rand() * 0.08)
  const phase = rand() * Math.PI * 2
  ctx.globalAlpha = 0.5
  ctx.strokeStyle = palette.light
  ctx.lineWidth = 1.2
  ctx.beginPath()
  for (let x = 0; x <= w; x += 3) {
    const y =
      h * 0.52 +
      Math.sin((x / w) * Math.PI * 6 + phase) * amplitude * (0.5 + rand() * 0.5)
    if (x === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()

  // 弧线：给画面一点轨道感
  ctx.globalAlpha = 0.2
  ctx.strokeStyle = palette.accent
  for (let i = 0; i < 3; i++) {
    ctx.beginPath()
    ctx.arc(
      w * (0.3 + rand() * 0.4),
      h * (0.25 + rand() * 0.5),
      w * (0.12 + rand() * 0.22),
      0,
      Math.PI * 2
    )
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  const region = titleRegion(h, options.titlePlacement)
  const titleTop = region.top
  const titleBottom = region.bottom
  drawHorizontalTitle(ctx, title, splitTitle(title), w, titleTop, titleBottom)
  drawAiBand(ctx, w, h)
  drawAiAuthor(ctx, author, w, h)

  ctx.font = `600 9px ${AI_FONT_FAMILY}`
  ctx.fillStyle = palette.accent
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.globalAlpha = 0.85
  ctx.fillText('生成艺术', 12, 11)
  ctx.globalAlpha = 1

  return canvas.toDataURL('image/png')
}
