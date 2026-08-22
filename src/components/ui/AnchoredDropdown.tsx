import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface DropdownAnchor {
  top: number
  left: number
  width: number
}

interface AnchoredDropdownProps {
  open: boolean
  /** 点击按钮时取得的 rect。direction="down" 时面板锚定在 rect.top 下方；direction="up" 时锚定在 rect.top 上方 */
  anchor: DropdownAnchor | null
  /** 点击面板外区域关闭 */
  onClose: () => void
  /** 面板最小宽度（锚点按钮更窄时放宽，保证章节名放得下） */
  minWidth?: number
  /** left=面板左缘对齐按钮（默认）；right=右缘对齐（靠右的按钮防出窗） */
  align?: 'left' | 'right'
  /** down=面板在锚点下方展开（默认）；up=面板在锚点上方展开（输入区在面板底部的场景） */
  direction?: 'down' | 'up'
  /**
   * 允许子内容溢出面板可见（如嵌套的绝对定位子菜单）。
   * 默认 false：max-h-72 + overflow-y-auto 会把越界内容裁掉；
   * 面板内容本身很短、仅嵌套子菜单需要溢出时设 true，避免用 min-h 预留高度这种脆弱的 hack。
   */
  overflowVisible?: boolean
  children: ReactNode
}

/**
 * 顶栏下拉面板统一实现：portal 到 body + fixed 定位。
 *
 * 为什么不能内联 absolute：背景面板开启（data-panel-on）时顶栏 panel-chrome
 * 会带 backdrop-filter，成为独立叠层上下文；正文在其后渲染且自带叠层上下文，
 * 内联面板无论 z-index 多高都会被正文盖住。portal 到 body 后脱离一切上下文，
 * backdrop z-[99] / 面板 z-[100]（对齐 tailwind zIndex.dropdown=100），恒定最顶层。
 */
export default function AnchoredDropdown({
  open,
  anchor,
  onClose,
  minWidth = 224,
  align = 'left',
  direction = 'down',
  overflowVisible = false,
  children
}: AnchoredDropdownProps) {
  if (!open || !anchor) return null
  const panelWidth = Math.max(minWidth, anchor.width)
  const panelLeft = align === 'right' ? anchor.left + anchor.width - panelWidth : anchor.left
  // direction="up"：用 bottom 定位让面板从锚点上沿向上展开（无需预知面板高度）
  const positionStyle =
    direction === 'up'
      ? { bottom: window.innerHeight - anchor.top, left: panelLeft, width: panelWidth }
      : { top: anchor.top, left: panelLeft, width: panelWidth }
  const spacingClass = direction === 'up' ? 'mb-1' : 'mt-1'
  return createPortal(
    <>
      <div className="fixed inset-0 z-[99]" onClick={onClose} />
      <div
        data-dropdown-panel="true"
        className={`fixed z-[100] ${spacingClass} rounded-xl border border-gray-200 bg-white py-1 shadow-card dark:border-dark-border dark:bg-dark-raised ${
          overflowVisible ? 'overflow-visible' : 'max-h-72 overflow-y-auto'
        }`}
        style={positionStyle}
      >
        {children}
      </div>
    </>,
    document.body
  )
}
