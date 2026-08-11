import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const WIDTH_PX: Record<string, number> = { 'w-64': 256, 'w-72': 288, 'w-80': 320 }

/**
 * 来源引用弹层：portal 到 body，固定定位 + 高 z，永不被面板内其它块遮挡。
 * 自动消失：点击外部任意处 / 按 Esc / 滚动（含容器滚动） / 窗口 resize / 再次点击触发钮。
 */
export default function SourcePopover({
  triggerClassName = '',
  triggerTitle,
  triggerContent,
  popoverClassName = 'w-72',
  children
}: {
  triggerClassName?: string
  triggerTitle?: string
  triggerContent: ReactNode
  popoverClassName?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const triggerRect = triggerRef.current?.getBoundingClientRect()
    if (!triggerRect) return
    const width = WIDTH_PX[popoverClassName] || 288
    const gap = 6
    const top = triggerRect.bottom + gap
    let left = triggerRect.left
    // 视口内 clamp：优先左对齐，右侧不够则右对齐（贴视口右缘）
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8)
    }
    setPos({ top, left })
  }, [open, popoverClassName])

  useEffect(() => {
    if (!open) return
    const dismissFromPointer = (event: PointerEvent) => {
      if (
        !popoverRef.current?.contains(event.target as Node) &&
        !triggerRef.current?.contains(event.target as Node)
      ) {
        setOpen(false)
      }
    }
    // 滚轮：仅当滚动发生在弹层外的祖先容器时才关闭（弹层内的滚动不受影响）
    const dismissFromWheel = (event: WheelEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    const dismissFromResize = () => setOpen(false)
    const dismissFromKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', dismissFromPointer)
    document.addEventListener('wheel', dismissFromWheel, true)
    window.addEventListener('resize', dismissFromResize)
    window.addEventListener('keydown', dismissFromKey)
    return () => {
      document.removeEventListener('pointerdown', dismissFromPointer)
      document.removeEventListener('wheel', dismissFromWheel, true)
      window.removeEventListener('resize', dismissFromResize)
      window.removeEventListener('keydown', dismissFromKey)
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={triggerTitle}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={triggerClassName}
      >
        {triggerContent}
      </button>
      {open && pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              style={{ top: pos.top, left: pos.left }}
              className={`fixed z-[300] ${popoverClassName} rounded-md border border-gray-200 bg-white p-3 text-left text-xs font-normal leading-5 text-gray-700 shadow-lg dark:border-dark-border dark:bg-dark-surface dark:text-gray-200`}
            >
              {children}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
