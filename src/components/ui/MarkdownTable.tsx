import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '../../utils/cn'

interface MarkdownTableProps extends ComponentPropsWithoutRef<'table'> {
  /** react-markdown 传入的 AST 节点，不能落到 DOM 上 */
  node?: unknown
}

/**
 * ReactMarkdown 的 table 渲染器（对话/大纲共用）：
 * 外层横向滚动容器 + 表格最小宽度=内容宽度，窄侧栏里多列表格不再被压成一字宽或撑破容器。
 */
export function MarkdownTable({ node: _node, className, ...props }: MarkdownTableProps) {
  return (
    <div className="my-2 max-w-full overflow-x-auto">
      <table
        {...props}
        className={cn('w-full min-w-max border-collapse text-xs', className)}
      />
    </div>
  )
}
