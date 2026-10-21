import type { ReactNode } from 'react'
import { cn } from '../../utils/cn'

export const settingsInputClass =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-primary '

export const settingsBtnClass =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors'

/** 与 .field-input 同高（text-sm + py-2 + 边框 = 38px）的行内次级按钮：和输入框同排时用，避免 30/38 混排 */
export const settingsFieldBtnClass =
  'inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-medium text-fg transition-colors hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-50 '

export function SettingsPageHeader({
  title,
  description
}: {
  title: string
  description?: string
}) {
  return (
    <div className="mb-5">
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      {description ? (
        <p className="mt-1 text-[12px] leading-relaxed text-fg-subtle">{description}</p>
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
        <h4 className="text-sm font-medium text-fg">{title}</h4>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-relaxed text-fg-subtle">{description}</p>
        ) : null}
      </div>
      {bare ? (
        children
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line/80 bg-surface/40">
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
        <div className="text-sm text-fg">{label}</div>
        {description ? <div className="mt-0.5 text-[11px] leading-relaxed text-fg-subtle">{description}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export { Switch as SettingsSwitch } from '../ui/Switch'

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
              : 'border-line text-fg-muted hover:border-primary/30'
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
        'rounded-xl border border-line/80 bg-surface/50 p-3 shadow-sm',
        className
      )}
    >
      {children}
    </div>
  )
}
