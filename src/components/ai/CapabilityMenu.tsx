import { Switch } from '../ui/Switch'
import { cn } from '../../utils/cn'

export type ForceMode = 'none' | 'any' | 'academic'

/**
 * 能力菜单（纯展示，不连 store）：
 * - 默认能力：书内检索 / 记忆库 / 联网 / 学术检索 / MCP，用 Switch，改动后跨轮次记住。
 * - 本轮：先查资料再答 / 先查论文，aria-pressed 按钮，互斥；再点已选项回到 'none'。
 * - 回调由上层（AiChatPanel / ChatInput）注入。
 */
export function CapabilityMenu(props: {
  retrieval: boolean
  nmem: boolean
  web: boolean
  academic: boolean
  mcp: boolean
  forceMode: ForceMode
  forceDisabled: boolean
  academicRoundDisabled: boolean
  onToggleRetrieval: () => void
  onToggleNmem: () => void
  onToggleWeb: () => void
  onToggleAcademic: () => void
  onToggleMcp: () => void
  onForceMode: (mode: ForceMode) => void
}): JSX.Element {
  const {
    retrieval,
    nmem,
    web,
    academic,
    mcp,
    forceMode,
    forceDisabled,
    academicRoundDisabled,
    onToggleRetrieval,
    onToggleNmem,
    onToggleWeb,
    onToggleAcademic,
    onToggleMcp,
    onForceMode
  } = props

  const toggles: Array<{ label: string; on: boolean; onChange: () => void }> = [
    { label: '书内检索', on: retrieval, onChange: onToggleRetrieval },
    { label: '记忆库', on: nmem, onChange: onToggleNmem },
    { label: '联网', on: web, onChange: onToggleWeb },
    { label: '学术检索', on: academic, onChange: onToggleAcademic },
    { label: 'MCP', on: mcp, onChange: onToggleMcp }
  ]

  // 本轮项：点击已选中项 → 回到 'none'（互斥）
  const roundItems: Array<{
    label: string
    pressed: boolean
    disabled: boolean
    onPress: () => void
  }> = [
    {
      label: '先查资料再答',
      pressed: forceMode === 'any',
      disabled: forceDisabled,
      onPress: () => onForceMode(forceMode === 'any' ? 'none' : 'any')
    },
    {
      label: '先查论文',
      pressed: forceMode === 'academic',
      disabled: academicRoundDisabled,
      onPress: () => onForceMode(forceMode === 'academic' ? 'none' : 'academic')
    }
  ]

  return (
    <div className="space-y-3 text-sm">
      <div>
        <div className="mb-1 text-xs text-gray-500 dark:text-gray-400">
          默认能力（改了就记住）
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {toggles.map((t) => (
            <label
              key={t.label}
              className="flex cursor-pointer items-center gap-1.5"
            >
              <Switch on={t.on} onChange={() => t.onChange()} />
              <span className="text-gray-700 dark:text-gray-300">{t.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 text-xs text-gray-500 dark:text-gray-400">
          本轮（只对下一句，发送后关）
        </div>
        <div className="flex flex-wrap gap-2">
          {roundItems.map((item) => (
            <button
              key={item.label}
              type="button"
              aria-pressed={item.pressed}
              disabled={item.disabled}
              onClick={item.onPress}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors',
                item.pressed
                  ? 'border-primary bg-primary text-white'
                  : 'border-gray-300 bg-transparent text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800',
                item.disabled && 'cursor-not-allowed opacity-40'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export default CapabilityMenu
