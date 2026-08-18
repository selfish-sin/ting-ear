import type { ReactNode } from 'react'
import { cn } from '../../utils/cn'

export const settingsInputClass =
  'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none focus:border-primary dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100'

export const settingsBtnClass =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors'

export function SettingsPageHeader({
  title,
  description
}: {
  title: string
  description?: string
}) {
  return (
    <div className="mb-5">
      <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">{title}</h3>
      {description ? (
        <p className="mt-1 text-[12px] leading-relaxed text-gray-400">{description}</p>
      ) : null}
    </div>
  )
}

export function SettingsSection({
  id,
  title,
  description,
  children,
  bare = false
}: {
  id?: string
  title: string
  description?: string
  children: ReactNode
  /** true = 不套分组边框，给卡片列表用 */
  bare?: boolean
}) {
  return (
    <section data-settings-anchor={id} className="mb-6">
      <div className="mb-2.5">
        <h4 className="text-sm font-medium text-gray-800 dark:text-gray-100">{title}</h4>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-relaxed text-gray-400">{description}</p>
        ) : null}
      </div>
      {bare ? (
        children
      ) : (
        <div className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200/80 bg-white/40 dark:divide-gray-700/60 dark:border-gray-600/80 dark:bg-white/5">
          {children}
        </div>
      )}
    </section>
  )
}

export function SettingsRow({
  label,
  description,
  children,
  align = 'center'
}: {
  label: string
  description?: string
  children: ReactNode
  align?: 'center' | 'start'
}) {
  return (
    <div
      className={cn(
        'flex justify-between gap-4 px-3.5 py-2.5',
        align === 'start' ? 'items-start' : 'items-center'
      )}
    >
      <div className="min-w-0">
        <div className="text-sm text-gray-700 dark:text-gray-200">{label}</div>
        {description ? <div className="mt-0.5 text-[11px] leading-relaxed text-gray-400">{description}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SettingsSwitch({
  on,
  onChange,
  label
}: {
  on: boolean
  onChange: (v: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
        on ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
          on ? 'translate-x-[18px]' : 'translate-x-0.5'
        )}
      />
    </button>
  )
}

export function SettingsSlider({
  value,
  min,
  max,
  step,
  onChange,
  display,
  disabled
}: {
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  display: string
  disabled?: boolean
}) {
  return (
    <div className="flex min-w-[168px] items-center gap-2">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-32 accent-primary disabled:opacity-40"
      />
      <span className="w-11 text-right text-xs tabular-nums text-primary">{display}</span>
    </div>
  )
}

export function SettingsSegmented<T extends string>({
  value,
  onChange,
  options
}: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: string }>
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            'rounded-lg border px-3 py-1.5 text-xs transition-colors',
            value === opt.value
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-gray-200 text-gray-600 hover:border-primary/30 dark:border-gray-700 dark:text-gray-300'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

export function SettingsCard({
  children,
  className,
  id
}: {
  children: ReactNode
  className?: string
  id?: string
}) {
  return (
    <div
      data-settings-anchor={id}
      className={cn(
        'rounded-xl border border-gray-200/80 bg-white/50 p-3 shadow-sm dark:border-gray-600/80 dark:bg-white/5',
        className
      )}
    >
      {children}
    </div>
  )
}
