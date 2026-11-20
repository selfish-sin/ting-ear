import type { LucideIcon } from 'lucide-react'
import {
  Home,
  BookOpen,
  Bookmark as BookmarkIcon,
  History as HistoryIcon,
  ScrollText,
  Settings,
  FileText,
  MessageSquare,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react'

/**
 * 侧边栏纯展示组件：不读 store / localStorage / window，可 SSR。
 * 数据与持久化由 SideNav 包装层负责，这里只负责渲染。
 */
export interface SideNavViewProps {
  expanded: boolean
  toolsOpen: boolean
  currentView: string
  currentBookTitle: string | null
  settingsActive: boolean
  logoUrl?: string
  onViewChange: (v: string) => void
  onOpenSettings: () => void
  onToggleExpanded: () => void
  onToggleTools: () => void
}

interface NavItemProps {
  id: string
  label: string
  icon: LucideIcon
  currentView: string
  expanded: boolean
  onViewChange: (v: string) => void
  title?: string
}

function NavItem({ id, label, icon: Icon, currentView, expanded, onViewChange, title }: NavItemProps): JSX.Element {
  const isActive = currentView === id
  return (
    <button
      type="button"
      onClick={() => onViewChange(id)}
      title={title ?? label}
      className={`nav-item ${expanded ? 'justify-start' : 'justify-center'} ${
        isActive ? 'nav-item-active' : 'nav-item-idle'
      }`}
    >
      <Icon
        className="w-[18px] h-[18px] shrink-0"
        strokeWidth={isActive ? 2.35 : 1.9}
        absoluteStrokeWidth={false}
      />
      {expanded && <span className="truncate">{label}</span>}
    </button>
  )
}

/** 分组小标题：仅展开时显示 */
function GroupTitle({ text }: { text: string }): JSX.Element {
  return <div className="text-[11px] text-fg-subtle px-3 pt-3 pb-1">{text}</div>
}

export function SideNavView({
  expanded,
  toolsOpen,
  currentView,
  currentBookTitle,
  settingsActive,
  logoUrl,
  onViewChange,
  onOpenSettings,
  onToggleExpanded,
  onToggleTools
}: SideNavViewProps): JSX.Element {
  // 收起时整条图标栏全量展示（保留既有可达性）；展开时工具组按 toolsOpen 折叠
  const showToolItems = expanded ? toolsOpen : true

  return (
    <aside
      className={`panel-nav h-full flex flex-col bg-surface/80 border-r border-line shrink-0 transition-[width] duration-200 ease-in-out ${
        expanded ? 'w-52' : 'w-14'
      }`}
    >
      {/* Logo 行：收起居中，展开左对齐 + 「听伴」文字 */}
      <div className={`px-2 pt-3 pb-2 flex items-center gap-2 ${expanded ? 'justify-start' : 'justify-center'}`}>
        {logoUrl && <img src={logoUrl} alt="听伴" className="w-8 h-8 rounded-xl shrink-0" />}
        {expanded && (
          <span className="font-semibold text-sm text-fg leading-tight truncate">
            听伴
          </span>
        )}
      </div>

      {/* Nav */}
      <nav className="flex-1 px-1.5 pt-1 pb-2 flex flex-col gap-0.5 overflow-y-auto">
        <NavItem id="shelf" label="书架" icon={Home} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />
        <NavItem id="chat" label="对话" icon={MessageSquare} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />

        {/* 正在读：没书不渲染（不 disabled） */}
        {currentBookTitle !== null && (
          <NavItem
            id="player"
            label={currentBookTitle || '正在读'}
            title="正在读"
            icon={BookOpen}
            currentView={currentView}
            expanded={expanded}
            onViewChange={onViewChange}
          />
        )}

        {/* 我的：笔记与书签、历史 */}
        {expanded && <GroupTitle text="我的" />}
        <NavItem id="bookmarks" label="笔记与书签" icon={BookmarkIcon} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />
        <NavItem id="history" label="历史" icon={HistoryIcon} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />

        {/* 工具：折叠组——展开态点分组头切换开合；收起态全量平铺保可达性 */}
        {expanded && (
          <button
            type="button"
            onClick={onToggleTools}
            title={toolsOpen ? '折叠工具组' : '展开工具组'}
            aria-expanded={toolsOpen}
            className="flex w-full items-center gap-1 px-3 pt-3 pb-1 text-[11px] text-fg-subtle transition-colors hover:text-fg-muted"
          >
            <span>工具</span>
            {toolsOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0" strokeWidth={2.2} />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" strokeWidth={2.2} />
            )}
          </button>
        )}
        {showToolItems && (
          <>
            <NavItem id="quicktext" label="快速文本" icon={FileText} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />
            <NavItem id="logs" label="日志" icon={ScrollText} currentView={currentView} expanded={expanded} onViewChange={onViewChange} />
          </>
        )}
      </nav>

      {/* 设置 + 展开/收起 */}
      <div className="p-1.5 border-t border-primary/10 dark:border-primary/15 flex flex-col gap-0.5">
        <button
          type="button"
          onClick={onOpenSettings}
          title="设置"
          className={`nav-item w-full ${expanded ? 'justify-start' : 'justify-center'} ${
            settingsActive ? 'nav-item-active' : 'nav-item-idle'
          }`}
        >
          <Settings
            className="w-[18px] h-[18px] shrink-0"
            strokeWidth={settingsActive ? 2.35 : 1.9}
            absoluteStrokeWidth={false}
          />
          {expanded && <span>设置</span>}
        </button>
        <button
          type="button"
          onClick={onToggleExpanded}
          title={expanded ? '收起' : '展开'}
          className={`nav-item w-full ${expanded ? 'justify-start' : 'justify-center'} nav-item-idle`}
        >
          {expanded ? (
            <ChevronsLeft className="w-[18px] h-[18px] shrink-0" strokeWidth={1.9} />
          ) : (
            <ChevronsRight className="w-[18px] h-[18px] shrink-0" strokeWidth={1.9} />
          )}
          {expanded && <span>收起</span>}
        </button>
      </div>
    </aside>
  )
}
