import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import AnchoredDropdown, { type DropdownAnchor } from './AnchoredDropdown'
import { cn } from '../../utils/cn'
import { wrapIndex } from '../../utils/uiKeyboard'

/**
 * 共享下拉选择：按钮显示当前选项 label，点开用 AnchoredDropdown 面板选择，
 * 不渲染原生 <select>（避免 Electron 里原生控件样式/焦点行为不一致）。
 * 打开后可用上下键移动高亮、Enter 选中、Esc 关闭。
 */
export function AppSelect<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  className
}: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: string }>
  ariaLabel?: string
  className?: string
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<DropdownAnchor | null>(null)
  const [highlight, setHighlight] = useState(0)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const current = options.find((opt) => opt.value === value)

  const closeMenu = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const openMenu = () => {
    const el = buttonRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    setAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    const idx = options.findIndex((opt) => opt.value === value)
    setHighlight(idx >= 0 ? idx : 0)
    setOpen(true)
  }

  const selectAt = (index: number) => {
    const opt = options[index]
    if (!opt) return
    onChange(opt.value)
    closeMenu()
  }

  const toggle = () => {
    if (open) closeMenu()
    else openMenu()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlight((h) => wrapIndex(h, 1, options.length))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlight((h) => wrapIndex(h, -1, options.length))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const opt = options[highlight]
        if (!opt) return
        onChange(opt.value)
        setOpen(false)
        buttonRef.current?.focus()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, highlight, options, onChange])

  return (
    <div className={cn('relative inline-flex', className)}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggle}
        onKeyDown={(e) => {
          if (open) return
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openMenu()
          }
        }}
        className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/5"
      >
        <span className="max-w-[12rem] truncate">{current?.label ?? value}</span>
        <ChevronDown className="h-3 w-3 opacity-50" />
      </button>
      <AnchoredDropdown open={open} anchor={anchor} onClose={() => setOpen(false)}>
        <div
          role="listbox"
          id={listId}
          aria-label={ariaLabel}
          aria-activedescendant={`${listId}-opt-${highlight}`}
        >
          {options.map((opt, index) => (
            <button
              key={opt.value}
              id={`${listId}-opt-${index}`}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => selectAt(index)}
              className={cn(
                'flex w-full items-center px-3 py-2 text-left text-sm transition-colors',
                index === highlight
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </AnchoredDropdown>
    </div>
  )
}
