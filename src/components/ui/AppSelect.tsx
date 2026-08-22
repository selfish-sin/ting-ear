import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import AnchoredDropdown, { type DropdownAnchor } from './AnchoredDropdown'
import { cn } from '../../utils/cn'

/**
 * 共享下拉选择：按钮显示当前选项 label，点开用 AnchoredDropdown 面板选择，
 * 不渲染原生 <select>（避免 Electron 里原生控件样式/焦点行为不一致）。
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
  const buttonRef = useRef<HTMLButtonElement>(null)
  const current = options.find((opt) => opt.value === value)

  const toggle = () => {
    const el = buttonRef.current
    if (!el) return
    if (!open) {
      const rect = el.getBoundingClientRect()
      setAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    }
    setOpen((value2) => !value2)
  }

  return (
    <div className={cn('relative inline-flex', className)}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggle}
        className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/5"
      >
        <span className="max-w-[12rem] truncate">{current?.label ?? value}</span>
        <ChevronDown className="h-3 w-3 opacity-50" />
      </button>
      <AnchoredDropdown open={open} anchor={anchor} onClose={() => setOpen(false)}>
        <div role="listbox" aria-label={ariaLabel}>
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              onClick={() => {
                onChange(opt.value)
                setOpen(false)
              }}
              className={cn(
                'flex w-full items-center px-3 py-2 text-left text-sm transition-colors',
                opt.value === value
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
