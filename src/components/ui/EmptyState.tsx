import type { ReactNode } from 'react'

/**
 * 共享空状态：书架为空、列表无结果等场景的统一占位。
 */
export function EmptyState({
  icon,
  title,
  description,
  action
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
      {icon ? (
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          {icon}
        </div>
      ) : null}
      <div className="text-base font-semibold text-gray-800 dark:text-gray-100">{title}</div>
      {description ? <div className="text-sm text-gray-400">{description}</div> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  )
}
