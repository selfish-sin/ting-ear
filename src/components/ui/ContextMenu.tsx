import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { cn } from '../../utils/cn'

export interface ContextMenuPoint {
  x: number
  y: number
}

interface ContextMenuSize {
  width: number
  height: number
}

interface ViewportSize {
  width: number
  height: number
}

export interface ContextMenuPosition {
  left: number
  top: number
}

export interface ContextMenuItem {
  id: string
  label: string
  icon?: ReactNode
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  /** 子菜单项；有值时该项只负责展开子菜单，不执行 onSelect */
  submenu?: ContextMenuItem[]
  onSelect: () => void | Promise<void>
}

export interface ContextMenuGroup {
  id: string
  items: ContextMenuItem[]
}

interface ContextMenuSurfaceProps {
  ariaLabel: string
  groups: ContextMenuGroup[]
  position: ContextMenuPosition
  menuRef: RefObject<HTMLDivElement>
  onRequestClose: () => void
  /** 子菜单 portal 根注册：外层 dismiss 需要忽略子菜单内部点击/滚动 */
  registerDismissRoot?: (root: HTMLElement | null) => (() => void) | undefined
}

interface ContextMenuProps {
  open: boolean
  point: ContextMenuPoint
  groups: ContextMenuGroup[]
  ariaLabel: string
  onClose: () => void
  triggerElement?: HTMLElement | null
}

const VIEWPORT_MARGIN = 8
const DEFAULT_MENU_WIDTH = 208
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function clampContextMenuPosition(
  point: ContextMenuPoint,
  menu: ContextMenuSize,
  viewport: ViewportSize,
  margin = VIEWPORT_MARGIN
): ContextMenuPosition {
  const maxLeft = Math.max(margin, viewport.width - menu.width - margin)
  const maxTop = Math.max(margin, viewport.height - menu.height - margin)
  return {
    left: Math.round(Math.min(Math.max(margin, point.x), maxLeft)),
    top: Math.round(Math.min(Math.max(margin, point.y), maxTop))
  }
}

function enabledMenuItems(menu: HTMLDivElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
}

function itemClassName(item: ContextMenuItem): string {
  return cn(
    'flex w-full items-center gap-2 px-3 py-2 text-left transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50',
    item.danger
      ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30'
      : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/5',
    item.disabled && 'cursor-not-allowed opacity-40'
  )
}

export function ContextMenuSurface({
  ariaLabel,
  groups,
  position,
  menuRef,
  onRequestClose,
  registerDismissRoot
}: ContextMenuSurfaceProps) {
  const [submenu, setSubmenu] = useState<{ item: ContextMenuItem; rect: DOMRect } | null>(null)

  useEffect(() => {
    setSubmenu(null)
  }, [groups])
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    if (!menu) return
    const items = enabledMenuItems(menu)
    if (items.length === 0) return
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    let targetIndex: number | null = null

    if (event.key === 'ArrowDown') targetIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length
    if (event.key === 'ArrowUp') {
      targetIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length
    }
    if (event.key === 'Home') targetIndex = 0
    if (event.key === 'End') targetIndex = items.length - 1
    if (event.key === 'Escape') {
      event.preventDefault()
      onRequestClose()
      return
    }
    if (targetIndex !== null) {
      event.preventDefault()
      items[targetIndex]?.focus()
    }
  }

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        aria-label={ariaLabel}
        className="fixed z-dropdown min-w-52 overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 text-sm shadow-card dark:border-dark-border dark:bg-dark-raised"
        style={{
        left: `${position.left}px`,
        top: `${position.top}px`,
        maxHeight: `calc(100vh - ${VIEWPORT_MARGIN * 2}px)`
      }}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {groups.map((group, groupIndex) => {
        if (group.items.length === 0) return null
        return (
          <div key={group.id} role="group">
            {groupIndex > 0 && (
              <div role="separator" className="mx-2 my-1 border-t border-gray-100 dark:border-gray-700" />
            )}
            {group.items.map((item) => {
              if (item.submenu && item.submenu.length > 0) {
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={submenu?.item.id === item.id}
                    disabled={item.disabled}
                    onClick={(event) => {
                      if (item.disabled) return
                      const rect = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                      setSubmenu((prev) => (prev?.item.id === item.id ? null : { item, rect }))
                    }}
                    onMouseEnter={(event) => {
                      if (item.disabled) return
                      setSubmenu({
                        item,
                        rect: (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                      })
                    }}
                    className={itemClassName(item)}
                  >
                    {item.icon && <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center">{item.icon}</span>}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.shortcut && <span className="text-[11px] text-gray-400">{item.shortcut}</span>}
                    <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 opacity-50" />
                  </button>
                )
              }
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return
                    onRequestClose()
                    void item.onSelect()
                  }}
                  className={itemClassName(item)}
                >
                  {item.icon && <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center">{item.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.shortcut && <span className="text-[11px] text-gray-400">{item.shortcut}</span>}
                </button>
              )
            })}
          </div>
        )
      })}
      </div>
      {submenu && typeof document !== 'undefined' && (
        <SubmenuPortal
          item={submenu.item}
          anchorRect={submenu.rect}
          onRequestClose={onRequestClose}
          registerDismissRoot={registerDismissRoot}
        />
      )}
    </>
  )
}

function SubmenuPortal({
  item,
  anchorRect,
  onRequestClose,
  registerDismissRoot
}: {
  item: ContextMenuItem
  anchorRect: DOMRect
  onRequestClose: () => void
  registerDismissRoot?: (root: HTMLElement | null) => (() => void) | undefined
}) {
  const submenuRef = useRef<HTMLDivElement>(null)
  const position = useMemo(() => {
    const items = item.submenu ?? []
    const estimatedHeight = items.length * 36 + 17
    const viewport = {
      width: typeof window === 'undefined' ? DEFAULT_MENU_WIDTH : window.innerWidth,
      height: typeof window === 'undefined' ? estimatedHeight : window.innerHeight
    }
    // 父项右侧展开；放不下则换左侧，最后再钳制进视口
    const fitsRight = anchorRect.right + 4 + DEFAULT_MENU_WIDTH <= viewport.width - VIEWPORT_MARGIN
    const x = fitsRight ? anchorRect.right + 4 : anchorRect.left - 4 - DEFAULT_MENU_WIDTH
    return clampContextMenuPosition(
      { x, y: anchorRect.top },
      { width: DEFAULT_MENU_WIDTH, height: estimatedHeight },
      viewport
    )
  }, [anchorRect, item])

  useIsomorphicLayoutEffect(() => {
    return registerDismissRoot?.(submenuRef.current)
  }, [registerDismissRoot])

  return createPortal(
    <ContextMenuSurface
      ariaLabel={item.label}
      groups={[{ id: item.id, items: item.submenu ?? [] }]}
      position={position}
      menuRef={submenuRef}
      onRequestClose={onRequestClose}
      registerDismissRoot={registerDismissRoot}
    />,
    document.body
  )
}

export default function ContextMenu({
  open,
  point,
  groups,
  ariaLabel,
  onClose,
  triggerElement
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const dismissRootsRef = useRef<Set<HTMLElement>>(new Set())
  const registerDismissRoot = useCallback((root: HTMLElement | null) => {
    if (!root) return
    dismissRootsRef.current.add(root)
    return () => {
      dismissRootsRef.current.delete(root)
    }
  }, [])
  const estimatedHeight = useMemo(
    () => groups.reduce((total, group) => total + group.items.length * 36 + 9, 0) + 8,
    [groups]
  )
  const viewport = () => ({
    width: typeof window === 'undefined' ? DEFAULT_MENU_WIDTH : window.innerWidth,
    height: typeof window === 'undefined' ? estimatedHeight : window.innerHeight
  })
  const [position, setPosition] = useState(() =>
    clampContextMenuPosition(
      point,
      { width: DEFAULT_MENU_WIDTH, height: estimatedHeight },
      viewport()
    )
  )

  useIsomorphicLayoutEffect(() => {
    if (!open) return
    const rect = menuRef.current?.getBoundingClientRect()
    setPosition(
      clampContextMenuPosition(
        point,
        {
          width: rect?.width || DEFAULT_MENU_WIDTH,
          height: rect?.height || estimatedHeight
        },
        viewport()
      )
    )
  }, [estimatedHeight, open, point.x, point.y])

  useEffect(() => {
    if (!open) return
    previousFocusRef.current = triggerElement || (document.activeElement as HTMLElement | null)
    const frame = window.requestAnimationFrame(() => {
      const menu = menuRef.current
      if (menu) enabledMenuItems(menu)[0]?.focus()
    })
    return () => {
      window.cancelAnimationFrame(frame)
      previousFocusRef.current?.focus()
    }
  }, [open, triggerElement])

  useEffect(() => {
    if (!open) return
    const targetInMenu = (target: Node): boolean => {
      if (menuRef.current?.contains(target)) return true
      return Array.from(dismissRootsRef.current).some((root) => root.contains(target))
    }
    const dismissFromPointer = (event: PointerEvent) => {
      if (!targetInMenu(event.target as Node)) onClose()
    }
    const dismissFromScroll = (event: Event) => {
      if (!targetInMenu(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', dismissFromPointer)
    window.addEventListener('scroll', dismissFromScroll, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', dismissFromPointer)
      window.removeEventListener('scroll', dismissFromScroll, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose, open])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <ContextMenuSurface
      ariaLabel={ariaLabel}
      groups={groups}
      position={position}
      menuRef={menuRef}
      onRequestClose={onClose}
      registerDismissRoot={registerDismissRoot}
    />,
    document.body
  )
}
