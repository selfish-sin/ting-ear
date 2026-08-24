import { cn } from '../../utils/cn'

/**
 * 共享分段选择控件：灰底轨道，选中项实心主色白字（与 ModeSwitch 一致）。
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel
}: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: string }>
  ariaLabel?: string
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn('inline-flex items-center rounded-xl bg-black/5 p-0.5 dark:bg-white/5')}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            'rounded-lg px-3 py-1.5 text-sm transition-colors',
            value === opt.value
              ? 'bg-primary font-medium text-white shadow-soft'
              : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
