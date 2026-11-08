import { Loader2 } from 'lucide-react'
import { cn } from '../../utils/cn'

export type LoadingOverlayVariant = 'fullscreen' | 'panel' | 'inline'

interface LoadingOverlayProps {
  visible: boolean
  /** 主文案，如「正在打开书架…」 */
  message?: string
  /** 次要说明 */
  detail?: string
  variant?: LoadingOverlayVariant
  className?: string
  /** 传入时在进度条下渲染「取消」文字按钮（仅 fullscreen 分支），用于可中断的导入 */
  onCancel?: () => void
}

/**
 * 统一加载缓冲层：启动 / 打开书 / 阅读器配件加载时盖住卡顿。
 */
export default function LoadingOverlay({
  visible,
  message = '加载中…',
  detail,
  variant = 'fullscreen',
  className,
  onCancel
}: LoadingOverlayProps) {
  if (!visible) return null

  if (variant === 'inline') {
    return (
      <div
        className={cn(
          'flex items-center justify-center gap-2 py-8 text-sm text-fg-muted',
          className
        )}
        role="status"
        aria-live="polite"
      >
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
        <span>{message}</span>
      </div>
    )
  }

  if (variant === 'panel') {
    return (
      <div
        className={cn(
          'absolute inset-0 z-30 flex items-center justify-center bg-surface/80 backdrop-blur-[2px]',
          className
        )}
        role="status"
        aria-live="polite"
      >
        <div className="flex flex-col items-center gap-3 px-6 text-center">
          <div className="relative">
            <div className="h-12 w-12 rounded-full border-2 border-primary/20" />
            <Loader2 className="absolute inset-0 m-auto h-12 w-12 animate-spin text-primary" />
          </div>
          <div>
            <p className="text-sm font-medium text-fg">{message}</p>
            {detail ? (
              <p className="mt-1 max-w-xs text-xs text-fg-subtle">{detail}</p>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  // fullscreen
  return (
    <div
      className={cn(
        'fixed inset-0 z-[100] flex items-center justify-center bg-surface-muted/95',
        className
      )}
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-4 px-8 text-center">
        <div className="relative flex h-16 w-16 items-center justify-center">
          <div className="absolute inset-0 rounded-2xl bg-primary/10 animate-pulse" />
          <Loader2 className="relative h-9 w-9 animate-spin text-primary" />
        </div>
        <div>
          <p className="text-base font-semibold text-fg">听伴</p>
          <p className="mt-1.5 text-sm text-fg-muted">{message}</p>
          {detail ? (
            <p className="mt-1 max-w-sm text-xs text-fg-subtle">{detail}</p>
          ) : null}
        </div>
        {/* 轻量进度感：不确定进度条 */}
        <div className="h-1 w-40 overflow-hidden rounded-full bg-line">
          <div className="h-full w-1/2 animate-[loading-bar_1.2s_ease-in-out_infinite] rounded-full bg-primary" />
        </div>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs text-fg-subtle transition-colors hover:text-fg"
          >
            取消
          </button>
        ) : null}
      </div>
      <style>{`
        @keyframes loading-bar {
          0% { transform: translateX(-100%); }
          50% { transform: translateX(100%); }
          100% { transform: translateX(200%); }
        }
      `}</style>
    </div>
  )
}
