import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '../../utils/cn'

/**
 * 按钮的唯一实现。
 *
 * 新代码一律用 `<Button variant="…" size="…">`；需要挂在非 button 元素上时用
 * `buttonVariants({ variant, size })` 取类名，不要手拼 px/py/rounded。
 * 视觉值全部来自语义 token（bg-surface / text-fg / border-line），
 * 浅色与暗色共用同一套类，禁止再加 dark: 变体。
 */
export const buttonVariants = cva(
  'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40',
  {
    variants: {
      variant: {
        primary:
          'bg-primary text-white shadow-soft hover:bg-primary-600 hover:shadow-glow active:bg-primary-700',
        secondary: 'bg-surface-muted text-fg hover:bg-line/90',
        outline: 'border border-line bg-surface text-fg hover:bg-surface-muted',
        ghost: 'text-fg-muted hover:bg-primary/10 hover:text-primary',
        danger: 'bg-red-600 text-white hover:bg-red-700 active:bg-red-800',
        link: 'text-primary underline-offset-2 hover:underline'
      },
      size: {
        xs: 'h-7 gap-1 rounded-lg px-2 text-xs',
        sm: 'h-8 gap-1.5 rounded-lg px-3 text-xs',
        md: 'h-9 gap-1.5 rounded-xl px-3.5 text-sm',
        lg: 'h-10 gap-2 rounded-xl px-4 text-sm',
        /** 与 .field-input 同高（38px），用于和输入框同排 */
        field: 'h-[38px] gap-1.5 rounded-xl px-3 text-sm'
      },
      block: { true: 'w-full', false: '' },
      iconOnly: { true: 'px-0', false: '' }
    },
    compoundVariants: [
      { iconOnly: true, size: 'xs', class: 'w-7' },
      { iconOnly: true, size: 'sm', class: 'w-8' },
      { iconOnly: true, size: 'md', class: 'w-9' },
      { iconOnly: true, size: 'lg', class: 'w-10' },
      { iconOnly: true, size: 'field', class: 'w-[38px]' }
    ],
    defaultVariants: { variant: 'secondary', size: 'sm', block: false, iconOnly: false }
  }
)

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** 显示加载态并自动禁用点击 */
  loading?: boolean
  children?: ReactNode
}

export function Button({
  className,
  variant,
  size,
  block,
  iconOnly,
  loading = false,
  disabled,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(buttonVariants({ variant, size, block, iconOnly }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  )
}
