/**
 * 全局快捷键「开/停录音」的准入判定（纯函数，便于回归）。
 *
 * 背景：AI 阅读组件离开页面只是隐藏不卸载，App 收到全局快捷键后直接 requestToggle，
 * 于是「在书架页/听书模式/窗口隐藏」按一下也会打开麦克风。录音属于隐私动作，
 * 必须在三个条件都满足时才允许开始：AI 阅读模式、窗口可见、窗口前台。
 *
 * 停录永远放行：录音已经开始，任何情况下都要让用户能立刻停掉。
 */

export interface RecordingShortcutState {
  /** 是否正在录音（为 true 时只可能是「停止」） */
  isRecording: boolean
  /** 当前阅读模式（'ai-reading' 才允许开麦） */
  readerMode: string
  /** document.visibilityState === 'visible' */
  visible: boolean
  /** document.hasFocus() */
  focused: boolean
}

export interface RecordingShortcutDecision {
  allow: boolean
  /** 拒绝原因，直接展示给用户（不静默） */
  reason?: string
}

export const RECORDING_DENY_NOT_AI_READING = '录音只能在 AI 阅读页开始，当前页面不支持'
export const RECORDING_DENY_HIDDEN = '窗口已隐藏，未开始录音'
export const RECORDING_DENY_UNFOCUSED = '窗口不在前台，未开始录音'

export function decideRecordingShortcut(state: RecordingShortcutState): RecordingShortcutDecision {
  if (state.isRecording) return { allow: true }
  if (state.readerMode !== 'ai-reading') {
    return { allow: false, reason: RECORDING_DENY_NOT_AI_READING }
  }
  if (!state.visible) return { allow: false, reason: RECORDING_DENY_HIDDEN }
  if (!state.focused) return { allow: false, reason: RECORDING_DENY_UNFOCUSED }
  return { allow: true }
}
