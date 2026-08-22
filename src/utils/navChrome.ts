export const NAV_EXPANDED_KEY = 'ting-ear.nav.expanded'
export const NAV_TOOLS_OPEN_KEY = 'ting-ear.nav.toolsOpen'

export const TOOL_VIEWS = ['quicktext', 'textclean', 'logs'] as const

export function isToolView(view: string): boolean {
  return (TOOL_VIEWS as readonly string[]).includes(view)
}

type Reader = Pick<Storage, 'getItem'>
type Writer = Pick<Storage, 'setItem'>

export function readBoolFlag(
  key: string,
  fallback: boolean,
  storage: Reader | null = typeof localStorage === 'undefined' ? null : localStorage
): boolean {
  if (!storage) return fallback
  try {
    const raw = storage.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
    return fallback
  } catch {
    return fallback
  }
}

export function writeBoolFlag(
  key: string,
  value: boolean,
  storage: Writer | null = typeof localStorage === 'undefined' ? null : localStorage
): void {
  if (!storage) return
  try {
    storage.setItem(key, value ? 'true' : 'false')
  } catch {
    /* ignore quota / private mode */
  }
}
