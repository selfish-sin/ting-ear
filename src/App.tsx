import { lazy, startTransition, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import TitleBar from './components/TitleBar'
import SideNav from './components/SideNav'
import BookShelf from './components/BookShelf'
import PlayerView from './components/PlayerView'
import AppBackground from './components/AppBackground'
import AiReaderView from './components/reader/AiReaderView'
import AiGlobalChatView from './components/ai/AiGlobalChatView'
import { shouldShowFullPlaybackBar } from './components/reader/AiPlaybackCapsule'
import ControlBar from './components/ControlBar'
import ProgressBar from './components/ProgressBar'
import BookmarksView from './components/BookmarksView'
import HistoryView from './components/HistoryView'
import LogsView from './components/LogsView'
import QuickTextPanel from './components/QuickTextPanel'

// 按需加载的浮层：设置（7 页设置面板整棵子树）与章节预选页平时不打开，
// 懒加载拆出首屏 chunk；本地磁盘加载毫秒级，fallback 空即可
const SettingsModal = lazy(() => import('./components/SettingsModal'))
const RangeSelector = lazy(() => import('./components/RangeSelector'))
import { generateCoverDataUrl } from './utils/coverGenerator'
import {
  buildPseudoChapters,
  clampSentenceIndex,
  findChapterIndex,
  generatePseudoStructure,
  healBookLayoutForReading,
  loadPlayPref,
  normalizeBookData,
  normalizeChapters,
  normalizeSentenceRange,
  normalizeSentences,
  resolveSourceBoundaries,
  validatePlayPref
} from './utils/bookData'
import { hashSentences } from './utils/contentHash'
import { buildTextLayout } from './utils/textLayout'
import ToastContainer from './components/Toast'
import { useTTS } from './hooks/useTTS'
import { useKeyboard, useClipboardHotkey } from './hooks/useKeyboard'
import { useBookStore } from './stores/bookStore'
import {
  usePlayerStore,
  SPEED_STEP,
  VOLUME_STEP,
  DEFAULT_SPEED,
  DEFAULT_VOLUME,
  shouldPublishBookPlaybackState
} from './stores/playerStore'
import PlayerOSD from './components/PlayerOSD'
import { useOsdStore } from './stores/osdStore'
import { useSettingsStore } from './stores/settingsStore'
import { resolveTranscriptChapter } from './utils/transcriptEvidence'
import {
  clampContentOpacity,
  clampDarkContentOpacity,
  clampPanelOpacity,
  resolvePanelBlur,
  resolvePanelEffect,
  resolvePanelRgb
} from './panelSurface'
import { useLogStore } from './stores/logStore'
import { useHistoryStore } from './stores/historyStore'
import { useFloatingBallStore } from './stores/floatingBallStore'
import { useQuickTextStore } from './stores/quickTextStore'
import { useTranscriptStore } from './stores/transcriptStore'
import { v4 as uuidv4 } from 'uuid'
import type { BookData, ToastItem, Chapter, ChapterMode } from './global'
import type { SettingsPageId } from './components/settings/types'
import LoadingOverlay from './components/ui/LoadingOverlay'
import ShortcutHelpDialog from './components/ui/ShortcutHelpDialog'
import { waitForReaderReady, waitUntilUiSettled } from './utils/uiReady'
import { setActiveImportPath, requestImportCancel } from './utils/importCancel'

export default function App() {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** 快捷键帮助面板（TitleBar 键盘按钮或 `?` 键唤起） */
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  /** 深链页：指定页打开设置（如 AI 未配置直达「模型」）；null=停在上次页 */
  const [settingsInitialPage, setSettingsInitialPage] = useState<SettingsPageId | null>(null)
  const openSettings = useCallback((page?: SettingsPageId) => {
    setSettingsInitialPage(page ?? null)
    setSettingsOpen(true)
  }, [])
  /** 启动首屏：settings + 书架加载完成前盖住卡顿 */
  const [appBooting, setAppBooting] = useState(true)
  const [rangeSelectorData, setRangeSelectorData] = useState<{
    book: BookData
    initialPage?: 0 | 1
    initialRecordId?: string | null
  } | null>(null)
  const [subtitleEnabled, setSubtitleEnabled] = useState(false)

  // selector 订阅：避免 timeMap/pageIndex/books 进度写回触发整棵树重渲染
  // books 进度字段会高频更新，App 只订阅长度用于 auto-resume，完整列表用 getState()
  const booksLength = useBookStore((s) => s.books.length)
  const currentBook = useBookStore((s) => s.currentBook)
  const currentView = useBookStore((s) => s.currentView)
  const readerMode = useBookStore((s) => s.readerMode)
  const setCurrentView = useBookStore((s) => s.setCurrentView)
  const setLoading = useBookStore((s) => s.setLoading)
  const isLoading = useBookStore((s) => s.isLoading)
  const loadingMessage = useBookStore((s) => s.loadingMessage)
  const loadBooks = useBookStore((s) => s.loadBooks)
  const updateBookAndPersist = useBookStore((s) => s.updateBookAndPersist)
  const enterPlayerSession = useBookStore((s) => s.enterPlayerSession)

  // playState 仅用于历史会话 effect；句索引不订阅到 App，避免每句整树重渲染
  const playState = usePlayerStore((s) => s.playState)
  const rawSpeechActive = usePlayerStore((s) => s.rawSpeechActive)
  const setSpeed = usePlayerStore((s) => s.setSpeed)
  const setVolume = usePlayerStore((s) => s.setVolume)
  const setVoiceId = usePlayerStore((s) => s.setVoiceId)

  const settings = useSettingsStore((s) => s.settings)
  const loadSettings = useSettingsStore((s) => s.loadSettings)
  const loadHistory = useHistoryStore((s) => s.loadHistory)

  // === 播放器沉浸模式（正文区右上 fixed 悬浮开关；开启后隐藏顶/底栏） ===
  const [playerImmersive, setPlayerImmersive] = useState(false)
  /** 听书页首次切入才挂载，避免进 AI 阅读时同时提交 500 行句子把主线程卡成「未响应」 */
  const [listeningViewMounted, setListeningViewMounted] = useState(false)

  useEffect(() => {
    // 离开播放器时退出沉浸，避免下次进来状态错乱
    if (currentView !== 'player') {
      setPlayerImmersive(false)
      setListeningViewMounted(false)
    }
  }, [currentView])

  useEffect(() => {
    if (currentView === 'player' && readerMode === 'listening') {
      setListeningViewMounted(true)
    }
  }, [currentView, readerMode])

  // === Toast helpers ===
  const showToast = useCallback(
    (type: ToastItem['type'], message: string, duration?: number, action?: ToastItem['action']) => {
      const id = uuidv4()
      setToasts((prev) => [...prev, { id, type, message, duration, action }])
    },
    []
  )

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  // === Initialize：数据加载完后仍保持启动遮罩，直到首屏真正画完 ===
  useEffect(() => {
    let cancelled = false
    const startedAt = performance.now()
    ;(async () => {
      try {
        await Promise.all([loadSettings(), loadBooks()])
        if (cancelled) return
        const s = useSettingsStore.getState().settings
        setSpeed(s.defaultSpeed)
        setVolume(s.defaultVolume)
        setVoiceId(s.voiceId)
        // 书架 React 渲染/虚拟列表布局可能仍卡主线程 —— 遮罩盖到绘制完成
        await waitUntilUiSettled({ minMs: 0, frames: 2, startedAt })
      } finally {
        if (!cancelled) setAppBooting(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loadSettings, loadBooks, setSpeed, setVolume, setVoiceId])

  // 进入历史页再加载（避免启动读 history.json）
  useEffect(() => {
    if (currentView === 'history') {
      void loadHistory()
    }
  }, [currentView, loadHistory])

  // === Theme handling（浅/深色；主题色固定太古蓝，纯 CSS 变量） ===
  useEffect(() => {
    const applyTheme = (theme: 'light' | 'dark') => {
      if (theme === 'dark') document.documentElement.classList.add('dark')
      else document.documentElement.classList.remove('dark')
    }
    if (settings.theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      applyTheme(mq.matches ? 'dark' : 'light')
      // 订阅运行时 OS 主题切换，与 useIsDark 行为一致
      const update = () => applyTheme(mq.matches ? 'dark' : 'light')
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    } else {
      applyTheme(settings.theme)
    }
  }, [settings.theme])

  // === 统一遮罩变量：组件 + 阅读正文（AI/听书共用 --reader-a）===
  useEffect(() => {
    const root = document.documentElement
    const bg = settings.background
    const clear = () => {
      root.removeAttribute('data-panel-on')
      root.removeAttribute('data-panel-fx')
      root.style.removeProperty('--panel-rgb')
      root.style.removeProperty('--panel-a')
      root.style.removeProperty('--panel-blur')
      root.style.removeProperty('--reader-a')
      root.style.removeProperty('--reader-a-dark')
    }
    const base = bg?.baseColor ?? 'auto'
    // 有底图/自定义底层色时开组件半透明；阅读遮罩浓度始终写入
    const panelOn = Boolean(bg?.enabled) || (base !== 'auto')
    const isDarkNow = document.documentElement.classList.contains('dark')
    const readerA = clampContentOpacity(bg?.contentOpacity, isDarkNow)
    const darkReaderA = clampDarkContentOpacity(bg?.darkContentOpacity)
    root.style.setProperty('--reader-a', String(readerA))
    root.style.setProperty('--reader-a-dark', String(darkReaderA))

    if (!panelOn) {
      root.removeAttribute('data-panel-on')
      root.removeAttribute('data-panel-fx')
      root.style.removeProperty('--panel-rgb')
      root.style.removeProperty('--panel-a')
      root.style.removeProperty('--panel-blur')
      return () => {
        root.style.removeProperty('--reader-a')
        root.style.removeProperty('--reader-a-dark')
      }
    }

    const apply = (isDark: boolean) => {
      const rgb = resolvePanelRgb(isDark)
      const a = clampPanelOpacity(bg?.panelOpacity, isDark)
      const fx = resolvePanelEffect(bg)
      root.setAttribute('data-panel-on', '1')
      root.setAttribute('data-panel-fx', fx)
      root.style.setProperty('--panel-rgb', rgb)
      root.style.setProperty('--panel-a', String(a))
      root.style.setProperty('--panel-blur', resolvePanelBlur(a, fx))
      root.style.setProperty('--reader-a', String(clampContentOpacity(bg?.contentOpacity, isDark)))
      root.style.setProperty('--reader-a-dark', String(darkReaderA))
    }

    if (settings.theme === 'dark') {
      apply(true)
      return clear
    }
    if (settings.theme === 'light') {
      apply(false)
      return clear
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    apply(mq.matches)
    const onChange = () => apply(mq.matches)
    mq.addEventListener('change', onChange)
    return () => {
      mq.removeEventListener('change', onChange)
      clear()
    }
  }, [settings.background, settings.theme])

  useEffect(() => useBookStore.subscribe((state, previous) => {
    if (state.persistenceError && state.persistenceError !== previous.persistenceError) {
      showToast('error', state.persistenceError)
    }
  }), [showToast])

  // === TTS hook ===
  const tts = useTTS({ showToast })

  const activateReadingBook = useCallback(
    (
      candidate: BookData,
      range: { start: number; end: number } | null = null,
      requestedIndex?: number,
      versionId: string | null = null
    ) => {
      const cached = useBookStore.getState().books.some(book => book === candidate)
      const normalized = cached ? candidate : normalizeBookData(candidate, {
        trusted: true, contentHash: candidate.structureMeta?.contentHash
      })
      if (!normalized) {
        showToast('error', '该文章没有可朗读的有效内容')
        return false
      }
      const { book, changed } = cached ? { book: normalized, changed: false } : healBookLayoutForReading(normalized)

      tts.stop()
      const normalizedRange = normalizeSentenceRange(range, book.sentences.length)
      const sentenceIndex = clampSentenceIndex(
        requestedIndex ?? book.currentSentenceIndex,
        book.sentences.length,
        normalizedRange
      )
      const chapterIndex = findChapterIndex(book.chapters, sentenceIndex)

      // 一次写入 + startTransition：让遮罩先画完，再提交重阅读树，避免进书未响应
      startTransition(() => {
        enterPlayerSession(book, normalizedRange, versionId)
        usePlayerStore.getState().prepareForBook({
          totalSentences: book.sentences.length,
          sentenceIndex,
          chapterIndex,
          timeMap: book.timeMap || []
        })
      })

      // 主文本布局被治愈：后台写回瘦身后的 chapters/structure（不阻塞遮罩）。
      // 编辑记录版本 (versionId=uuid) 绝不落盘，避免把临时句子写进书库。
      if (changed && versionId === null) {
        void updateBookAndPersist({
          ...book,
          currentSentenceIndex: sentenceIndex,
          currentChapterIndex: chapterIndex
        })
      }

      return true
    },
    [enterPlayerSession, showToast, tts, updateBookAndPersist]
  )

  // === Keyboard shortcuts ===
  // 方向键的「上一句/下一句」已由全局快捷键（设置里可改）接管，此处不再绑定，
  // 否则按 Ctrl+方向键会同时触发内部与全局两份逻辑。
  useKeyboard({
    onPlay: tts.play,
    onPause: tts.pause
  })

  // === `?` 唤起/收起快捷键帮助（焦点不在输入框、且无设置/选章弹层时；守卫抄 useKeyboard）===
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== '?') return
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
      if (settingsOpen || rangeSelectorData) return
      e.preventDefault()
      setShortcutHelpOpen((v) => !v)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [settingsOpen, rangeSelectorData])

  // === Start reading arbitrary text (from clipboard/hotkey) ===
  const startReadingText = useCallback(
    (text: string) => {
      // Create a temporary "book" from the text
      const trimmed = text.trim()
      if (!trimmed) return

      // 按标题/段落/原始换行建块，不再把整段文本拍平成「每 5 句一段」
      const layout = buildTextLayout(trimmed)
      const sentences = layout.sentences
      if (sentences.length === 0) return

      const tempBook: BookData = {
        id: uuidv4(),
        title: '剪贴板文本',
        author: '临时朗读',
        filePath: '',
        format: 'txt',
        // 纯内存临时书：不进书架/不落盘/不进知识库；大纲等需要正文的 IPC 走 ephemeralText 随包通道
        ephemeral: true,
        sentences,
        chapters:
          layout.chapters.length > 0
            ? layout.chapters
            : [{ title: '临时文本', startIndex: 0, sentenceCount: sentences.length }],
        ...(layout.structure.length > 0
          ? {
              structure: layout.structure,
              structureMeta: {
                schemaVersion: 1 as const,
                contentHash: hashSentences(sentences),
                sourceFormat: 'clipboard'
              }
            }
          : {}),
        currentChapterIndex: 0,
        currentSentenceIndex: 0,
        progressPercent: 0,
        isCompleted: false,
        addedAt: new Date().toISOString(),
        lastReadAt: new Date().toISOString()
      }

      if (activateReadingBook(tempBook, null, 0)) {
        showToast('success', `开始朗读 ${sentences.length} 句文本`)
      }
    },
    [activateReadingBook, showToast]
  )

  // === Clipboard + global hotkey ===
  useClipboardHotkey({ showToast, onStartReadingText: startReadingText })

  // === Tray events ===
  useEffect(() => {
    const cleanups: Array<() => void> = []
    cleanups.push(
      window.api?.onTrayTogglePlay(() => {
        if (usePlayerStore.getState().playState === 'playing') tts.pause()
        else tts.play()
      }) ?? (() => {})
    )
    cleanups.push(window.api?.onTrayPrevSentence(() => tts.prevSentence()) ?? (() => {}))
    cleanups.push(window.api?.onTrayNextSentence(() => tts.nextSentence()) ?? (() => {}))
    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [tts])

  // === Playback keep-awake：播放状态同步到主进程（只在 playState 真正变化时发） ===
  useEffect(() => {
    let lastActive: boolean | null = null
    const sync = (state: ReturnType<typeof usePlayerStore.getState>) => {
      const active = state.playState === 'playing'
      if (active === lastActive) return
      lastActive = active
      window.api?.setPlaybackActive?.(active)
    }
    sync(usePlayerStore.getState())
    const unsubscribe = usePlayerStore.subscribe(sync)
    return () => {
      unsubscribe()
      window.api?.setPlaybackActive?.(false)
    }
  }, [])

  // === Floating ball events ===
  useEffect(() => {
    const cleanups: Array<() => void> = []

    cleanups.push(window.api?.onFloatingBallPlay(() => tts.play()) ?? (() => {}))
    cleanups.push(window.api?.onFloatingBallPause(() => tts.pause()) ?? (() => {}))
    cleanups.push(window.api?.onFloatingBallPrev(() => tts.prevSentence()) ?? (() => {}))
    cleanups.push(window.api?.onFloatingBallNext(() => tts.nextSentence()) ?? (() => {}))
    cleanups.push(
      window.api?.onFloatingBallExpand(() => {
        useFloatingBallStore.getState().setVisible(false)
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onFloatingBallRequestOcr(() => {
        void window.api?.startScreenshotOcr()
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onFloatingBallReadClipboard((text: string) => {
        startReadingText(text)
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onOcrResult((text: string) => {
        navigator.clipboard.writeText(text).catch(() => {})
        useQuickTextStore.getState().setText(text)
        setCurrentView('quicktext')
        showToast('success', `已识别 ${text.length} 字，已自动复制`)
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onOcrError((msg: string) => {
        showToast('error', `OCR 失败：${msg}`)
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onFloatingBallPrevChapter(() => {
        const book = useBookStore.getState().currentBook
        if (!book) return
        const player = usePlayerStore.getState()
        const bounds = useBookStore.getState().getRangeBounds()
        const curChapter = book.chapters.find(
          (ch) =>
            player.currentSentenceIndex >= ch.startIndex &&
            player.currentSentenceIndex < ch.startIndex + ch.sentenceCount
        )
        if (!curChapter) {
          tts.seekTo(bounds.start)
          return
        }
        const curIdx = book.chapters.indexOf(curChapter)
        const prevIdx = Math.max(0, curIdx - 1)
        if (prevIdx !== curIdx) {
          const prevCh = book.chapters[prevIdx]
          const target = Math.max(bounds.start, prevCh.startIndex)
          tts.seekTo(target)
        } else {
          tts.seekTo(bounds.start)
        }
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onFloatingBallNextChapter(() => {
        const book = useBookStore.getState().currentBook
        if (!book) return
        const player = usePlayerStore.getState()
        const bounds = useBookStore.getState().getRangeBounds()
        const curChapter = book.chapters.find(
          (ch) =>
            player.currentSentenceIndex >= ch.startIndex &&
            player.currentSentenceIndex < ch.startIndex + ch.sentenceCount
        )
        if (!curChapter) {
          tts.seekTo(bounds.end - 1)
          return
        }
        const curIdx = book.chapters.indexOf(curChapter)
        const nextIdx = Math.min(book.chapters.length - 1, curIdx + 1)
        if (nextIdx !== curIdx) {
          const nextCh = book.chapters[nextIdx]
          const target = Math.min(bounds.end - 1, nextCh.startIndex)
          tts.seekTo(target)
        } else {
          tts.seekTo(bounds.end - 1)
        }
      }) ?? (() => {})
    )
    cleanups.push(
      window.api?.onFloatingBallSeekTo((index: number) => {
        tts.seekTo(index)
      }) ?? (() => {})
    )

    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [tts, startReadingText, showToast, setCurrentView])

  // === Subtitle window playback control events ===
  useEffect(() => {
    const cleanups: Array<() => void> = []
    cleanups.push(window.api?.onSubtitlePlay(() => tts.play()) ?? (() => {}))
    cleanups.push(window.api?.onSubtitlePause(() => tts.pause()) ?? (() => {}))
    cleanups.push(window.api?.onSubtitlePrev(() => tts.prevSentence()) ?? (() => {}))
    cleanups.push(window.api?.onSubtitleNext(() => tts.nextSentence()) ?? (() => {}))
    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [tts])

  // 模式切换（听书 ↔ AI 阅读）不打断播放：索引与 playState 保留，
  // AI 模式用 AiPlaybackCapsule 继续控播。用户可自行暂停。

  // === 实时日志推送（主进程 → 渲染进程） ===
  useEffect(() => {
    const cleanup = window.api?.onLogEntry((entry) => {
      if (entry?.id) useLogStore.getState().appendLog(entry)
    })
    return () => {
      cleanup?.()
    }
  }, [])

  // === 知识库自动导入失败提示 ===
  useEffect(() => {
    const cleanup = window.api?.onAiIngestError((message) => {
      showToast('info', message)
    })
    return () => {
      cleanup?.()
    }
  }, [showToast])

  // 范围是否激活
  function sentenceRangeActive(
    book: BookData | null,
    bounds: { start: number; end: number }
  ): boolean {
    if (!book) return false
    return bounds.start !== 0 || bounds.end !== book.sentences.length
  }

  // === 悬浮球 / 字幕 / 进度：store.subscribe，不触发 App 重渲染 ===
  const lastIpcRef = useRef(0)
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const publishFloating = () => {
      const book = useBookStore.getState().currentBook
      const player = usePlayerStore.getState()
      const bounds = useBookStore.getState().getRangeBounds()
      const totalSentences = book?.sentences.length || 0
      const cur = player.currentSentenceIndex
      const windowSize = Math.max(1, bounds.end - bounds.start)

      const chapters = book?.chapters || []
      let chapterTitle = ''
      if (chapters.length > 0) {
        const found = chapters.find(
          (ch) => cur >= ch.startIndex && cur < ch.startIndex + ch.sentenceCount
        )
        if (found) chapterTitle = found.title
      }

      const progressPercent = sentenceRangeActive(book, bounds)
        ? ((cur - bounds.start) / windowSize) * 100
        : totalSentences > 0
          ? (cur / totalSentences) * 100
          : 0

      const nearbySentences: Array<{ index: number; text: string; isCurrent: boolean }> = []
      if (book && totalSentences > 0) {
        const windowStart = Math.max(bounds.start, cur - 1)
        const windowEnd = Math.min(bounds.end, cur + 3)
        for (let i = windowStart; i < windowEnd; i++) {
          nearbySentences.push({
            index: i,
            text: book.sentences[i] || '',
            isCurrent: i === cur
          })
        }
      }

      const snapshot = {
        hasContent: !!book && totalSentences > 0,
        isPlaying: player.playState === 'playing',
        isLoading: player.playState === 'playing' && !book?.sentences[cur],
        error: useFloatingBallStore.getState().error,
        bookTitle: book?.title || '',
        chapterTitle,
        currentSentenceText: book?.sentences[cur] || '',
        progressPercent,
        nearbySentences
      }

      useFloatingBallStore.getState().setSnapshot(snapshot)

      const now = Date.now()
      if (now - lastIpcRef.current < 200) return
      lastIpcRef.current = now

      window.api?.updateFloatingBallState(snapshot)

      if (shouldPublishBookPlaybackState(player.rawSpeechActive)) {
        if (book && totalSentences > 0) {
          window.api?.subtitleSendUpdate({
            text: book.sentences[cur] || '',
            bookTitle: book.title,
            chapterTitle,
            isPlaying: player.playState === 'playing',
            hasContent: true,
            progressPercent
          })
        } else {
          window.api?.subtitleSendUpdate({
            text: '',
            isPlaying: false,
            hasContent: false,
            progressPercent: 0
          })
        }
      }
    }

    const scheduleProgressSave = () => {
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current)
      progressTimerRef.current = setTimeout(() => {
        progressTimerRef.current = null
        const book = useBookStore.getState().currentBook
        if (!book) return
        const player = usePlayerStore.getState()
        const bounds = useBookStore.getState().getRangeBounds()
        const windowSize = Math.max(1, bounds.end - bounds.start)
        const rangeActive = bounds.start !== 0 || bounds.end !== book.sentences.length
        const progressPercent = rangeActive
          ? ((player.currentSentenceIndex - bounds.start) / windowSize) * 100
          : book.sentences.length > 0
            ? (player.currentSentenceIndex / book.sentences.length) * 100
            : 0
        useBookStore.getState().updateBookProgress(book.id, {
          currentSentenceIndex: player.currentSentenceIndex,
          currentChapterIndex: player.currentChapterIndex,
          progressPercent,
          lastReadAt: new Date().toISOString()
        })
      }, 1200)
    }

    // 立即同步一次
    publishFloating()

    const unsubPlayer = usePlayerStore.subscribe((state, prev) => {
      if (
        state.currentSentenceIndex === prev.currentSentenceIndex &&
        state.playState === prev.playState &&
        state.rawSpeechActive === prev.rawSpeechActive &&
        state.currentChapterIndex === prev.currentChapterIndex
      ) {
        return
      }
      publishFloating()
      if (state.currentSentenceIndex !== prev.currentSentenceIndex) {
        scheduleProgressSave()
      }
    })
    const unsubBook = useBookStore.subscribe((state, prev) => {
      if (state.currentBook?.id !== prev.currentBook?.id) {
        publishFloating()
      }
    })

    return () => {
      unsubPlayer()
      unsubBook()
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current)
    }
  }, [])

  // 切走页面 / 最小化前立刻落盘，避免防抖窗口内丢进度
  // 注意：flushPersist 内部有 booksHydrated 守卫，未 loadBooks 前不会写盘
  useEffect(() => {
    const flush = () => {
      void useBookStore.getState().flushPersist()
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onVis)
      // 不在 React unmount 时 flush：StrictMode/HMR 会在 books=[] 时卸载，绝不能写盘
    }
  }, [])

  // === History recording (session-based: record when play starts -> stops) ===
  const sessionStartRef = useRef<{
    time: string
    sentenceIndex: number
    chapterIndex: number
  } | null>(null)

  // 落一条收听历史并清空会话起点。切书时 cleanup 顺序问题会先清 ref 丢记录，
  // 因此这里收敛成单一函数：切书前先 flush，再清 ref。
  const flushSessionHistory = useCallback(() => {
    const start = sessionStartRef.current
    if (!start) return
    sessionStartRef.current = null
    const book = useBookStore.getState().currentBook
    const player = usePlayerStore.getState()
    if (!book) return

    // 记录本次会话实际使用的引擎（含千问/自定义）
    const engine = player.useSystemTTS ? 'system' : player.ttsEngine
    const chapter = book.chapters[start.chapterIndex]
    const endPreview = book.sentences[player.currentSentenceIndex]?.slice(0, 100) || ''
    const duration = Math.round((Date.now() - new Date(start.time).getTime()) / 1000)
    if (duration < 5) return
    useHistoryStore.getState().addHistory({
      bookId: book.id,
      bookTitle: book.title,
      chapterIndex: start.chapterIndex,
      chapterTitle: chapter?.title || '',
      startSentenceIndex: start.sentenceIndex,
      endSentenceIndex: player.currentSentenceIndex,
      startTime: start.time,
      endTime: new Date().toISOString(),
      durationSeconds: duration,
      contentPreview: endPreview,
      isCompleted: false,
      engineUsed: engine,
      sentenceRange: useBookStore.getState().sentenceRange
    })
  }, [])

  useEffect(() => {
    if (!shouldPublishBookPlaybackState(rawSpeechActive)) return
    const book = useBookStore.getState().currentBook
    if (!book) {
      sessionStartRef.current = null
      return
    }

    if (playState === 'playing' && !sessionStartRef.current) {
      const player = usePlayerStore.getState()
      sessionStartRef.current = {
        time: new Date().toISOString(),
        sentenceIndex: player.currentSentenceIndex,
        chapterIndex: player.currentChapterIndex
      }
    } else if (
      (playState === 'paused' || playState === 'stopped' || playState === 'idle') &&
      sessionStartRef.current
    ) {
      flushSessionHistory()
    }
  }, [playState, rawSpeechActive, flushSessionHistory])

  // Cleanup session on book change：先完整落一条历史，再清空起点
  useEffect(() => {
    return () => {
      flushSessionHistory()
    }
  }, [currentBook?.id, flushSessionHistory])

  // 并发/批量导入：引用计数，避免「先结束的一本 setLoading(false)」或
  // 迟到的 import-progress 在 finally 之后又 setLoading(true) 导致遮罩卡死
  const importInFlightRef = useRef(0)

  // === 导入进度（主进程推送） ===
  useEffect(() => {
    const cleanup = window.api?.onImportProgress((data) => {
      if (data?.detail && importInFlightRef.current > 0) {
        useBookStore.getState().setLoading(true, data.detail)
      }
    })
    return () => {
      cleanup?.()
    }
  }, [])

  // === Import file handler ===
  // 返回导入成功的书（失败 null），供书架在专辑内导入时自动加入专辑
  // quiet：批量时抑制每本成功 toast，只保留错误
  // holdLoading：批量串行时中间几本不要关掉遮罩，避免闪一下
  const handleImportFile = useCallback(
    async (
      filePath: string,
      options?: { quiet?: boolean; holdLoading?: boolean }
    ): Promise<BookData | null> => {
      importInFlightRef.current += 1
      setActiveImportPath(filePath)
      setLoading(true, '正在解析书籍…')
      try {
        const result = (await window.api?.importFile(filePath)) as {
          success: boolean
          book?: BookData
          error?: string
          cancelled?: boolean
          warning?: string
        }

        if (result?.success && result.book) {
          const newBook = result.book
          if (!newBook.sentences.length) {
            showToast('error', '导入结果不包含可朗读文本')
            return null
          }
          // 主进程已落盘；此处只更新内存书架
          useBookStore.getState().addBook(newBook)

          // Auto-generate cover if none exists
          if (!newBook.coverPath) {
            const dataUrl = generateCoverDataUrl(newBook.title, newBook.author)
            window.api?.saveCover?.(newBook.id, dataUrl)?.then((res) => {
              if (res?.success && res.coverPath) {
                newBook.coverPath = res.coverPath
                useBookStore.getState().updateBook(newBook)
              }
            })
          }
          if (result.warning) {
            showToast('warning', result.warning)
          } else if (!options?.quiet) {
            showToast('success', `已导入《${newBook.title}》`)
          }
          return newBook
        } else if (result?.cancelled) {
          showToast('info', '导入已取消')
          return null
        } else {
          showToast('error', result?.error || '导入失败', undefined, {
            label: '查看日志',
            onClick: () => setCurrentView('logs')
          })
          return null
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        if (msg === '导入已取消') {
          showToast('info', '导入已取消')
          return null
        }
        showToast('error', `导入失败：${msg}`, undefined, {
          label: '查看日志',
          onClick: () => setCurrentView('logs')
        })
        return null
      } finally {
        setActiveImportPath(null)
        importInFlightRef.current = Math.max(0, importInFlightRef.current - 1)
        if (importInFlightRef.current === 0 && !options?.holdLoading) {
          setLoading(false)
        }
      }
    },
    [setLoading, showToast, setCurrentView]
  )

  /** RangeSelector 确认后进入播放器（遮罩盖到阅读器首帧画完） */
  const handleChapterConfirm = useCallback(
    async (
      book: BookData,
      range: { start: number; end: number } | null,
      activeChapters?: Chapter[],
      recordId?: string,
      chapterMode?: ChapterMode,
      options?: { skipLoading?: boolean }
    ) => {
      const startedAt = performance.now()
      if (!options?.skipLoading) {
        setLoading(true, '正在进入阅读…')
      } else {
        setLoading(true, '正在准备阅读界面…')
      }
      try {
      if (recordId === '__current__') recordId = undefined
      // Unchanged base text/chapters are already normalized and healed by the worker.
      // A remembered range must not rebuild all blocks or save the full book again.
      if (!recordId && (!activeChapters || activeChapters === book.chapters) &&
          (!chapterMode || chapterMode === (book.chapterMode || 'original'))) {
        activateReadingBook(book, range, book.currentSentenceIndex, null)
        await waitForReaderReady({ minMs: 0, frames: 3, startedAt, timeoutMs: 12000 })
        return
      }
      // 只有用户显式选择「原始版本」（版本菜单传 '__original__'）才用首次导入的真·原文；
      // 普通打开（recordId 为空）永远显示当前正文 book.sentences——否则导入校对稿后重开书
      // 会回到旧文本，且会把旧文本整库保存覆盖掉导入结果（「导入没替换」假象）
      const usingOriginal = recordId === '__original__'
      let sentences = usingOriginal ? book.originalSentences : book.sentences
      let chapters = activeChapters || book.chapters
      // 如果选了编辑记录版本，用记录里的句子
      let usingRecordSentences = false
      if (recordId) {
        const record = book.editHistory?.find((r) => r.id === recordId)
        if (record) {
          sentences = record.sentences
          usingRecordSentences = true
          // 如果章节来自记录（伪章节），用传入的；否则保留原始章节
          if (!activeChapters) chapters = buildPseudoChapters(sentences)
        }
      }
      sentences = normalizeSentences(sentences)
      chapters = normalizeChapters(chapters, sentences.length)
      // 版本/原始回看：正文与库内当前文本不同，但 structure 的 block.text 仍是当前文本
      // （渲染端读 block.text）→ 必须按展示句重建伪结构，否则切版本看不到任何变化。
      // 常规打开路径不触发（记录不存在 / 原文与当前文本相同都不算变化），避免每次打开全文比对。
      const textChanged =
        usingRecordSentences ||
        (usingOriginal &&
          (sentences.length !== book.sentences.length ||
            sentences.some((s, i) => s !== book.sentences[i])))
      const mode: ChapterMode =
        chapterMode === 'merged' || chapterMode === 'original' || chapterMode === 'smart' || chapterMode === 'custom'
          ? chapterMode
          : book.chapterMode === 'merged' || book.chapterMode === 'smart' || book.chapterMode === 'custom'
            ? book.chapterMode
            : 'original'
      const sourceBoundaries = resolveSourceBoundaries(book)

      // 关键修复：把用户选中的章节写进书库，阅读器以后都认这套（不再只活在内存里）
      // 仅当激活的是主文本（句数一致且内容未变）时才持久化（编辑记录/原文回看/句数不一致只会话生效）
      const canPersistChapters =
        !recordId && !textChanged && sentences.length === book.sentences.length
      let structure = book.structure
      let structureMeta = book.structureMeta
      if (canPersistChapters && activeChapters) {
        const pseudo = generatePseudoStructure(sentences, chapters)
        structure = pseudo.structure
        structureMeta = pseudo.structureMeta
        const sentenceIndex = clampSentenceIndex(book.currentSentenceIndex, sentences.length)
        const toSave = normalizeBookData(
          {
            ...book,
            chapters,
            sourceBoundaries,
            chapterMode: mode,
            structure,
            structureMeta,
            currentSentenceIndex: sentenceIndex,
            currentChapterIndex: findChapterIndex(chapters, sentenceIndex)
          },
          {
            trusted: true,
            ...(book.structureMeta?.contentHash
              ? { contentHash: book.structureMeta.contentHash }
              : {})
          }
        )
        if (toSave) {
          // 写回前再 heal，禁止预选页把超长章/巨 structure 持久化
          void updateBookAndPersist(healBookLayoutForReading(toSave).book)
        }
      } else if (textChanged) {
        // 版本/原始回看：正文已换但 structure 的 block.text 还是当前文本，渲染端读 block.text
        // → 必须按展示句重建伪结构（与导入校对稿重建同规），会话内生效不落盘
        const pseudo = generatePseudoStructure(sentences, chapters)
        structure = pseudo.structure
        structureMeta = pseudo.structureMeta
      }

      // 打开链路：trusted + 复用 contentHash，禁止再跑全量 block 校验
      const displayBook = normalizeBookData(
        {
          ...book,
          chapters,
          sentences,
          sourceBoundaries,
          chapterMode: mode,
          structure:
            (canPersistChapters && activeChapters) || textChanged ? structure : book.structure,
          structureMeta:
            (canPersistChapters && activeChapters) || textChanged
              ? structureMeta
              : book.structureMeta,
          timeMap: recordId ? undefined : book.timeMap
        },
        {
          trusted: true,
          ...(!recordId && book.structureMeta?.contentHash
            ? { contentHash: book.structureMeta.contentHash }
            : {})
        }
      )
      if (!displayBook) {
        showToast('error', '所选版本没有可朗读内容')
        return
      }
      const normalizedRange = normalizeSentenceRange(range, displayBook.sentences.length)
      const requestedIndex = recordId
        ? (normalizedRange?.start ?? 0)
        : displayBook.currentSentenceIndex
      activateReadingBook(displayBook, normalizedRange, requestedIndex, recordId ?? null)
      // 关键：遮罩必须盖到真实正文容器挂载并完成首帧量高，而不是 loading 占位页
      await waitForReaderReady({ minMs: 0, frames: 3, startedAt, timeoutMs: 12000 })
      } finally {
        setLoading(false)
      }
    },
    [activateReadingBook, setLoading, showToast, updateBookAndPersist]
  )

  // === Open book from shelf ===
  const handleOpenBook = useCallback(
    async (book: BookData, opts?: { forceSelector?: boolean }) => {
      const startedAt = performance.now()
      setLoading(true, book.sentences.length === 0 ? '正在打开书籍…' : '正在准备阅读…')
      try {
        const normalized = await useBookStore.getState().loadFullBook(book.id)
        if (!normalized) {
          showToast('error', useBookStore.getState().persistenceError || '加载书籍数据失败')
          return
        }
        const pref = opts?.forceSelector
          ? null
          : validatePlayPref(loadPlayPref(normalized.id), normalized)
        if (pref?.range) {
          const recordId = pref.recordId ?? null
          // 子流程自己关遮罩；此处保持 loading 直到进入阅读 settle
          await handleChapterConfirm(
            normalized,
            pref.range,
            recordId ? undefined : normalized.chapters,
            recordId || undefined,
            normalized.chapterMode
          )
          return
        }
        setRangeSelectorData({ book: normalized })
        await waitUntilUiSettled({ minMs: 0, frames: 2, startedAt })
      } finally {
        // 若已进入 handleChapterConfirm，其 finally 会 setLoading(false)；
        // 这里再清一次保证选章页路径也会关掉。
        setLoading(false)
      }
    },
    [handleChapterConfirm, setLoading, showToast]
  )

  // === 每次启动进入书架页，不再自动恢复阅读位置 ===
  const handleReselectReaderRange = useCallback(async (initialPage: 0 | 1 = 1) => {
    const { currentBook: active, currentVersionId } = useBookStore.getState()
    if (!active) return
    // 展示中的原文/记录是临时本；重选必须从库内主本派生，不能持久化临时正文。
    const base = await useBookStore.getState().loadFullBook(active.id)
    if (!base) {
      showToast('error', useBookStore.getState().persistenceError || '无法加载当前书籍')
      return
    }
    const state = useBookStore.getState()
    if (state.currentBook?.id !== active.id || state.currentVersionId !== currentVersionId) return
    setRangeSelectorData({ book: base, initialPage, initialRecordId: currentVersionId })
  }, [showToast])

  const autoResumedRef = useRef(false)
  useEffect(() => {
    if (autoResumedRef.current || booksLength === 0) return
    autoResumedRef.current = true
  }, [booksLength])

  // === Chapter/page skip (ControlBar buttons) ===
  const handleSkipChapter = useCallback(
    (direction: -1 | 1) => {
      const store = usePlayerStore.getState()
      const bookStore = useBookStore.getState()
      const book = bookStore.currentBook
      if (!book) return
      const bounds = bookStore.getRangeBounds()

      if ((book.chapters?.length || 0) > 1) {
        const eligible = book.chapters.filter(
          (chapter) =>
            chapter.startIndex + chapter.sentenceCount > bounds.start &&
            chapter.startIndex < bounds.end
        )
        const currentEligibleIndex = eligible.findIndex(
          (chapter) =>
            store.currentSentenceIndex >= chapter.startIndex &&
            store.currentSentenceIndex < chapter.startIndex + chapter.sentenceCount
        )
        const newEligibleIndex = Math.max(
          0,
          Math.min(
            eligible.length - 1,
            (currentEligibleIndex >= 0 ? currentEligibleIndex : 0) + direction
          )
        )
        if (newEligibleIndex === currentEligibleIndex || !eligible[newEligibleIndex]) return
        const ch = eligible[newEligibleIndex]
        const target = Math.max(bounds.start, Math.min(ch.startIndex, bounds.end - 1))
        store.setCurrentChapterIndex(findChapterIndex(book.chapters, target))
        if (ch) {
          store.setCurrentSentenceIndex(target)
          tts.playFrom(target)
        }
      } else {
        const minPage = Math.floor(bounds.start / store.pageSize)
        const maxPage = Math.floor((bounds.end - 1) / store.pageSize)
        const newPage = Math.max(minPage, Math.min(maxPage, store.pageIndex + direction))
        if (newPage === store.pageIndex) return
        store.setPageIndex(newPage)
        const newStart = Math.max(bounds.start, newPage * store.pageSize)
        store.setCurrentSentenceIndex(newStart)
        tts.playFrom(newStart)
      }
    },
    [tts]
  )

  // === Custom global shortcuts (player) ===
  useEffect(() => {
    const cleanup = window.api?.onShortcut((action) => {
      switch (action) {
        case 'toggle':
          if (usePlayerStore.getState().playState === 'playing') tts.pause()
          else tts.play()
          break
        case 'stop':
          tts.stop()
          break
        case 'prevSentence':
          tts.prevSentence()
          break
        case 'nextSentence':
          tts.nextSentence()
          break
        case 'prevChapter':
          handleSkipChapter(-1)
          break
        case 'nextChapter':
          handleSkipChapter(1)
          break
        case 'speedUp':
          usePlayerStore.getState().setSpeed(usePlayerStore.getState().speed + SPEED_STEP)
          useOsdStore.getState().show('speed')
          break
        case 'speedDown':
          usePlayerStore.getState().setSpeed(usePlayerStore.getState().speed - SPEED_STEP)
          useOsdStore.getState().show('speed')
          break
        case 'volumeUp':
          usePlayerStore.getState().setVolume(usePlayerStore.getState().volume + VOLUME_STEP)
          useOsdStore.getState().show('volume')
          break
        case 'volumeDown':
          usePlayerStore.getState().setVolume(usePlayerStore.getState().volume - VOLUME_STEP)
          useOsdStore.getState().show('volume')
          break
        case 'resetDefaults':
          usePlayerStore.getState().setSpeed(DEFAULT_SPEED)
          usePlayerStore.getState().setVolume(DEFAULT_VOLUME)
          useOsdStore.getState().show('reset')
          break
        case 'toggleRecording':
          useTranscriptStore.getState().requestToggle()
          break
      }
    })
    return () => {
      cleanup?.()
    }
  }, [tts, handleSkipChapter])

  // === Subtitle toggle ===
  const handleToggleSubtitle = useCallback(() => {
    if (!subtitleEnabled) {
      window.api?.subtitleShow()
      setSubtitleEnabled(true)
      showToast('success', '桌面字幕已开启')
    } else {
      window.api?.subtitleHide()
      setSubtitleEnabled(false)
      showToast('info', '桌面字幕已关闭')
    }
  }, [subtitleEnabled, showToast])

  // Listen for subtitle hidden events (from right-click menu close)
  useEffect(() => {
    const cleanup = window.api?.onSubtitleHidden(() => {
      setSubtitleEnabled(false)
    })
    return () => {
      cleanup?.()
    }
  }, [])

  // isolate：为 AppBackground 的 -z-10 建立叠层上下文
  // 底层纯色 / 背景图由 AppBackground 负责；这里透明，避免盖住自定义底色
  return (
    <div className="h-screen w-screen flex overflow-hidden bg-transparent relative isolate">
      <AppBackground />
      <LoadingOverlay
        visible={appBooting}
        message="正在打开听伴…"
        detail="加载设置与书架，并等待界面就绪"
      />
      <LoadingOverlay
        visible={!appBooting && isLoading}
        message={loadingMessage || '请稍候…'}
        detail="正在完成解析与界面渲染，完成后即可流畅使用"
        onCancel={importInFlightRef.current > 0 ? () => requestImportCancel() : undefined}
      />

      {/* Sidebar：沉浸时收成细条可点回，或保持可导航 */}
      <div
        className={
          playerImmersive && currentView === 'player'
            ? 'w-0 overflow-hidden opacity-0 pointer-events-none'
            : 'contents'
        }
      >
        <SideNav
          currentView={currentView}
          onViewChange={setCurrentView}
          onOpenSettings={() => openSettings()}
          settingsActive={settingsOpen}
          currentBookTitle={currentBook?.title ?? null}
        />
      </div>

      {/* Main content：侧栏右侧通顶列（TitleBar + 视图） */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <TitleBar
          immersive={playerImmersive && currentView === 'player'}
          onToggleImmersive={currentView === 'player' ? () => setPlayerImmersive((v) => !v) : undefined}
          onShowShortcuts={() => setShortcutHelpOpen(true)}
        />
        <div className="flex-1 flex flex-col overflow-hidden min-h-0">
          {currentView === 'shelf' && (
            <BookShelf
              onImportFile={handleImportFile}
              onOpenBook={handleOpenBook}
              onSelectChapters={async (book) => {
                const normalized = await useBookStore.getState().loadFullBook(book.id)
                if (!normalized) {
                  showToast('error', '该文章没有可朗读的有效内容')
                  return
                }
                setRangeSelectorData({ book: normalized, initialPage: 1 })
              }}
              onOpenWikiSettings={() => {
                setSettingsInitialPage('wiki')
                setSettingsOpen(true)
              }}
              showToast={showToast}
            />
          )}

          <div className={currentView === 'player' ? 'flex-1 flex flex-col min-h-0 relative overflow-hidden' : 'hidden'}>
              {/* AI 阅读常驻（保流式对话）；听书首次切入才挂载，避免进书双树未响应 */}
              <div className={readerMode === 'ai-reading' ? 'contents' : 'hidden'}>
                <AiReaderView
                  immersive={playerImmersive}
                  onSpeakRaw={tts.speakRaw}
                  onStopRaw={tts.stopRaw}
                  onSeekToSentence={tts.seekTo}
                  onPlayFromSentence={tts.playFrom}
                  onPlay={tts.play}
                  onPause={tts.pause}
                  onPrevSentence={tts.prevSentence}
                  onNextSentence={tts.nextSentence}
                  onReselectRange={() => {
                    void handleReselectReaderRange(1)
                  }}
                  onSelectVersion={(recordId) => {
                    const active = useBookStore.getState().currentBook
                    if (!active) return
                    const base = useBookStore.getState().books.find((book) => book.id === active.id)
                    if (base) void handleChapterConfirm(base, null, undefined, recordId)
                  }}
                  showToast={showToast}
                  onOpenSettings={() => openSettings('models')}
                  onOpenBookAtById={async (bookId, target) => {
                    try {
                      const book = await useBookStore.getState().loadFullBook(bookId)
                      if (!book) {
                        showToast('error', '来源书不存在')
                        return false
                      }
                      const chapterIndex = resolveTranscriptChapter(book, { ...target, bookId })
                      if ((target.chapterKey || target.chapterTitle) && chapterIndex < 0) {
                        showToast('warning', '来源章已变化，已打开来源书')
                      }
                      return activateReadingBook(book, null, chapterIndex >= 0 ? book.chapters[chapterIndex].startIndex : 0)
                    } catch (error) {
                      showToast('error', `加载来源书失败：${error instanceof Error ? error.message : String(error)}`)
                      return false
                    }
                  }}
                />
              </div>
              {listeningViewMounted ? (
              <div className={readerMode === 'listening' ? 'contents' : 'hidden'}>
                <PlayerView
                  active={readerMode === 'listening'}
                  showToast={showToast}
                  onSeekToChapter={tts.playFrom}
                  onSelectVersion={(recordId) => {
                    const active = useBookStore.getState().currentBook
                    if (!active) return
                    const base = useBookStore.getState().books.find((book) => book.id === active.id)
                    if (base) void handleChapterConfirm(base, null, undefined, recordId)
                  }}
                  onReloadBook={(book) => activateReadingBook(book)}
                  onReselectRange={(initialPage) => {
                    void handleReselectReaderRange(initialPage)
                  }}
                  onToggleSubtitle={handleToggleSubtitle}
                  subtitleEnabled={subtitleEnabled}
                  immersive={playerImmersive}
                />
              </div>
              ) : null}

              {shouldShowFullPlaybackBar(readerMode) && (
                <div
                  className={`z-30 transition-transform duration-200 ease-out ${
                    playerImmersive
                      ? 'absolute bottom-0 left-0 right-0 translate-y-full pointer-events-none'
                      : 'flex-shrink-0 translate-y-0 px-2 pb-2 sm:px-2.5'
                  }`}
                >
                  {/* 与正文 reader-stage 同左右边距；半透明；主题色只点缀播放/进度 */}
                  <div className="overflow-hidden rounded-xl border border-line/5 bg-surface/40 shadow-soft backdrop-blur-md">
                    <ProgressBar onSeek={tts.seekTo} onPause={tts.pause} onResume={tts.play} />
                    <ControlBar
                      onPlay={tts.play}
                      onPause={tts.pause}
                      onStop={tts.stop}
                      onPrevSentence={tts.prevSentence}
                      onNextSentence={tts.nextSentence}
                      onSkipChapter={handleSkipChapter}
                      showToast={showToast}
                    />
                  </div>
                </div>
              )}

            </div>

          {currentView === 'chat' && (
            <AiGlobalChatView
              onOpenBookAt={async (bookId, chapterIndex) => {
                const book = await useBookStore.getState().loadFullBook(bookId)
                if (!book) {
                  showToast('error', '加载书籍数据失败')
                  return
                }
                const idx = Math.max(0, Math.min(chapterIndex, Math.max(0, book.chapters.length - 1)))
                const sentenceIndex = book.chapters[idx]?.startIndex ?? 0
                activateReadingBook(book, null, sentenceIndex)
              }}
              onOpenSettings={() => openSettings('models')}
            />
          )}
          {currentView === 'bookmarks' && (
            <BookmarksView
              showToast={showToast}
              onOpenBookAt={(book, sentenceIndex) => activateReadingBook(book, null, sentenceIndex)}
            />
          )}
          {currentView === 'history' && (
            <HistoryView
              showToast={showToast}
              onContinueReading={(book, sentenceIndex, range) =>
                activateReadingBook(book, range, sentenceIndex)
              }
            />
          )}
          {currentView === 'logs' && <LogsView showToast={showToast} />}
          {currentView === 'quicktext' && (
            <QuickTextPanel showToast={showToast} onRead={startReadingText} />
          )}
        </div>
      </div>

      {/* Settings modal */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            onClose={() => setSettingsOpen(false)}
            showToast={showToast}
            initialPage={settingsInitialPage ?? undefined}
          />
        </Suspense>
      )}

      {/* 快捷键帮助面板（TitleBar 键盘按钮 / `?` 键） */}
      <ShortcutHelpDialog open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />

      {/* Chapter selector (for chaptered books) */}
      {rangeSelectorData && (
        <Suspense fallback={null}>
        <RangeSelector
          bookId={rangeSelectorData.book.id}
          chapters={rangeSelectorData.book.chapters}
          sourceBoundaries={rangeSelectorData.book.sourceBoundaries}
          chapterMode={rangeSelectorData.book.chapterMode}
          editHistory={rangeSelectorData.book.editHistory}
          sentenceCount={rangeSelectorData.book.sentences.length}
          originalSentences={rangeSelectorData.book.originalSentences}
          currentSentences={rangeSelectorData.book.sentences}
          initialPage={rangeSelectorData.initialPage}
          initialRecordId={rangeSelectorData.initialRecordId}
          onCancel={() => {
            setRangeSelectorData(null)
          }}
          onConfirm={(range, activeChapters, recordId, chapterMode) => {
            const book = rangeSelectorData.book
            setRangeSelectorData(null)
            void handleChapterConfirm(book, range, activeChapters, recordId, chapterMode)
          }}
        />
        </Suspense>
      )}

      {/* Toast container */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />

      {/* 播放控制 OSD（倍速 / 音量反馈） */}
      <PlayerOSD />
    </div>
  )
}
