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

/**
 * overlay 模式：AI 背景 + 程序叠字。
 * 版式：自动压暗/暗角/颗粒 → 标题（竖排或横排，副标题分级）→ 渐变信息带 + 作者译者。
 */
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
  drawAiScrim(ctx, w, h, sampleAverageLuminance(canvas))
  drawAiGrain(ctx, w, h)

  const titleTop = 26
  const titleBottom = h - AI_BAND_H - AI_TITLE_BOTTOM_PAD
  const split = splitTitle(title)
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
