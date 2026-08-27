import { useState } from 'react'
import type { AiConvScope } from '../../global'
import { cn } from '../../utils/cn'
import { ConfirmDialog } from '../ui/ConfirmDialog'

/**
 * 新建对话范围确认框：单选「全书 / 本章」（默认本章）。
 * 分章难分的书或不限单章的提问选「全书」——全书会话以整本大纲为上下文、整本检索作答，不随切章顶掉。
 */
export default function NewConversationScopeDialog({
  open,
  onCancel,
  onConfirm
}: {
  open: boolean
  onCancel: () => void
  onConfirm: (scope: AiConvScope) => void
}) {
  const [scope, setScope] = useState<AiConvScope>('chapter')
  return (
    <ConfirmDialog
      open={open}
      title="新建对话"
      description="按当前章节提问选「本章」；跨章节讨论（全书视角）选「全书」，全书会话以整本大纲为上下文。"
      confirmLabel="开始对话"
      cancelLabel="取消"
      onCancel={onCancel}
      onConfirm={() => {
        const picked = scope
        setScope('chapter')
        onConfirm(picked)
      }}
    >
      <div className="mt-4 grid gap-1.5" role="radiogroup" aria-label="对话范围">
        {(
          [
            ['chapter', '本章', '围绕当前章节回答，注入本章正文与本章检索'],
            ['book', '全书', '以整本大纲为上下文 + 整本检索，不随切章切换']
          ] as const
        ).map(([value, label, hint]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={scope === value}
            onClick={() => setScope(value)}
            className={cn(
              'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
              scope === value
                ? 'border-primary/50 bg-primary/5'
                : 'border-gray-200 hover:border-gray-300 dark:border-dark-border dark:hover:border-gray-600'
            )}
          >
            <span
              className={cn(
                'mt-0.5 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded-full border',
                scope === value ? 'border-primary' : 'border-gray-300 dark:border-gray-500'
              )}
            >
              {scope === value && <span className="h-2 w-2 rounded-full bg-primary" />}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-gray-800 dark:text-gray-100">{label}</span>
              <span className="block text-xs leading-relaxed text-gray-400">{hint}</span>
            </span>
          </button>
        ))}
      </div>
    </ConfirmDialog>
  )
}