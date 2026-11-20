import { memo, type ReactNode } from 'react'
import ModeSwitch from './ModeSwitch'

interface ReaderHeaderProps {
  /** 左侧内容：章节选择器等 */
  left?: ReactNode
  /** 右侧内容：工具按钮 */
  right?: ReactNode
  /** 沉浸模式隐藏整个顶栏 */
  immersive?: boolean
}

/**
 * 阅读器统一顶栏：左=章节/导航  中=模式切换  右=工具按钮
 * 两个模式（AI阅读/听书）共用此布局壳，各自传入自己的 left/right。
 */
function ReaderHeaderImpl({ left, right, immersive = false }: ReaderHeaderProps) {
  if (immersive) return null

  return (
    <header className="panel-chrome flex h-11 flex-shrink-0 items-center gap-2 border-b border-line/5 bg-surface/50 px-3 backdrop-blur-sm">
      {/* 左：章节选择等（窄窗口下让位，先保模式切换与播放控件） */}
      <div className="flex min-w-0 flex-1 basis-0 items-center gap-1">
        {left}
      </div>

      {/* 中：模式切换，始终居中且不可压缩 */}
      <div className="flex-shrink-0 px-1">
        <ModeSwitch />
      </div>

      {/* 右：工具按钮（各自不可压缩，宁可换到「更多」菜单也不挤中间） */}
      <div className="flex min-w-0 flex-1 basis-0 items-center justify-end gap-0.5 [&>*]:flex-shrink-0">
        {right}
      </div>
    </header>
  )
}

// memo：挡掉句子索引等无关更新；left/right 为 ReactNode 引用稳定时跳过重渲染
const ReaderHeader = memo(ReaderHeaderImpl)
export default ReaderHeader
