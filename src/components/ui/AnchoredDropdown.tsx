import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface DropdownAnchor {
  top: number
  left: number
  width: number
}

interface AnchoredDropdownProps {
  open: boolean
  /** 点击按钮时取得的 rect，面板 fixed 定位锚定其下方 */
  anchor: DropdownAnchor | null
  /** 点击面板外区域关闭 */
  onClose: () => void
  /** 面板最小宽度（锚点按钮更窄时放宽，保证章节名放得下） */
  minWidth?: number
  /** left=面板左缘对齐按钮（默认）；right=右缘对齐（靠右的按钮防出窗） */
  align?: 'left' | 'right'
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
  children
}: AnchoredDropdownProps) {
  if (!open || !anchor) return null
  const panelWidth = Math.max(minWidth, anchor.width)
  const panelLeft = align === 'right' ? anchor.left + anchor.width - panelWidth : anchor.left
  return createPortal(
    <>
      <div className="fixed inset-0 z-[99]" onClick={onClose} />
      <div
        data-dropdown-panel="true"
        className="fixed z-[100] mt-1 max-h-72 overflow-y-auto rounded-xl border border-gray-200 bg-white py-1 shadow-card dark:border-dark-border dark:bg-dark-raised"
        style={{ top: anchor.top, left: panelLeft, width: panelWidth }}
      >
        {children}
      </div>
    </>,
    document.body
  )
}
