import { cn } from '../../utils/cn'
import type { ForceCallMode } from '../../stores/aiStore'

/**
 * 能力菜单（纯展示，不连 store）——一张能力列表，每行 = 能力名 + 「强制」按钮：
 * - 默认自动调用：模型按需使用（书内检索始终开启；其余能力按设置可用）。
 * - 点行尾「强制」按钮 = 该能力每轮强制调用，直到手动解除；可多开。aria-pressed 按钮。
 * - 回调由上层（AiChatPanel / ChatInput）注入。
 */
export function CapabilityMenu(props: {
  retrieval: boolean
  nmem: boolean
  web: boolean
  academic: boolean
  mcp: boolean
  /** 当前被「强制调用」的能力集合 */
  forced: ForceCallMode[]
  forceDisabled: boolean
  academicForceDisabled: boolean
  /** global：全库对话页字样（书内检索 → 全库检索） */
  variant?: 'book' | 'global'
  onToggleRetrieval: () => void
  onToggleNmem: () => void
  onToggleWeb: () => void
  onToggleAcademic: () => void
  onToggleMcp: () => void
  onToggleForce: (mode: ForceCallMode) => void
}): JSX.Element {
  const { forced, forceDisabled, academicForceDisabled, onToggleForce, variant = 'book' } = props

  const forceBtnClass = (pressed: boolean, disabled: boolean) =>
    cn(
      'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
      pressed
        ? 'border-primary bg-primary text-white'
        : 'border-gray-300 bg-transparent text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800',
      disabled && 'cursor-not-allowed opacity-40'
    )

  const rows: Array<{
    name: string
    note?: string
    mode?: ForceCallMode
    disabled?: boolean
    title?: string
  }> = [
    { name: variant === 'global' ? '全库检索' : '书内检索', note: '始终开启', mode: 'book' },
    { name: '知识库（NMEM）', mode: 'nmem' },
    { name: '联网', mode: 'web' },
    { name: '学术检索', mode: 'academic', disabled: academicForceDisabled },
    { name: 'MCP', note: '自动可用' }
  ]

  return (
    <div className="space-y-2 text-sm">
      <div className="text-[11px] leading-4 text-gray-500 dark:text-gray-400">
        默认自动调用（模型按需使用）；点「强制」则每轮调用，直到手动解除
      </div>
      <div className="space-y-1">
        {rows.map((row) => {
          const isForced = row.mode ? forced.includes(row.mode) : false
          const disabled = row.mode ? forceDisabled || Boolean(row.disabled) : false
          return (
            <div key={row.name} className="flex items-center justify-between gap-2 py-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-gray-700 dark:text-gray-300">{row.name}</span>
                {row.note && (
                  <span className="shrink-0 text-[10px] text-gray-400 dark:text-gray-500">
                    {row.note}
                  </span>
                )}
              </div>
              {row.mode ? (
                <button
                  type="button"
                  aria-pressed={isForced}
                  disabled={disabled}
                  onClick={() => onToggleForce(row.mode as ForceCallMode)}
                  className={forceBtnClass(isForced, disabled)}
                  title={row.title ?? `${row.name}：打开则每轮强制调用`}
                >
                  强制
                </button>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default CapabilityMenu
