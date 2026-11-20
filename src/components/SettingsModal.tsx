import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { SETTINGS_GROUPS, SETTINGS_NAV, filterSettingsNav, firstMatchingAnchor } from './settings/catalog'
import type { SettingsAnchor, SettingsNavItem } from './settings/catalog'
import type { SettingsPageId, SettingsToast } from './settings/types'
import AppearanceSettingsPage from './settings/AppearanceSettingsPage'
import ModelsSettingsPage from './settings/ModelsSettingsPage'
import ChatSettingsPage from './settings/ChatSettingsPage'
import MemorySettingsPage from './settings/MemorySettingsPage'
import ToolsSettingsPage from './settings/ToolsSettingsPage'
import KbSettingsPage from './settings/KbSettingsPage'
import WikiSettingsPage from './settings/WikiSettingsPage'
import SystemSettingsPage from './settings/SystemSettingsPage'
import CleanRulesSettings from './CleanRulesSettings'
import { clearCleanRulesDraft } from '../cleanDraft'
import { SettingsPageHeader } from './settings/primitives'
import { ConfirmDialog } from './ui/ConfirmDialog'

interface SettingsModalProps {
  onClose: () => void
  showToast: SettingsToast
  /** 深链：打开时直接落到该页（如 AI 未配置引导）；不传则停在上次页 */
  initialPage?: SettingsPageId
}

/** 关掉再开停在上次那一页，只记内存 */
let lastSettingsPage: SettingsPageId = 'appearance'

export default function SettingsModal({ onClose, showToast, initialPage }: SettingsModalProps) {
  const [activePage, setActivePage] = useState<SettingsPageId>(initialPage ?? lastSettingsPage)
  const [query, setQuery] = useState('')
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null)
  const [cleanDirty, setCleanDirty] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)

  const filtered = useMemo(() => filterSettingsNav(query), [query])

  // 搜索命中：query 非空时，列出命中锚点的条目（label · 锚点名），点击 goTo
  const hits = useMemo(() => {
    if (!query.trim()) return []
    const out: Array<{ item: SettingsNavItem; anchor: SettingsAnchor }> = []
    for (const item of filtered) {
      const anchorId = firstMatchingAnchor(item, query)
      if (!anchorId) continue
      const anchor = item.anchors.find((a) => a.id === anchorId)
      if (anchor) out.push({ item, anchor })
    }
    return out
  }, [filtered, query])

  useEffect(() => {
    lastSettingsPage = activePage
  }, [activePage])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmClose) return // 放弃确认框打开时，交给 ConfirmDialog 自己处理 Esc
      if (query) setQuery('')
      else if (activePage === 'clean' && cleanDirty) setConfirmClose(true)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, query, confirmClose, activePage, cleanDirty])

  useEffect(() => {
    if (!pendingAnchor) return
    const root = contentRef.current
    const el = root?.querySelector(`[data-settings-anchor="${pendingAnchor}"]`)
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    setPendingAnchor(null)
  }, [activePage, pendingAnchor])

  /** 关闭前统一拦截：清洗页有未保存修改时先弹确认 */
  const requestClose = () => {
    if (activePage === 'clean' && cleanDirty) setConfirmClose(true)
    else onClose()
  }

  const goTo = (id: SettingsPageId) => {
    const item = SETTINGS_NAV.find((n) => n.id === id)
    const anchor = item ? firstMatchingAnchor(item, query) : null
    setActivePage(id)
    if (anchor) setPendingAnchor(anchor)
    else if (contentRef.current) contentRef.current.scrollTop = 0
  }

  const submitSearch = () => {
    const first = filtered[0]
    if (first) goTo(first.id)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="设置">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={requestClose} />

      <div className="panel-surface panel-dialog relative z-10 flex h-[85vh] w-full max-w-5xl overflow-hidden rounded-xl bg-surface shadow-2xl">
        <nav className="flex w-44 shrink-0 flex-col border-r border-line/80">
          <div className="px-3 pb-1 pt-4 text-sm font-semibold text-fg">设置</div>
          <div className="flex-1 overflow-y-auto px-2 pb-3">
            {SETTINGS_GROUPS.map((group) => {
              const items = filtered.filter((i) => i.group === group.id)
              if (items.length === 0) return null
              return (
                <div key={group.id} className="mt-3">
                  <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-fg-subtle">{group.label}</div>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => goTo(item.id)}
                      className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                        activePage === item.id
                          ? 'bg-primary/10 font-medium text-primary'
                          : 'text-fg-muted hover:bg-surface-muted dark:hover:bg-surface/5'
                      }`}
                    >
                      <item.icon className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.id === 'clean' && cleanDirty && (
                        <span
                          className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                          title="清洗规则有未保存的修改"
                        />
                      )}
                    </button>
                  ))}
                </div>
              )
            })}
            {filtered.length === 0 && (
              <p className="px-2 pt-4 text-[11px] text-fg-subtle">没有匹配「{query}」的设置项</p>
            )}
            {hits.length > 0 && (
              <div className="mt-2 border-t border-line/80 pt-2 ">
                <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-fg-subtle">匹配位置</div>
                {hits.map(({ item, anchor }) => (
                  <button
                    key={`hit-${item.id}-${anchor.id}`}
                    type="button"
                    onClick={() => goTo(item.id)}
                    className="mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg-muted transition-colors hover:bg-surface-muted dark:hover:bg-surface/5"
                  >
                    <item.icon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                    <span className="truncate">
                      {item.label} · {anchor.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-3 border-b border-line/80 px-4 py-2.5 ">
            <label className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitSearch()
                }}
                placeholder="搜索设置…"
                className="w-full rounded-lg border border-line bg-surface/70 py-1.5 pl-8 pr-3 text-sm text-fg outline-none focus:border-primary "
              />
            </label>
            <button
              type="button"
              onClick={requestClose}
              className="rounded p-1.5 text-fg-subtle hover:bg-surface-muted hover:text-fg-muted dark:hover:bg-surface-raised dark:hover:text-fg-subtle"
              aria-label="关闭设置"
              title="关闭设置"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div ref={contentRef} className="flex-1 overflow-y-auto p-5">
            {activePage === 'appearance' && <AppearanceSettingsPage showToast={showToast} />}
            {activePage === 'models' && <ModelsSettingsPage showToast={showToast} />}
            {activePage === 'chat' && <ChatSettingsPage />}
            {activePage === 'memory' && <MemorySettingsPage showToast={showToast} />}
            {activePage === 'tools' && <ToolsSettingsPage />}
            {activePage === 'kb' && <KbSettingsPage showToast={showToast} />}
            {activePage === 'wiki' && <WikiSettingsPage showToast={showToast} />}
            {activePage === 'clean' && (
              <div data-settings-anchor="clean-rules">
                <SettingsPageHeader title="清洗" description="导入文本时按顺序套用这些规则。保存后才会生效。" />
                <CleanRulesSettings showToast={showToast} onDirtyChange={setCleanDirty} />
              </div>
            )}
            {activePage === 'system' && <SystemSettingsPage showToast={showToast} />}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClose}
        title="放弃未保存的规则？"
        description="清洗规则有未保存的修改。切页会保留草稿，只有选择放弃才会丢弃这些修改。"
        confirmLabel="放弃并关闭"
        danger
        onConfirm={() => {
          clearCleanRulesDraft()
          setCleanDirty(false)
          onClose()
        }}
        onCancel={() => setConfirmClose(false)}
      />
    </div>
  )
}
