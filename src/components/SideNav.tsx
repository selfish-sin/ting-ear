import { useCallback, useEffect, useState } from 'react'
import {
  NAV_EXPANDED_KEY,
  NAV_TOOLS_OPEN_KEY,
  isToolView,
  readBoolFlag,
  writeBoolFlag
} from '../utils/navChrome'
import iconUrl from '../assets/icon.ico'
import { SideNavView } from './SideNavView'

export { SideNavView } from './SideNavView'

export type SideNavViewId = 'shelf' | 'player' | 'bookmarks' | 'history' | 'logs' | 'quicktext' | 'textclean'

interface SideNavProps {
  currentView: string
  onViewChange: (view: SideNavViewId) => void
  onOpenSettings: () => void
  onClose?: () => void
  /** 设置弹窗打开时高亮设置项 */
  settingsActive?: boolean
  /** 当前阅读的书名；null 表示没书，此时不渲染「正在读」 */
  currentBookTitle?: string | null
}

/**
 * 侧边栏包装层：只负责读 store / localStorage 并把数据喂给纯展示 SideNavView。
 * 展开状态、工具组折叠状态均持久化到 localStorage（见 navChrome.ts）。
 */
export default function SideNav({
  currentView,
  onViewChange,
  onOpenSettings,
  settingsActive = false,
  currentBookTitle
}: SideNavProps) {
  const [expanded, setExpanded] = useState(() => readBoolFlag(NAV_EXPANDED_KEY, false))
  const [toolsOpen, setToolsOpen] = useState(() => readBoolFlag(NAV_TOOLS_OPEN_KEY, false))
  // 正在某个工具视图时视为工具组打开
  const effectiveToolsOpen = isToolView(currentView) || toolsOpen

  // 持久化到 localStorage（放 effect 而非 setState updater：后者在 StrictMode 下可能被重复调用）
  useEffect(() => {
    writeBoolFlag(NAV_EXPANDED_KEY, expanded)
  }, [expanded])
  useEffect(() => {
    writeBoolFlag(NAV_TOOLS_OPEN_KEY, toolsOpen)
  }, [toolsOpen])

  const handleToggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev)
  }, [])

  const handleToggleTools = useCallback(() => {
    setToolsOpen((prev) => !prev)
  }, [])

  const handleViewChange = useCallback(
    (v: string) => {
      onViewChange(v as SideNavViewId)
    },
    [onViewChange]
  )

  return (
    <SideNavView
      expanded={expanded}
      toolsOpen={effectiveToolsOpen}
      currentView={currentView}
      currentBookTitle={currentBookTitle ?? null}
      settingsActive={settingsActive}
      logoUrl={iconUrl}
      onViewChange={handleViewChange}
      onOpenSettings={onOpenSettings}
      onToggleExpanded={handleToggleExpanded}
      onToggleTools={handleToggleTools}
    />
  )
}
