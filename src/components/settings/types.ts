/** 与 App 的 showToast 保持同一签名：第三个参数是停留时长，第四个才是动作按钮 */
export type SettingsToast = (
  type: 'success' | 'error' | 'warning' | 'info',
  message: string,
  duration?: number,
  /** 错误提示可以挂一个动作按钮，如「重试」 */
  action?: { label: string; onClick: () => void }
) => void

export type SettingsPageId =
  | 'appearance'
  | 'models'
  | 'chat'
  | 'memory'
  | 'tools'
  | 'kb'
  | 'wiki'
  | 'clean'
  | 'system'
