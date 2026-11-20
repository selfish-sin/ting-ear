import { useState, useEffect } from 'react'
import { Minus, Square, X, Copy, Maximize2, Minimize2, Keyboard } from 'lucide-react'
import { useSettingsStore } from '../stores/settingsStore'
import { useTranscriptStore } from '../stores/transcriptStore'

interface TitleBarProps {
  /** 沉浸阅读时：极简透明，仅保留窗控 */
  immersive?: boolean
  /** 传入时显示沉浸切换按钮（仅播放器视图传） */
  onToggleImmersive?: () => void
  /** 传入时显示快捷键帮助按钮（非沉浸分支窗控区左侧） */
  onShowShortcuts?: () => void
}

/**
 * 顶栏：拖拽 + 窗控。
 * 半透明叠在真背景上；日夜切换请到「设置 → 常规」（不再放标题栏，避免和背景叠层打架）。
 */
export default function TitleBar({ immersive = false, onToggleImmersive, onShowShortcuts }: TitleBarProps) {
  const [isMaximized, setMaximized] = useState(false)
  const settings = useSettingsStore((s) => s.settings)
  /** 麦克风采集状态：常驻在标题栏，面板收起/沉浸阅读时也能看见 */
  const recording = useTranscriptStore((s) => s.recording)

  useEffect(() => {
    window.api?.windowSetAlwaysOnTop(settings.windowAlwaysOnTop)
    window.api?.windowSetOpacity(settings.windowOpacity)
  }, [settings.windowAlwaysOnTop, settings.windowOpacity])

  useEffect(() => {
    const syncState = async () => {
      const maximized = await window.api?.windowIsMaximized()
      if (typeof maximized === 'boolean') setMaximized(maximized)
    }
    void syncState()
    window.addEventListener('resize', syncState)
    return () => window.removeEventListener('resize', syncState)
  }, [])

  const handleMinimize = () => window.api?.windowMinimize()
  const handleMaximize = () => window.api?.windowMaximize()
  const handleClose = () => window.api?.windowClose()

  const btn =
    'w-10 h-full flex items-center justify-center text-fg-muted hover:bg-black/5 dark:hover:bg-surface/10 transition-colors'
  const btnWide =
    'w-11 h-full flex items-center justify-center text-fg-muted hover:bg-black/5 dark:hover:bg-surface/10 transition-colors'

  if (immersive) {
    return (
      <div className="titlebar-drag absolute top-0 left-0 right-0 z-modal flex h-7 select-none items-center bg-transparent">
        {recording && (
          <span
            className="titlebar-no-drag ml-2 flex items-center gap-1 text-[11px] text-red-500"
            title="正在录音（麦克风已开启）"
            role="status"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            录音中
          </span>
        )}
        <div className="titlebar-no-drag ml-auto flex h-full items-stretch opacity-60 transition-opacity hover:opacity-100">
          {onToggleImmersive && (
            <button type="button" onClick={onToggleImmersive} className={btn} title="退出沉浸">
              <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          )}
          <button type="button" onClick={handleMinimize} className={btn} title="最小化">
            <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
          <button type="button" onClick={handleMaximize} className={btn} title={isMaximized ? '还原' : '最大化'}>
            {isMaximized ? (
              <Copy className="h-3 w-3" strokeWidth={1.75} style={{ transform: 'scaleX(-1)' }} />
            ) : (
              <Square className="h-3 w-3" strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="flex h-full w-11 items-center justify-center text-fg-muted transition-colors hover:bg-red-500 hover:text-white "
            title="关闭"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="panel-chrome titlebar-drag flex h-8 select-none items-stretch border-b border-line/5 bg-surface/55">
      <div className="flex min-w-0 flex-1 items-center pl-3">
        {recording && (
          <span
            className="flex items-center gap-1 text-[11px] text-red-500"
            title="正在录音（麦克风已开启）"
            role="status"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            录音中
          </span>
        )}
      </div>
      <div className="titlebar-no-drag flex h-full flex-shrink-0 items-stretch">
        {onShowShortcuts && (
          <button type="button" onClick={onShowShortcuts} className={btn} title="键盘快捷键（?）">
            <Keyboard className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        )}
        {onToggleImmersive && (
          <button type="button" onClick={onToggleImmersive} className={btn} title="沉浸模式">
            <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        )}
        <button type="button" onClick={handleMinimize} className={btnWide} title="最小化">
          <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
        <button type="button" onClick={handleMaximize} className={btnWide} title={isMaximized ? '还原' : '最大化'}>
          {isMaximized ? (
            <Copy className="h-3 w-3" strokeWidth={1.75} style={{ transform: 'scaleX(-1)' }} />
          ) : (
            <Square className="h-3 w-3" strokeWidth={1.75} />
          )}
        </button>
        <button
          type="button"
          onClick={handleClose}
          className="flex h-full w-11 items-center justify-center text-fg-muted transition-colors hover:bg-red-500 hover:text-white "
          title="关闭"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  )
}
