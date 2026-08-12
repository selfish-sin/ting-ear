import { useEffect } from 'react'
import { usePlayerStore } from '../stores/playerStore'
import { useBookStore } from '../stores/bookStore'

interface UseKeyboardOptions {
  onPlay: () => void
  onPause: () => void
}

/**
 * App-level keyboard shortcuts (仅窗口内、且焦点不在输入框时生效)。
 * 注意：方向键的「上一句/下一句」导航**不再**由本钩子处理 —— 已由全局快捷键
 * （默认 Ctrl+Alt+方向键，可在设置中改）统一接管，避免两者叠加导致一次按键跳两句。
 * 若在此处保留无修饰键的方向键绑定，按 Ctrl+方向键时会同时触发内部与全局两份逻辑。
 * Escape 只暂停（不 stop）：关闭弹层/右键菜单的 Escape 会冒泡到这里，
 * stop 会把索引重置到章节开头，用户只是关菜单不应丢位置。
 */
export function useKeyboard({
  onPlay,
  onPause
}: UseKeyboardOptions) {
  const playState = usePlayerStore((s) => s.playState)

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }

      switch (e.code) {
        case 'Space': {
          e.preventDefault()
          const mode = useBookStore.getState().readerMode
          if (playState === 'playing') {
            onPause()
          } else if (mode !== 'ai-reading') {
            // AI 阅读模式下 Space 不主动启动 TTS
            onPlay()
          }
          break
        }
        case 'Escape':
          // 逃生键只暂停、不重置进度：stop 会把索引重置到范围起点，
          // 关闭右键菜单/弹层（ContextMenu 等）时 Escape 事件仍会冒泡到这里，
          // 若触发 stop 会直接把阅读位置丢回章节开头
          e.preventDefault()
          if (playState === 'playing') onPause()
          break
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [playState, onPlay, onPause])
}

/**
 * Clipboard hook.
 * - Listens for Ctrl+V to paste text and start reading
 */
interface UseClipboardOptions {
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
  onStartReadingText: (text: string) => void
}

export function useClipboardHotkey({ showToast, onStartReadingText }: UseClipboardOptions) {
  useEffect(() => {
    // Paste handler
    const handlePaste = (e: ClipboardEvent) => {
      // Only auto-detect when main window is focused (per PRD: "if 听伴窗口在前台")
      if (!document.hasFocus()) return

      const text = e.clipboardData?.getData('text') || ''
      if (!text || text.trim().length === 0) return
      if (text.length > 50000) return

      // Show a toast offering to read the text
      showToast('info', `检测到文本（${text.length}字），可点击朗读`)
    }

    document.addEventListener('paste', handlePaste)

    return () => {
      document.removeEventListener('paste', handlePaste)
    }
  }, [showToast, onStartReadingText])
}
