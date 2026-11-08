import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { FOCUSABLE_SELECTOR, nextFocusIndex } from '../../utils/uiKeyboard'
import { useSettingsStore } from '../../stores/settingsStore'
import {
  APP_SHORTCUTS,
  SHORTCUT_ACTION_LIST,
  normalizeShortcuts,
  acceleratorToKeys
} from '../../shortcuts'

/** 键帽 chip：与 SystemSettingsPage 同款语义 token（border-line / bg-surface-muted / text-fg） */
function KeyCaps({ keys }: { keys: string[] }): JSX.Element {
  if (keys.length === 0) {
    return <span className="text-xs text-fg-subtle">未设置</span>
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((k, i) => (
        <kbd
          key={i}
          className="inline-flex h-5 min-w-[20px] items-center justify-center rounded border border-line bg-surface-muted px-1 text-[11px] font-medium text-fg"
        >
          {k}
        </kbd>
      ))}
    </span>
  )
}

/** 一行：左说明（主标题 + 副标 scope/description），右键帽 */
function ShortcutRow({
  label,
  hint,
  keys
}: {
  label: string
  hint?: string
  keys: string[]
}): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line/60 py-2 last:border-b-0">
      <div className="min-w-0">
        <div className="text-sm text-fg">{label}</div>
        {hint ? <div className="mt-0.5 text-xs text-fg-subtle">{hint}</div> : null}
      </div>
      <KeyCaps keys={keys} />
    </div>
  )
}

function SectionTitle({ children }: { children: ReactNode }): JSX.Element {
  return (
    <h4 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-fg-muted first:mt-0">
      {children}
    </h4>
  )
}

/**
 * 快捷键帮助面板：仿 ConfirmDialog 视觉（遮罩 + panel-surface 圆角卡 + Esc/点遮罩关 + Tab 焦点锁）。
 * 两节数据源唯一：应用内 = APP_SHORTCUTS；全局 = SHORTCUT_ACTION_LIST × 当前设置加速器。
 * 由 TitleBar 键盘按钮或 `?` 键唤起。
 */
export default function ShortcutHelpDialog({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts)
  const normalized = normalizeShortcuts(shortcuts)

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
        onClose()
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
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-modal flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="键盘快捷键"
    >
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="panel-surface panel-dialog relative z-10 w-full max-w-lg rounded-2xl bg-surface/80 p-5 outline-none"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-fg">键盘快捷键</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-fg-subtle transition-colors hover:text-fg"
            title="关闭"
            aria-label="关闭"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-3 max-h-[60vh] overflow-y-auto pr-1">
          <SectionTitle>应用内</SectionTitle>
          <div>
            {APP_SHORTCUTS.map((item) => (
              <ShortcutRow
                key={item.label}
                label={item.label}
                hint={item.scope}
                keys={item.keys.flatMap((k) => k.split('+'))}
              />
            ))}
          </div>

          <SectionTitle>全局</SectionTitle>
          <div>
            {SHORTCUT_ACTION_LIST.map((item) => (
              <ShortcutRow
                key={item.key}
                label={item.label}
                hint={item.description}
                keys={acceleratorToKeys(normalized[item.key])}
              />
            ))}
          </div>
        </div>

        <p className="mt-4 border-t border-line pt-3 text-xs text-fg-subtle">
          全局快捷键可在 设置 → 系统 → 快捷键 修改
        </p>
      </div>
    </div>
  )
}