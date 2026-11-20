import { useEffect, useState, useCallback } from 'react'
import { X, CheckCircle2, AlertCircle, AlertTriangle, Info } from 'lucide-react'
import type { ToastItem } from '../global'

interface ToastContainerProps {
  toasts: ToastItem[]
  onRemove: (id: string) => void
}

const iconMap = {
  success: CheckCircle2,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info
}

const styleMap = {
  success: {
    icon: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    bar: 'bg-emerald-500'
  },
  error: {
    icon: 'bg-red-500/15 text-red-600 dark:text-red-400',
    bar: 'bg-red-500'
  },
  warning: {
    icon: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    bar: 'bg-amber-500'
  },
  info: {
    icon: 'bg-primary/15 text-primary',
    bar: 'bg-primary'
  }
}

export default function ToastContainer({ toasts, onRemove }: ToastContainerProps) {
  return (
    <div className="fixed top-12 right-4 z-toast flex flex-col gap-2.5 pointer-events-none">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onRemove={onRemove} />
      ))}
    </div>
  )
}

function Toast({ toast, onRemove }: { toast: ToastItem; onRemove: (id: string) => void }) {
  const [isExiting, setIsExiting] = useState(false)
  const Icon = iconMap[toast.type]
  const styles = styleMap[toast.type]

  useEffect(() => {
    // 错误信息更需要被读完：默认比其他类型停留更久（可被显式 duration 覆盖）
    const duration = toast.duration ?? (toast.type === 'error' ? 7000 : 3000)
    const exitTimer = setTimeout(() => {
      setIsExiting(true)
      setTimeout(() => onRemove(toast.id), 280)
    }, duration)
    return () => clearTimeout(exitTimer)
  }, [toast.id, toast.duration, toast.type, onRemove])

  const handleClose = useCallback(() => {
    setIsExiting(true)
    setTimeout(() => onRemove(toast.id), 280)
  }, [toast.id, onRemove])

  // 成功/信息提示只是「知道了」，占位要小；错误/警告信息长、需要读完，保留大尺寸
  const compact = toast.type === 'success' || toast.type === 'info'

  return (
    <div
      className={`pointer-events-auto relative overflow-hidden flex items-center gap-2
        pl-2.5 pr-2 rounded-2xl
        bg-surface/90
        border border-line/80
        shadow-card backdrop-blur-md
        ${compact ? 'py-1.5 min-w-[180px] max-w-[320px] gap-2' : 'py-2.5 min-w-[280px] max-w-[400px] gap-3'}
        ${isExiting ? 'toast-exit' : 'toast-enter'}`}
    >
      <div
        className={`flex items-center justify-center flex-shrink-0 ${styles.icon} ${
          compact ? 'h-6 w-6 rounded-lg' : 'h-8 w-8 rounded-xl'
        }`}
      >
        <Icon className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} strokeWidth={2.2} />
      </div>
      <span
        className={`leading-snug text-fg flex-1 font-medium ${compact ? 'text-xs' : 'text-[13px]'}`}
      >
        {toast.message}
      </span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick()
            handleClose()
          }}
          className="flex-shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10"
        >
          {toast.action.label}
        </button>
      )}
      <button
        onClick={handleClose}
        className="icon-btn-sm flex-shrink-0"
        aria-label="关闭"
      >
        <X className="w-3.5 h-3.5" />
      </button>
      <div className={`absolute bottom-0 left-0 right-0 h-0.5 opacity-80 ${styles.bar}`} />
    </div>
  )
}
