import type { ReactNode } from 'react'

/**
 * 页面工具栏：panel-chrome 横向布局，左主操作区 flex-1、右次操作区。
 */
export function PageToolbar({
  left,
  right
}: {
  left?: ReactNode
  right?: ReactNode
}): JSX.Element {
  return (
    <div className="panel-chrome flex items-center gap-3 px-4 py-2.5 border-b">
      <div className="flex-1 min-w-0">{left}</div>
      <div className="flex items-center gap-2">{right}</div>
    </div>
  )
}
