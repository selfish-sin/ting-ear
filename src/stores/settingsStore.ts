import { create } from 'zustand'
import { DEFAULT_CLEAN_RULES } from '../cleanRules'
import { DEFAULT_SHORTCUTS, normalizeShortcuts } from '../shortcuts'
import type { AppSettings, FloatingBallSettings, ShortcutMap, BackgroundSettings } from '../global'
import { mergeAiSettings } from '../aiSettings'
import { DEFAULT_WIKI_SETTINGS, normalizeWikiSettings } from '../wikiSettings'

/** 设置写盘结果：只有 success=true 才允许界面提示「已保存」。 */
export interface SaveSettingsResult {
  success: boolean
  error?: string
}

const defaultFloatingBall: FloatingBallSettings = {
  enabled: true,
  alwaysOnTop: true,
  opacity: 0.9,
  locked: false,
  autoSnap: true,
  showHoverCard: true,
  hoverDelayMs: 500,
  hideWhenMainWindowOpen: true,
  showWhenMainWindowMinimized: true,
  position: {
    x: null,
    y: null,
    edge: 'right'
  },
  mode: 'ball'
}

const defaultBackground: BackgroundSettings = {
  enabled: false,
  source: 'preset',
  presetId: null,
  customPath: null,
  blur: 0,
  /** 底图压暗 */
  overlayOpacity: 0.55,
  /** 底层纯色：跟日夜 */
  baseColor: 'auto',
  baseColorCached: null,
  /** 组件不透明度 */
  panelOpacity: 0.72,
  /** 阅读正文遮罩（AI+听书共用） */
  contentOpacity: 0.9,
  /** 深色模式正文遮罩（独立于浅色，默认偏透防黑底） */
  darkContentOpacity: 0.65,
  /** 毛玻璃关 */
  glass: false
}

function clamp01(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

/** 合并旧配置：frost → glass；补默认字段 */
function normalizeBackground(raw: BackgroundSettings | undefined): BackgroundSettings {
  const merged = { ...defaultBackground, ...(raw || {}) }
  const glass = merged.glass === true || merged.panelEffect === 'frost'
  return {
    ...merged,
    glass,
    overlayOpacity:
      typeof merged.overlayOpacity === 'number'
        ? clamp01(merged.overlayOpacity, 0, 1)
        : defaultBackground.overlayOpacity,
    panelOpacity:
      typeof merged.panelOpacity === 'number'
        ? clamp01(merged.panelOpacity, 0.15, 1)
        : defaultBackground.panelOpacity,
    contentOpacity:
      typeof merged.contentOpacity === 'number'
        ? clamp01(merged.contentOpacity, 0.5, 1)
        : defaultBackground.contentOpacity,
    darkContentOpacity:
      typeof merged.darkContentOpacity === 'number'
        ? clamp01(merged.darkContentOpacity, 0.4, 1)
        : defaultBackground.darkContentOpacity,
    baseColor: merged.baseColor ?? 'auto'
  }
}

interface SettingsState {
  settings: AppSettings

  // Actions
  /** 乐观更新并立即写盘；返回写盘结果，调用方据此决定是否提示成功 */
  setSettings: (settings: Partial<AppSettings>) => Promise<SaveSettingsResult>
  setTheme: (theme: 'light' | 'dark' | 'system') => void
  setOpacity: (opacity: number) => void
  setAlwaysOnTop: (flag: boolean) => void
  setFontSize: (body: number, title: number) => void
  setFloatingBallEnabled: (enabled: boolean) => void
  setFloatingBallSettings: (partial: Partial<FloatingBallSettings>) => void
  setShortcuts: (shortcuts: ShortcutMap) => void
  setBackground: (partial: Partial<BackgroundSettings>) => void
  loadSettings: () => Promise<void>
  saveSettings: () => Promise<SaveSettingsResult>
}

export const defaultSettings: AppSettings = {
  ttsEngine: 'edge',
  voiceId: 'zh-CN-XiaoxiaoNeural',
  defaultSpeed: 1.0,
  defaultVolume: 0.8,
  windowAlwaysOnTop: false,
  windowOpacity: 0.95,
  floatingBallEnabled: true,
  floatingBall: defaultFloatingBall,
  theme: 'light',
  fontSize: { body: 16, title: 20 },
  cleanRules: DEFAULT_CLEAN_RULES,
  shortcuts: DEFAULT_SHORTCUTS,
  dataDir: '',
  dataDirHistory: [],
  autoResume: false,
  ai: mergeAiSettings(),
  background: defaultBackground,
  wiki: DEFAULT_WIKI_SETTINGS
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: defaultSettings,

  setSettings: (partial) => {
    set((s) => ({ settings: { ...s.settings, ...partial } }))
    // 自动持久化：把结果交回调用方，避免「内存已改就提示已保存」
    return get().saveSettings()
  },

  setTheme: (theme) => {
    set((s) => ({ settings: { ...s.settings, theme } }))
    get().saveSettings()
  },

  setOpacity: (opacity) => {
    window.api?.windowSetOpacity(opacity)
    set((s) => ({ settings: { ...s.settings, windowOpacity: opacity } }))
    get().saveSettings()
  },

  setAlwaysOnTop: (flag) => {
    window.api?.windowSetAlwaysOnTop(flag)
    set((s) => ({ settings: { ...s.settings, windowAlwaysOnTop: flag } }))
    get().saveSettings()
  },

  setFontSize: (body, title) => {
    set((s) => ({
      settings: { ...s.settings, fontSize: { body, title } }
    }))
    get().saveSettings()
  },

  setFloatingBallEnabled: (floatingBallEnabled) => {
    set((s) => ({
      settings: {
        ...s.settings,
        floatingBallEnabled,
        floatingBall: { ...s.settings.floatingBall, enabled: floatingBallEnabled }
      }
    }))
    if (floatingBallEnabled) window.api?.showFloatingBall()
    else window.api?.hideFloatingBall()
    get().saveSettings()
  },

  setFloatingBallSettings: (partial) => {
    set((s) => ({
      settings: {
        ...s.settings,
        floatingBall: { ...s.settings.floatingBall, ...partial }
      }
    }))
    get().saveSettings()
  },

  setShortcuts: (shortcuts) => {
    const normalized = normalizeShortcuts(shortcuts)
    set((s) => ({ settings: { ...s.settings, shortcuts: normalized } }))
    // 立即同步到主进程，使全局快捷键即时生效
    window.api?.applyShortcuts(normalized as Record<string, string>)
    get().saveSettings()
  },

  setBackground: (partial) => {
    set((s) => ({
      settings: {
        ...s.settings,
        background: { ...(s.settings.background ?? defaultBackground), ...partial }
      }
    }))
    get().saveSettings()
  },

  loadSettings: async () => {
    try {
      const loaded = await window.api?.loadSettings()
      if (loaded) {
        // Merge with defaults, including new floatingBall sub-object
        const mergedFloatingBall = {
          ...defaultFloatingBall,
          ...((loaded as AppSettings).floatingBall || {}),
          position: {
            ...defaultFloatingBall.position,
            ...(((loaded as AppSettings).floatingBall as FloatingBallSettings | undefined)?.position || {})
          }
        }
        const loadedSettings = loaded as AppSettings
        // 主题色设置已移除：丢弃旧字段，避免合并后回写 settings.json
        delete (loadedSettings as unknown as Record<string, unknown>).themeColor
        // 内置千问已去内置化：凭据迁移到 engines.json，丢弃旧字段
        delete (loadedSettings as unknown as Record<string, unknown>).qwenApiKey
        delete (loadedSettings as unknown as Record<string, unknown>).qwenEndpoint
        set({
          settings: {
            ...defaultSettings,
            ...loadedSettings,
            floatingBall: mergedFloatingBall,
            shortcuts: normalizeShortcuts(loadedSettings.shortcuts),
            cleanRules:
              loadedSettings.cleanRules && loadedSettings.cleanRules.length > 0
                ? loadedSettings.cleanRules
                : DEFAULT_CLEAN_RULES,
            ai: mergeAiSettings(loadedSettings.ai),
            background: normalizeBackground(loadedSettings.background),
            wiki: normalizeWikiSettings(loadedSettings.wiki)
          }
        })
        // Apply window settings
        const opacity = (loaded as AppSettings).windowOpacity ?? defaultSettings.windowOpacity
        const alwaysOnTop = (loaded as AppSettings).windowAlwaysOnTop ?? defaultSettings.windowAlwaysOnTop
        window.api?.windowSetOpacity(opacity)
        window.api?.windowSetAlwaysOnTop(alwaysOnTop)
      }
    } catch {
      // Use defaults
    }
  },

  saveSettings: async () => {
    try {
      const result = await window.api?.saveSettings(get().settings)
      // handler 用返回值表达失败时不抛异常，必须显式检查
      if (result && typeof result === 'object' && result.success === false) {
        return { success: false, error: result.error || '保存设置失败' }
      }
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  }
}))
