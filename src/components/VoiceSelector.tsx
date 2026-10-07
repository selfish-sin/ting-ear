import { useEffect, useState, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Volume2, Loader2, Check } from 'lucide-react'
import { usePlayerStore } from '../stores/playerStore'
import { useSettingsStore } from '../stores/settingsStore'
import { createTtsAudioBlob } from '../utils/ttsAudio'
import type { TTSVoice, TTSEngineConfig, ToastItem } from '../global'

interface VoiceSelectorProps {
  /** 紧凑模式：宽度更窄，仅显示音色名 */
  compact?: boolean
  /** 图标模式：只显示喇叭按钮，适合顶栏工具条 */
  iconOnly?: boolean
  showToast: (type: ToastItem['type'], message: string) => void
  /** 下拉开关（用于自动隐藏时钉住底栏） */
  onOpenChange?: (open: boolean) => void
}

/** 性别 → 中文标签 + emoji */
function genderLabel(g?: 'male' | 'female'): { text: string; emoji: string } | null {
  if (g === 'female') return { text: '女声', emoji: '♀' }
  if (g === 'male') return { text: '男声', emoji: '♂' }
  return null
}

/** 语言代码 → 简短标签 */
function languageLabel(lang?: string): string | null {
  if (!lang) return null
  if (lang.startsWith('zh')) return '中文'
  if (lang.startsWith('en')) return '英文'
  return lang
}

export default function VoiceSelector({
  compact = false,
  iconOnly = false,
  showToast,
  onOpenChange
}: VoiceSelectorProps) {
  const voiceId = usePlayerStore((s) => s.voiceId)
  const setVoiceId = usePlayerStore((s) => s.setVoiceId)
  const useSystemTTS = usePlayerStore((s) => s.useSystemTTS)
  const setUseSystemTTS = usePlayerStore((s) => s.setUseSystemTTS)
  const { setSettings, saveSettings } = useSettingsStore()

  const [engines, setEngines] = useState<TTSEngineConfig[]>([])
  const [activeEngine, setActiveEngine] = useState<string>('edge')
  const [open, setOpen] = useState(false)

  const setOpenSafe = useCallback(
    (next: boolean | ((v: boolean) => boolean)) => {
      setOpen((prev) => {
        const value = typeof next === 'function' ? next(prev) : next
        onOpenChange?.(value)
        return value
      })
    },
    [onOpenChange]
  )
  const [loading, setLoading] = useState(true)
  const [previewingId, setPreviewingId] = useState<string | null>(null)
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const releasePreviewAudio = useCallback(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.onended = null
      previewAudioRef.current.onerror = null
      previewAudioRef.current.pause()
      previewAudioRef.current.src = ''
      previewAudioRef.current = null
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
  }, [])
  // 预览代际：快速连点试听时丢弃过期结果，避免新旧试听重叠/状态互串
  const previewTokenRef = useRef(0)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  /** 触发按钮锚点（portal 定位用） */
  const [anchorRect, setAnchorRect] = useState<{ top: number; bottom: number; right: number } | null>(null)

  // 切换下拉：打开前先记录锚点位置
  const toggleOpen = useCallback(() => {
    if (!open && triggerRef.current) {
      const r = triggerRef.current.getBoundingClientRect()
      setAnchorRect({ top: r.top, bottom: r.bottom, right: r.right })
    }
    setOpenSafe((v) => !v)
  }, [open, setOpenSafe])

  // 初次挂载拉取引擎列表 + 当前活动引擎
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [list, active] = await Promise.all([
          window.api?.ttsGetEngines(),
          window.api?.ttsGetActiveEngine()
        ])
        if (cancelled) return
        if (list) setEngines(list.filter((e) => e.enabled && e.voices && e.voices.length > 0))
        if (active) setActiveEngine(active)
      } catch (e) {
        console.error('Failed to load TTS engines:', e)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return () => onOpenChange?.(false)
  }, [onOpenChange])

  useEffect(() => () => {
    previewTokenRef.current++
    releasePreviewAudio()
  }, [releasePreviewAudio])

  // 当前选中的音色对象（用于触发按钮显示）
  const currentVoice: TTSVoice | null = (() => {
    for (const e of engines) {
      const v = e.voices?.find((vv) => vv.id === voiceId)
      if (v) return v
    }
    return null
  })()
  const currentEngine = engines.find((e) => e.id === activeEngine)

  // 选中某个音色：更新 store + 持久化 + 同步后端活动引擎
  const handleSelect = useCallback(
    async (engine: TTSEngineConfig, voice: TTSVoice) => {
      setVoiceId(voice.id)
      // 系统引擎 → 离线模式；在线引擎 → 关闭离线模式
      if (engine.id === 'system') {
        setUseSystemTTS(true)
        setSettings({ voiceId: voice.id, ttsEngine: 'system' })
        void saveSettings()
        setOpenSafe(false)
        return
      }
      // 切换回在线引擎时关闭离线模式
      if (useSystemTTS) {
        setUseSystemTTS(false)
      }
      // 若音色所属引擎与当前活动引擎不同，切换之（后端 + 本地状态）
      if (engine.id !== activeEngine) {
        setActiveEngine(engine.id)
        try {
          await window.api?.ttsSetActiveEngine(engine.id)
        } catch (e) {
          console.error('setActiveEngine failed:', e)
        }
      }
      // 持久化到 settings.json
      setSettings({ voiceId: voice.id, ttsEngine: engine.id })
      void saveSettings()
      setOpenSafe(false)
    },
    [activeEngine, useSystemTTS, setVoiceId, setUseSystemTTS, setSettings, saveSettings, setOpenSafe]
  )

  // 试听：调用 ttsPreviewVoice 合成一句示例，用 <audio> 播放
  const handlePreview = useCallback(
    async (engine: TTSEngineConfig, voice: TTSVoice, e: React.MouseEvent) => {
      e.stopPropagation()
      const token = ++previewTokenRef.current
      releasePreviewAudio()
      setPreviewingId(voice.id)
      try {
        const result = await window.api?.ttsPreviewVoice(engine.id, voice.id)
        // 过期结果（期间又点了别的试听）直接丢弃
        if (token !== previewTokenRef.current) return
        if (result?.success && (result.audioBytes || result.audio)) {
          const url = URL.createObjectURL(createTtsAudioBlob(result))
          previewUrlRef.current = url
          const audio = new Audio(url)
          previewAudioRef.current = audio
          audio.onended = () => {
            if (token === previewTokenRef.current) {
              releasePreviewAudio()
              setPreviewingId(null)
            }
          }
          audio.onerror = () => {
            if (token !== previewTokenRef.current) return
            releasePreviewAudio()
            setPreviewingId(null)
            showToast('error', '试听失败')
          }
          await audio.play().catch(() => {
            if (token !== previewTokenRef.current) return
            releasePreviewAudio()
            setPreviewingId(null)
            showToast('warning', '试听播放失败')
          })
        } else {
          setPreviewingId(null)
          showToast('warning', result?.error || '试听失败，可能需要配置 API Key')
        }
      } catch (err) {
        if (token !== previewTokenRef.current) return
        setPreviewingId(null)
        showToast('error', `试听失败: ${String(err)}`)
      }
    },
    [showToast, releasePreviewAudio]
  )

  if (loading) {
    return (
      <div
        className={
          iconOnly
            ? 'icon-btn opacity-50'
            : 'flex items-center gap-1 text-xs text-gray-400'
        }
        title="加载音色…"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        {!iconOnly && <span>加载音色…</span>}
      </div>
    )
  }

  if (engines.length === 0) {
    return (
      <div className="text-xs text-gray-400" title="未配置可用 TTS 引擎">
        {iconOnly ? '—' : '无可用音色'}
      </div>
    )
  }

  const triggerTitle = currentVoice
    ? `${currentVoice.name}${currentEngine ? ' · ' + currentEngine.name.split('（')[0] : ''}`
    : '选择音色'

  return (
    <div className="relative">
      {/* 触发按钮 */}
      {iconOnly ? (
        <button
          ref={triggerRef}
          onClick={toggleOpen}
          className={`icon-btn ${open ? 'text-primary bg-primary/10' : ''}`}
          title={triggerTitle}
        >
          <Volume2 className="w-4 h-4" />
        </button>
      ) : (
        <button
          ref={triggerRef}
          onClick={toggleOpen}
          className={`flex items-center gap-1.5 text-xs bg-white/70 dark:bg-white/[0.08] border border-gray-200/70 dark:border-white/10 rounded-lg px-2 py-1 text-gray-600 dark:text-gray-300 hover:border-primary/50 transition-colors ${
            compact ? 'max-w-[130px]' : 'max-w-[220px]'
          }`}
          title={triggerTitle}
        >
          <span className="truncate flex-1 text-left">
            {currentVoice ? currentVoice.name : '选择音色'}
          </span>
          {!compact && currentEngine && (
            <span className="flex-shrink-0 text-[10px] text-primary/70 bg-primary/10 px-1 rounded">
              {currentEngine.name.split('（')[0]}
            </span>
          )}
          <ChevronDown
            className={`w-3 h-3 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      {/* 下拉面板：portal 到 body，逃出播放条 overflow-hidden；毛玻璃半透 */}
      {open &&
        anchorRect &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[339]" onClick={() => setOpenSafe(false)} />
            <div
              className="fixed z-[340] w-80 max-h-80 overflow-y-auto rounded-xl border border-gray-200/70 bg-white/75 py-1 shadow-card backdrop-blur-xl dark:border-white/10 dark:bg-dark-surface/60"
              style={
                iconOnly
                  ? { top: anchorRect.bottom + 6, left: Math.max(8, anchorRect.right - 320) }
                  : {
                      top: anchorRect.top - 8,
                      left: Math.max(8, anchorRect.right - 320),
                      transform: 'translateY(-100%)'
                    }
              }
            >
          {engines.map((engine, ei) => (
            <div key={engine.id}>
              {/* 引擎名头部 */}
              {ei > 0 && <div className="h-px bg-gray-100 dark:bg-white/10 my-1.5 mx-3" />}
              <div className="px-3 py-1.5 text-[11px] font-semibold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-white/[0.06] mx-1 rounded">
                {engine.name.split('（')[0]}
              </div>
              {/* 音色列表 */}
              {engine.voices?.map((voice) => {
                const g = genderLabel(voice.gender)
                const lang = languageLabel(voice.language)
                const isSelected = voice.id === voiceId
                const isPreviewing = previewingId === voice.id
                return (
                  <div
                    key={voice.id}
                    onClick={() => handleSelect(engine, voice)}
                    className={`flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-primary/10'
                        : 'hover:bg-gray-50 dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {/* 选中标记 */}
                    <div className="w-4 flex-shrink-0">
                      {isSelected && <Check className="w-3.5 h-3.5 text-primary" />}
                    </div>
                    {/* 音色名 + 徽章 */}
                    <span className={`text-xs truncate flex-1 ${isSelected ? 'text-primary font-medium' : 'text-gray-700 dark:text-gray-200'}`}>
                      {voice.name}
                    </span>
                    {g && (
                      <span className="text-[10px] px-1 rounded bg-gray-100 dark:bg-white/10 text-gray-500 dark:text-gray-400 flex-shrink-0">
                        {g.text}
                      </span>
                    )}
                    {lang && (
                      <span className="text-[10px] px-1 rounded bg-gray-100 dark:bg-white/10 text-gray-500 dark:text-gray-400 flex-shrink-0">
                        {lang}
                      </span>
                    )}
                    {/* 试听按钮 */}
                    <button
                      onClick={(e) => handlePreview(engine, voice, e)}
                      className="flex-shrink-0 w-6 h-6 rounded flex items-center justify-center text-gray-300 dark:text-gray-600 hover:text-primary hover:bg-primary/10 transition-colors"
                      title="试听"
                      disabled={isPreviewing}
                    >
                      {isPreviewing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
            </div>
          </>,
          document.body
        )}
    </div>
  )
}
