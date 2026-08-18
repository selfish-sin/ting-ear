export type SettingsToast = (type: 'success' | 'error' | 'warning' | 'info', message: string) => void

export type SettingsPageId =
  | 'appearance'
  | 'models'
  | 'chat'
  | 'tools'
  | 'kb'
  | 'clean'
  | 'system'
