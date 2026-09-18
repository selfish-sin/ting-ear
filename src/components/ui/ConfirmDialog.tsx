import { useEffect, useRef, type ReactNode } from 'react'
import { FOCUSABLE_SELECTOR, nextFocusIndex } from '../../utils/uiKeyboard'
import { Switch } from './Switch'

/**
 * 共享确认对话框：遮罩 + 面板 + Esc 关闭 + Tab 焦点锁在框内。
 * 危险操作可红底确认并带附加勾选。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger,
  checkboxLabel,
  checkboxChecked,
  onCheckboxChange,
  onConfirm,
  onCancel,
  children
}: {
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  checkboxLabel?: string
  checkboxChecked?: boolean
  onCheckboxChange?: (v: boolean) => void
  onConfirm: () => void
  onCancel: () => void
  /** 自定义内容区（置于说明/勾选之后、按钮之前），需自备可聚焦控件的 Tab 锁配合 */
  children?: ReactNode
}): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocusRef.current = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    panel?.focus()

    const focusables = (): HTMLElement[] => {
      if (!panel) return []
      return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute('disabled')
      )
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
        return
      }
      if (e.key !== 'Tab') return
      const nodes = focusables()
      if (nodes.length === 0) {
        e.preventDefault()
        panel?.focus()
        return
      }
      const from = nodes.indexOf(document.activeElement as HTMLElement)
      const next = nextFocusIndex(from, e.shiftKey ? -1 : 1, nodes.length)
      e.preventDefault()
      nodes[next]?.focus()
    }

    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previousFocusRef.current?.focus?.()
    }
  }, [open, onCancel])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-modal flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={onCancel} />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="panel-surface panel-dialog relative z-10 w-full max-w-md rounded-2xl p-5 bg-white/80 dark:bg-dark-surface/80 outline-none"
      >
        <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">{title}</h3>
        {description ? (
          <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-gray-400">{description}</p>
        ) : null}
        {checkboxLabel ? (
          <label className="mt-4 flex items-center justify-between gap-3">
            <span className="text-sm text-gray-700 dark:text-gray-200">{checkboxLabel}</span>
            <Switch
              on={Boolean(checkboxChecked)}
              onChange={(v) => onCheckboxChange?.(v)}
              label={checkboxLabel}
            />
          </label>
        ) : null}
        {children}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="btn-secondary">
            {cancelLabel ?? '取消'}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={
              danger
                ? 'inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-red-700'
                : 'btn-primary'
            }
          >
            {confirmLabel ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  )
}
