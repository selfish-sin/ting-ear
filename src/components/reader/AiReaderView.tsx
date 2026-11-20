import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpenText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  ListChecks,
  ListTree,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  Search,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { useSafeTimeout } from '../../hooks/useSafeTimeout'
import { useReaderZoom } from '../../hooks/useReaderZoom'
import {
  formatReaderZoom,
  readerFontPx,
  READER_ZOOM_MAX,
  READER_ZOOM_MIN,
  READER_ZOOM_STEP,
  READER_ZOOM_WHEEL_STEP
} from '../../utils/readerZoom'
import { ScaleSlider } from '../ui/ScaleSlider'
import { useBookStore } from '../../stores/bookStore'
import { usePlayerStore } from '../../stores/playerStore'
import { useAiStore } from '../../stores/aiStore'
import { useBookmarkStore } from '../../stores/bookmarkStore'
import { useAtlasStore } from '../../stores/atlasStore'
import { useTranscriptStore } from '../../stores/transcriptStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { resolveTranscriptChapter } from '../../utils/transcriptEvidence'
import { resolveSegmentText } from '../../utils/transcriptText'
import { buildMemoryAskContext, buildTranscriptAskContext } from '../../utils/transcriptAskContext'
import { AsrUploadQueue } from '../../utils/asrUploadQueue'
import { entitiesForChapter, expandSearchTerms } from '../../utils/atlasView'
import { useRecorder } from '../../hooks/useRecorder'
import { ChapterNavLog } from '../../utils/chapterNavLog'
import { blobToWav16k } from '../../utils/audioConvert'
import { decideRecordingShortcut } from '../../utils/recordingGuard'
import TranscriptPanel from './TranscriptPanel'
import { TranscriptMemoryPanel } from './TranscriptMemoryPanel'
import type {
  AiAskContextSummary,
  AiChapterTitleItem,
  AiChatMemoryContext,
  AiChatTranscriptContext,
  AsrEngineConfig,
  Block,
  BookData,
  Chapter,
  ChapterOutlineRecord,
  EditRecord,
  StructuredChapter,
  ToastItem,
  TranscriptMemoryResult,
  TranscriptSegment,
  TranscriptSession
} from '../../global'
import {
  chapterDisplayTitle,
  chapterKey,
  collectAiChapterTitleTargets,
  findChapterIndex
} from '../../utils/bookData'
import { generateAndApplyChapterTitles } from '../../utils/aiChapterTitleRun'
import ReaderHeader from './ReaderHeader'
import ChapterOutlinePanel from './ChapterOutlinePanel'
import ChapterEntitiesPanel from './ChapterEntitiesPanel'
import ContentCards from './ContentCards'
import AiChatPanel from '../ai/AiChatPanel'
import AiPlaybackCapsule from './AiPlaybackCapsule'
import AnchoredDropdown, { type DropdownAnchor } from '../ui/AnchoredDropdown'
import { ConfirmDialog } from '../ui/ConfirmDialog'

/** 全书大纲任务进度（手动触发） */
export interface BookOutlineJobProgress {
  running: boolean
  /** 当前处理到第几章（1-based） */
  current: number
  total: number
  chapterTitle: string
  done: number
  failed: number
  skipped: number
}

interface AiReaderViewProps {
  immersive?: boolean
  onSpeakRaw?: (text: string, onSentence?: (sentenceIndex: number, total: number) => void) => Promise<void>
  onStopRaw?: () => void
  /** 只移动播放头，不启动 TTS（AI 阅读默认行为） */
  onSeekToSentence?: (sentenceIndex: number) => void
  /** 明确从某句开始听书（右键「从此处播放」） */
  onPlayFromSentence?: (sentenceIndex: number) => void
  /** @deprecated 兼容旧名，等同 onPlayFromSentence */
  onSeekToChapter?: (sentenceIndex: number) => void
  /** 顶栏播放控件 */
  onPlay?: () => void
  onPause?: () => void
  onPrevSentence?: () => void
  onNextSentence?: () => void
  onReselectRange?: (initialPage?: number) => void
  onSelectVersion?: (recordId?: string) => void
  /** 轻提示（App 级 Toast）；全书大纲等异步任务用它代替阻塞式 alert */
  showToast?: (type: ToastItem['type'], message: string, duration?: number) => void
  /** AI 未配置时，跳到设置 → AI */
  onOpenSettings?: () => void
  /** 记忆证据跨书打开：按句位或章键定位到另一本书 */
  onOpenBookAtById?: (
    bookId: string,
    target: { chapterKey?: string; chapterTitle?: string }
  ) => Promise<boolean>
}

interface AiReaderContentProps extends AiReaderViewProps {
  currentBook: BookData | null
  sentences: string[]
  currentSentenceIndex: number
  isLoading: boolean
  /** 预选页选中的阅读范围；null=全书。AI 阅读据此过滤要展开的章节。 */
  sentenceRange?: { start: number; end: number } | null
}

export interface OutlineSection {
  title: string
  globalStart: number
  point?: string
}

export type ChapterSections = OutlineSection[]

/**
 * 无 structure 时只建章骨架（标题+句范围），不预建全部段落 DOM 数据。
 * 段落块在当前章显示时再懒生成，避免进书瞬间主线程卡死。
 */
function buildFallbackStructure(book: BookData): StructuredChapter[] {
  const chapters = book.chapters.length
    ? book.chapters
    : [{ title: book.title || '正文', startIndex: 0, sentenceCount: book.sentences.length }]
  return chapters.map((chapter) => {
    const end = Math.min(book.sentences.length, chapter.startIndex + chapter.sentenceCount)
    return {
      title: chapterDisplayTitle(chapter),
      level: 1,
      blocks: [], // 懒填充：ensureChapterBlocks
      sentenceRange: [chapter.startIndex, end] as [number, number]
    }
  })
}

/** 为当前章生成 legacy 段落块（每 5 句一段） */
function ensureChapterBlocks(
  chapter: StructuredChapter,
  sentences: string[],
  bookId: string,
  chapterIndex: number
): StructuredChapter {
  if (chapter.blocks.length > 0) return chapter
  const [rangeStart, rangeEnd] = chapter.sentenceRange
  const end = Math.min(sentences.length, rangeEnd)
  const blocks: Block[] = [
    {
      blockId: `legacy-heading-${bookId}-${chapterIndex}`,
      type: 'heading',
      level: 1,
      text: chapter.title,
      ttsSkip: false,
      sentenceRange: [rangeStart, rangeStart]
    }
  ]
  for (let start = rangeStart; start < end; start += 5) {
    const blockEnd = Math.min(start + 5, end)
    // 避免 join 超长：仅取切片引用，展示时 ContentCard 会按句渲染
    let text = ''
    for (let i = start; i < blockEnd; i++) {
      if (i > start) text += ' '
      text += sentences[i] || ''
    }
    blocks.push({
      blockId: `legacy-${bookId}-${chapterIndex}-${start}`,
      type: 'paragraph',
      text,
      ttsSkip: false,
      sentenceRange: [start, blockEnd]
    })
  }
  return { ...chapter, blocks }
}

function findChapterBySentence(structure: StructuredChapter[], sentenceIndex: number): number {
  const index = structure.findIndex((chapter) => sentenceIndex >= chapter.sentenceRange[0] && sentenceIndex < chapter.sentenceRange[1])
  return index >= 0 ? index : 0
}

/** 只有"格式不支持"类拒绝才值得转 wav 重传；限流/超时/鉴权转码只会白花 CPU */
function needsWavFallback(error: string | undefined): boolean {
  return /webm|format|格式|不支持|unsupported|请求被拒绝|HTTP 400/i.test(error || '')
}

export function AiReaderContent({
  currentBook,
  sentences,
  currentSentenceIndex,
  isLoading: _isLoading,
  immersive = false,
  onSpeakRaw,
  onStopRaw,
  onSeekToSentence,
  onPlayFromSentence,
  onSeekToChapter,
  onPlay,
  onPause,
  onPrevSentence,
  onNextSentence,
  onReselectRange,
  onSelectVersion,
  sentenceRange = null,
  showToast,
  onOpenSettings,
  onOpenBookAtById
}: AiReaderContentProps) {
  /** 缩放作用域 = 正文舞台；hook 靠它判断页面是否真的可见（听书模式 DOM 仍挂载） */
  const zoomScopeRef = useRef<HTMLDivElement>(null)
  const { zoom, setZoom, resetZoom } = useReaderZoom(zoomScopeRef)
  const currentVersionId = useBookStore(s => s.currentVersionId)
  const baseSentenceCount = useBookStore(s => s.books.find(book => book.id === currentBook?.id)?.sentences.length) || sentences.length
  const fullStructure = useMemo(
    () =>
      currentBook?.structure?.length
        ? currentBook.structure
        : currentBook
          ? buildFallbackStructure(currentBook)
          : [],
    [currentBook]
  )
  // 预选页生效关键：只展开选中范围内的章节。sentenceRange 为 null（全书）时显示全部。
  // 句子索引保持全局不变，仅过滤"显示哪些章"，因此不影响 seek/进度/大纲的索引语义。
  const structure = useMemo(() => {
    if (!sentenceRange) return fullStructure
    return fullStructure.filter(
      (chapter) =>
        chapter.sentenceRange[1] > sentenceRange.start &&
        chapter.sentenceRange[0] < sentenceRange.end
    )
  }, [fullStructure, sentenceRange])
  // 单一权威源：activeChapter 永远由 currentSentenceIndex 派生，点章节=设句子索引。
  // 不再用独立本地 state + 3 秒豁免计时器（那是"点A章显示B章/假按钮"的病根）。
  const activeChapter = useMemo(
    () => (structure.length ? findChapterBySentence(structure, currentSentenceIndex) : 0),
    [structure, currentSentenceIndex]
  )
  const [chapterRecords, setChapterRecords] = useState<Map<string, ChapterOutlineRecord>>(new Map())
  const [outlineStates, setOutlineStates] = useState<Record<string, { loading: boolean; generating?: boolean; progress?: number; error?: string }>>({})
  const [outlineCollapsed, setOutlineCollapsed] = useState(true)
  const [chapterDropdownOpen, setChapterDropdownOpen] = useState(false)
  /** 章节下拉锚点：createPortal 到 body 后需按钮的窗口坐标来 fixed 定位 */
  const [chapterDropdownRect, setChapterDropdownRect] = useState<{ top: number; left: number; width: number } | null>(null)
  const [versionDropdownOpen, setVersionDropdownOpen] = useState(false)
  const [versionDropdownRect, setVersionDropdownRect] = useState<DropdownAnchor | null>(null)
  /** 窄窗口下把次要工具收进「更多」，避免顶栏挤掉中间的模式切换 */
  const [moreToolsOpen, setMoreToolsOpen] = useState(false)
  const [moreToolsRect, setMoreToolsRect] = useState<DropdownAnchor | null>(null)
  /** 版本下拉里待删除的历史记录；null=未打开确认框 */
  const [deleteVersionRecord, setDeleteVersionRecord] = useState<EditRecord | null>(null)
  const [aiPanelOpen, setAiPanelOpen] = useState(false)
  /** 首次点开 AI 才挂载侧栏，避免进书时就跑 initialize 抢主线程 */
  const [aiPanelMounted, setAiPanelMounted] = useState(false)
  const [rightPanelTab, setRightPanelTab] = useState<'transcript' | 'memory' | 'chat'>('chat')
  const [asrEngine, setAsrEngine] = useState<AsrEngineConfig | null>(null)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [analysisError, setAnalysisError] = useState<string | undefined>(undefined)
  /** 停录收尾阶段：收尾只做保存（不跑模型），分析由用户主动发起 */
  const [wrapUpPhase, setWrapUpPhase] = useState<'idle' | 'stopping' | 'waiting_transcript'>('idle')
  const [memoryResult, setMemoryResult] = useState<TranscriptMemoryResult | null>(null)
  const [memoryRefreshToken, setMemoryRefreshToken] = useState(0)
  const [forceMemoryConfirm, setForceMemoryConfirm] = useState(false)
  /** 待确认的提问材料（口述 / 记忆）；确认后才挂到下一次发送 */
  const [askConfirm, setAskConfirm] = useState<{
    transcriptContext?: AiChatTranscriptContext
    memoryContext?: AiChatMemoryContext
  } | null>(null)
  const memoryEnabled = useSettingsStore((state) => state.settings.transcript?.memoryEnabled === true)
  const [memoryRetryBusy, setMemoryRetryBusy] = useState(false)
  const [activeTranscriptSentence, setActiveTranscriptSentence] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)
  const transcriptSession = useTranscriptStore((state) => state.session)
  const viewSession = useTranscriptStore((state) => state.viewSession)
  const viewSessionId = useTranscriptStore((state) => state.viewSessionId)
  const evidenceFocus = useTranscriptStore((state) => state.evidenceFocus)
  const sessionSummaries = useTranscriptStore((state) => state.sessions)
  /** 面板展示的会话：回听历史时用只读视图，否则用当前活动会话 */
  const displaySession = viewSession ?? transcriptSession
  /** 已存为笔记的条目来自落盘的 bookmarkId（不再只存在组件内存里） */
  const pushedFindingIds = useMemo(() => {
    const set = new Set<string>()
    for (const finding of displaySession?.analysis?.findings || []) {
      if (finding.bookmarkId) set.add(finding.id)
    }
    return set
  }, [displaySession])
  const pendingEvidence = useTranscriptStore((state) => state.pendingEvidence)
  const currentBookIdRef = useRef(currentBook?.id)
  currentBookIdRef.current = currentBook?.id
  const [playingSegmentId, setPlayingSegmentId] = useState<string | null>(null)
  const transcriptAudioRef = useRef<{ audio: HTMLAudioElement; url: string } | null>(null)
  const audioRequestRef = useRef(0)
  const stopTranscriptAudio = useCallback(() => {
    audioRequestRef.current += 1
    const playing = transcriptAudioRef.current
    if (playing) {
      playing.audio.pause()
      playing.audio.removeAttribute('src')
      URL.revokeObjectURL(playing.url)
      transcriptAudioRef.current = null
    }
    setPlayingSegmentId(null)
  }, [])
  useEffect(() => {
    stopTranscriptAudio()
    return stopTranscriptAudio
  }, [displaySession?.id, stopTranscriptAudio])

  /**
   * 会话快照单点回写：历史会话写 viewSession，活动会话同步 sessionRef + store。
   * 编辑、结果管理、整理进度都走这里，避免历史操作把活动会话顶掉。
   */
  const applySessionSnapshot = useCallback((next: TranscriptSession) => {
    const state = useTranscriptStore.getState()
    if (state.viewSession?.id === next.id) state.openViewSession(next)
    if (state.session?.id === next.id) {
      sessionRef.current = next
      state.setSession(next)
    }
  }, [])

  /** 诊断计数（只加数字）：语音起点/保留段/丢弃短声/上传尝试与失败 */
  const diagnosticsRef = useRef<Record<string, number>>({})
  const bumpDiagnostics = useCallback((delta: Record<string, number>) => {
    for (const [key, value] of Object.entries(delta)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      diagnosticsRef.current[key] = (diagnosticsRef.current[key] || 0) + value
    }
  }, [])
  const flushDiagnostics = useCallback(
    async (target: { bookId: string; sessionId: string }) => {
      const delta = diagnosticsRef.current
      if (Object.keys(delta).length === 0) return
      diagnosticsRef.current = {}
      try {
        const next = await window.api.transcriptDiagnosticsUpdate(
          target.bookId,
          target.sessionId,
          delta
        )
        applySessionSnapshot(next)
      } catch (error) {
        // 计数失败不打断录音：累加回内存，下次落盘时一并写入
        for (const [key, value] of Object.entries(delta)) {
          diagnosticsRef.current[key] = (diagnosticsRef.current[key] || 0) + value
        }
        console.warn('[Transcript] 诊断计数写入失败，已留待下次重试', error)
      }
    },
    [applySessionSnapshot]
  )

  useEffect(() => {
    if (!memoryEnabled && rightPanelTab === 'memory') setRightPanelTab('transcript')
  }, [memoryEnabled, rightPanelTab])

  // 聚焦请求是一次性的：面板滚动高亮后自动清除，避免下次进入误跳
  useEffect(() => {
    if (!evidenceFocus) return
    const timer = setTimeout(() => useTranscriptStore.getState().clearEvidenceFocus(), 3200)
    return () => clearTimeout(timer)
  }, [evidenceFocus])
  const highlightedReadIndexes = useMemo(() => {
    const indexes = new Set<number>()
    for (const segment of displaySession?.segments || []) {
      if (segment.intent === 'reading' && segment.anchor && segment.anchor !== 'pending') {
        indexes.add(segment.anchor.sentenceIndex)
      }
    }
    return indexes
  }, [displaySession])
  const sessionRef = useRef<TranscriptSession | null>(null)
  /** 每个段任务绑定固定会话：迟到 ASR 结果只写原会话，不串到新书 */
  const pendingSegmentsRef = useRef<
    Array<{
      bookId: string
      sessionId: string
      segmentId: string
      promise: Promise<void>
      settled: boolean
    }>
  >([])
  /** 收尾入口在下方定义；换书 effect 通过 ref 调用，避免声明顺序问题 */
  const finalizeRecordingRef = useRef<
    (options?: { session?: TranscriptSession }) => Promise<void>
  >(async () => undefined)
  const sessionStartRef = useRef(0)
  const navLogRef = useRef(new ChapterNavLog())
  const pendingChatFocusRequestId = useAiStore((s) => s.pendingChatFocusRequestId)

  // === 搜索功能（同听书 PlayerView）：全文扫句快速导引文本 ===
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  // 防抖后的查询词：只有它才驱动全文扫描，避免每敲一字就扫数十万句
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [searchMatches, setSearchMatches] = useState<number[]>([])
  const [searchCurrent, setSearchCurrent] = useState(0)
  /** 本次搜索是否用别名扩展过（结果里包含别名命中） */
  const [searchAliasHint, setSearchAliasHint] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  // 搜索前的位置，用于「返回」
  const searchOriginRef = useRef<number | null>(null)
  const safeTimeout = useSafeTimeout()

  // 进入沉浸时关掉下拉/搜索，避免 portal 浮层残留
  useEffect(() => {
    if (!immersive) return
    setChapterDropdownOpen(false)
    setVersionDropdownOpen(false)
    setSearchOpen(false)
    setSearchQuery('')
  }, [immersive])

  // 「问 AI」等外部请求：确保侧栏挂载并打开
  useEffect(() => {
    if (pendingChatFocusRequestId === null) return
    setAiPanelMounted(true)
    setAiPanelOpen(true)
  }, [pendingChatFocusRequestId])
  const [bookOutlineJob, setBookOutlineJob] = useState<BookOutlineJobProgress | null>(null)
  const loadedKeysRef = useRef(new Set<string>())
  /** 全书任务取消标记；当前章跑完后停止后续章 */
  const bookOutlineCancelRef = useRef(false)
  const bookOutlineRunningRef = useRef(false)
  const activeIntervalsRef = useRef<number[]>([])
  /** 全书大纲确认弹窗（区分普通生成 / Shift 强制重生成）；null=未打开 */
  const [bookOutlineConfirm, setBookOutlineConfirm] = useState<{ force: boolean; total: number } | null>(null)
  /** AI 章节名：执行中标记 + 确认弹窗（携带已收集的目标章节） */
  const [chapterTitleBusy, setChapterTitleBusy] = useState(false)
  const [chapterTitleConfirm, setChapterTitleConfirm] = useState<{
    count: number
    items: AiChapterTitleItem[]
  } | null>(null)
  const setCurrentSentenceIndex = usePlayerStore((state) => state.setCurrentSentenceIndex)

  // 卸载时清理所有伪进度 interval，防止 IPC 未返回时 timer 泄漏
  useEffect(() => () => { activeIntervalsRef.current.forEach(window.clearInterval) }, [])

  // 只定位播放头，绝不自动开 TTS（AI 阅读默认）
  const seekOnly = useCallback((index: number) => {
    setCurrentSentenceIndex(index)
    onSeekToSentence?.(index)
  }, [onSeekToSentence, setCurrentSentenceIndex])

  // 原文句 → 转写段反向高亮
  const seekWithTranscript = useCallback((index: number) => {
    setActiveTranscriptSentence(index)
    seekOnly(index)
  }, [seekOnly])

  /**
   * 跨范围定位：目标落在「预选范围」外时先解除范围再定位。
   * 否则 tts.seekTo 会按 getRangeBounds() 把索引 clamp 回范围边界，跳章静默失效。
   * 解除范围 = 与书架/书签页「直接打开某句」同语义（range=null，展开全书）。
   */
  const seekAcrossRange = useCallback((index: number) => {
    const bounds = useBookStore.getState().getRangeBounds()
    if (index < bounds.start || index >= bounds.end) {
      useBookStore.getState().setSentenceRange(null)
    }
    seekOnly(index)
  }, [seekOnly])

  // 对话历史「全部」视图跳章：key 与 AiChatPanel 同源（bookStore.chapters 逐章 chapterKey()），
  // seek 到目标章首句即切章（activeChapter 由句子索引派生），不触发朗读
  const bookChapters = useBookStore((state) => state.chapters)
  const jumpToConversationChapter = useCallback((key: string) => {
    const index = bookChapters.findIndex((ch, i) => chapterKey(ch, i) === key)
    if (index < 0) return
    seekAcrossRange(bookChapters[index].startIndex)
  }, [bookChapters, seekAcrossRange])

  const playFrom = onPlayFromSentence || onSeekToChapter

  // === 搜索：Ctrl+F 打开 ===
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault()
        searchOriginRef.current = usePlayerStore.getState().currentSentenceIndex
        setSearchOpen(true)
        safeTimeout(() => searchInputRef.current?.focus(), 50)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [safeTimeout])

  // === 搜索：输入防抖（250ms 内连续敲字不触发扫描） ===
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery), 250)
    return () => clearTimeout(timer)
  }, [searchQuery])

  // （搜索匹配 effect 依赖 atlas，放在索引选择器之后定义，避免 TDZ）

  // 正文是「当前章 + 虚拟窗口」渲染：跳转目标句可能还没进 DOM。
  // 返回 true=已精确定位；false=未渲染，顺带滚向目标前方最近的已渲染段逼出目标段。
  const locateAndScroll = useCallback((sentenceIdx: number) => {
    const container = document.querySelector('[data-content-cards]')
    if (!container) return false
    const target = container.querySelector(`[data-sentence-index="${sentenceIdx}"]`)
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return true
    }
    // 目标段还没进虚拟窗口：滚到其前方最近的已渲染段，让窗口继续往下展开
    const nearest =
      Array.from(container.querySelectorAll<HTMLElement>('[data-vblock-id]'))
        .reverse()
        .find((el) => {
          const start = Number(el.dataset.sentenceStart)
          return !Number.isNaN(start) && start <= sentenceIdx
        }) ?? null
    if (nearest) {
      const cRect = container.getBoundingClientRect()
      const bRect = nearest.getBoundingClientRect()
      const top = container.scrollTop + (bRect.top - cRect.top) - cRect.height * 0.25
      container.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
    }
    return false
  }, [])

  // 最多重试约 2s，等切章渲染 + 虚拟窗口把目标句带进 DOM 后精确居中
  const scrollToSentence = useCallback(
    (sentenceIdx: number) => {
      let attempts = 0
      const tryScroll = () => {
        if (locateAndScroll(sentenceIdx)) return
        attempts += 1
        if (attempts < 20) safeTimeout(tryScroll, 60)
      }
      safeTimeout(tryScroll, 120)
    },
    [locateAndScroll, safeTimeout]
  )

  // === 搜索：跳转到指定匹配 ===
  const goToMatch = useCallback(
    (matchIdx: number) => {
      if (searchMatches.length === 0) return
      const clamped = ((matchIdx % searchMatches.length) + searchMatches.length) % searchMatches.length
      setSearchCurrent(clamped)
      const sentenceIdx = searchMatches[clamped]
      // 移动播放头：目标在其他章时 activeChapter 由它派生自动切章，只定位不朗读
      seekOnly(sentenceIdx)
      scrollToSentence(sentenceIdx)
    },
    [searchMatches, seekOnly, scrollToSentence]
  )

  // === 搜索：返回搜索前的位置 ===
  const handleSearchReturn = useCallback(() => {
    const origin = searchOriginRef.current
    if (origin == null) return
    seekOnly(origin)
    scrollToSentence(origin)
    setSearchOpen(false)
    setSearchQuery('')
    searchOriginRef.current = null
  }, [seekOnly, scrollToSentence])

    // 换书时清空大纲缓存并取消全书任务（activeChapter 由句子索引派生，无需手动重置）
  // 录音收尾放在 handleToggleRecording 之后的同职责 effect 里（需要先定义收尾函数）
  const previousBookIdRef = useRef(currentBook?.id)
  useEffect(() => {
    setChapterRecords(new Map())
    setOutlineStates({})
    loadedKeysRef.current = new Set()
    // 换书时取消全书任务
    bookOutlineCancelRef.current = true
    bookOutlineRunningRef.current = false
    setBookOutlineJob(null)
    setAiPanelMounted(false)
    setAiPanelOpen(false)
    const changed = previousBookIdRef.current !== currentBook?.id
    previousBookIdRef.current = currentBook?.id
    if (!changed) return
    const stale = sessionRef.current
    setAnalysisBusy(false)
    setAnalysisError(undefined)
    setMemoryResult(null)
    setMemoryRetryBusy(false)
    useTranscriptStore.getState().setSession(null)
    if (stale) void finalizeRecordingRef.current({ session: stale })
  }, [currentBook?.id])

  // 读取当前转写引擎，用于面板展示与 Key 就绪提示
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const list = await window.api?.asrGetEngines()
      const activeId = await window.api?.asrGetActiveEngine()
      if (cancelled) return
      setAsrEngine(list?.find((engine) => engine.id === activeId) || null)
    })()
    return () => {
      cancelled = true
    }
  }, [aiPanelOpen, rightPanelTab])

  const loadSessionSummaries = useCallback(async (bookId: string) => {
    try {
      const list = await window.api.transcriptListSessions(bookId)
      if (currentBookIdRef.current === bookId) useTranscriptStore.getState().setSessions(list)
    } catch (error) {
      console.warn('[Transcript] 加载录音列表失败', error)
      showToast?.('error', '加载录音历史失败，请重试')
    }
  }, [showToast])

  const showToastRef = useRef(showToast)
  showToastRef.current = showToast
  /**
   * 上传队列：并发 2（勿把长录音的段同时打满）、段级重试 1 轮、429 全局冷却 8s。
   * 经验取自 youtube_tool_v2 云端 ASR 分片上传（8 路并发 / 429 冷却 / 退避上限），
   * 实时逐段上传的数据量更小，取更保守的一组值。
   */
  const asrQueueRef = useRef<AsrUploadQueue | null>(null)
  if (!asrQueueRef.current) {
    asrQueueRef.current = new AsrUploadQueue({
      concurrency: 2,
      maxAttempts: 2,
      cooldownMs: 8000,
      onEvent: (event) => {
        if (event.type === 'failed') {
          showToastRef.current?.(
            'error',
            `转写失败（第 ${event.attempts} 次尝试）：${event.error}`
          )
        } else if (event.type === 'cooldown') {
          showToastRef.current?.(
            'warning',
            `识别服务限流，剩余段将在 ${Math.max(1, Math.round((event.until - Date.now()) / 1000))}s 后继续`
          )
        }
      }
    })
  }

  /**
   * 段处理：bookId/sessionId/engineId 全部来自任务登记时的快照。
   * 迟到结果只更新原会话，当前已换书/换会话时只写盘不碰 UI。
   */
  const handleSegment = useCallback(
    async (
      recorded: {
        id: string
        blob: Blob
        startTime: number
        endTime: number
        shortSpeech?: boolean
        voicedMs?: number
        format?: 'wav' | 'webm'
      },
      bookId: string,
      sessionId: string,
      engineId: string
    ): Promise<void> => {
      const applyIfCurrent = (next: TranscriptSession) => {
        if (sessionRef.current?.id !== sessionId) return
        sessionRef.current = next
        if (currentBookIdRef.current !== bookId) return
        useTranscriptStore.getState().setSession(next)
      }
      let audio: ArrayBuffer
      const format = recorded.format === 'webm' ? 'webm' : 'wav'
      try {
        audio = await recorded.blob.arrayBuffer()
        const { audioRef } = await window.api.transcriptSaveAudio(
          bookId,
          sessionId,
          recorded.id,
          audio,
          format
        )
        const nav = navLogRef.current.resolveAt(recorded.startTime)
        const draft: TranscriptSegment = {
          id: recorded.id,
          audioRef,
          timeRange: [recorded.startTime, recorded.endTime],
          chapterIndex: nav?.chapterIndex,
          chapterRef: nav?.chapterKey,
          chapterTitle: nav?.title,
          rawText: '',
          status: 'transcribing',
          ...(recorded.shortSpeech ? { shortSpeech: true } : {})
        }
        const next = await window.api.transcriptAppendSegment(bookId, sessionId, draft)
        applyIfCurrent(next)
        bumpDiagnostics({
          keptSegments: 1,
          voicedMsTotal: recorded.voicedMs || 0,
          audioBytesTotal: recorded.blob.size
        })
      } catch (error) {
        showToastRef.current?.(
          'error',
          `转写段落盘失败：${error instanceof Error ? error.message : String(error)}`
        )
        return
      }
      const queue = asrQueueRef.current
      if (!queue) return
      await queue.enqueue(recorded.id, async (attempt) => {
        bumpDiagnostics({ uploadAttempts: 1 })
        const meta = { bookId, sessionId, segmentId: recorded.id, attempt }
        let result = await window.api.asrTranscribe(audio, format, engineId, meta)
        // PCM 采集已经是 16k wav；只有历史 webm 段才需要转码兜底
        if (
          format === 'webm' &&
          !result.success &&
          attempt === 1 &&
          needsWavFallback(result.error)
        ) {
          try {
            const wav = await blobToWav16k(recorded.blob)
            const fallback = await window.api.asrTranscribe(wav, 'wav', engineId, meta)
            result = fallback.success
              ? fallback
              : { ...fallback, error: fallback.error || result.error }
          } catch (convertError) {
            console.warn('[Transcript] webm→wav 兜底失败', convertError)
          }
        }
        if (!result.success) {
          // 最后一次仍失败才算失败，前面算重试
          bumpDiagnostics(attempt >= 2 ? { uploadFailures: 1 } : { retriedUploads: 1 })
        } else if (!(result.text || '').trim()) {
          bumpDiagnostics({ emptyTextSegments: 1 })
        }
        const patch: Partial<TranscriptSegment> = result.success
          ? { rawText: result.text || '', status: 'transcribed', error: undefined }
          : { status: 'failed', error: result.error || '转写失败' }
        try {
          const next = await window.api.transcriptUpdateSegment(
            bookId,
            sessionId,
            recorded.id,
            patch
          )
          applyIfCurrent(next)
        } catch (writeError) {
          return {
            success: false,
            error: `写入转写结果失败：${writeError instanceof Error ? writeError.message : String(writeError)}`
          }
        }
        return { success: result.success, error: result.error }
      })
      // 队列空了就落盘一次计数（长录音中途也能看到诊断，不必等停录）
      if (queue.pending === 0) void flushDiagnostics({ bookId, sessionId })
    },
    [bumpDiagnostics, flushDiagnostics]
  )

  const recorder = useRecorder({
    onSegment: (segment) => {
      const session = sessionRef.current
      if (!session) return
      const task = {
        bookId: session.bookId,
        sessionId: session.id,
        segmentId: segment.id,
        settled: false,
        promise: Promise.resolve()
      }
      task.promise = handleSegment(segment, session.bookId, session.id, session.engineId)
      pendingSegmentsRef.current.push(task)
      void task.promise.finally(() => {
        task.settled = true
      })
    },
    onError: (error) => showToast?.('error', error.message),
    onDiagnostic: (event) => {
      if (event.type === 'speech-start') bumpDiagnostics({ detectedSpeechStarts: 1 })
      else bumpDiagnostics({ droppedShortSegments: 1, voicedMsTotal: event.voicedMs || 0 })
    }
  })

  // 录音/分析期间通知主进程暂停后台做梦；卸载时复位，避免永久 busy
  useEffect(() => {
    const setBusy = (busy: boolean): void => {
      window.api?.memoryDreamSetBusy?.(busy)
    }
    setBusy(
      recorder.isRecording || recorder.isStarting || analysisBusy || wrapUpPhase !== 'idle'
    )
    return () => setBusy(false)
  }, [analysisBusy, recorder.isRecording, recorder.isStarting, wrapUpPhase])

  /** 等该会话的全部段转写（含停录尾段）落地；尾段可能在 stop 返回后才登记，故循环等待 */
  const settleTranscriptTasks = useCallback(async (bookId: string, sessionId: string) => {
    for (let guard = 0; guard < 120; guard++) {
      const pending = pendingSegmentsRef.current.filter(
        (task) => !task.settled && task.bookId === bookId && task.sessionId === sessionId
      )
      if (pending.length === 0) break
      await Promise.allSettled(pending.map((task) => task.promise))
    }
    pendingSegmentsRef.current = pendingSegmentsRef.current.filter((task) => !task.settled)
  }, [])

  const startAnalysis = useCallback(
    async (
      bookId: string,
      sessionId: string,
      options?: {
        memoryConsolidation?: 'auto' | 'skip' | 'force' | 'retry'
        expectedMemoryInputFingerprint?: string
      }
    ) => {
      setAnalysisBusy(true)
      setAnalysisError(undefined)
      // 新一轮分析开始即清掉上一次整合提示，避免旧结果被误读成当前结果
      setMemoryResult(null)
      try {
        const result = await window.api.transcriptRunAnalysis(bookId, sessionId, options)
        if (result.status === 'failed') {
          setAnalysisBusy(false)
          setAnalysisError(result.error)
          showToast?.('error', result.error || '分析启动失败')
        }
      } catch (error) {
        setAnalysisBusy(false)
        const message = error instanceof Error ? error.message : String(error)
        setAnalysisError(message)
        showToast?.('error', `分析启动失败：${message}`)
      }
    },
    [showToast]
  )

  /**
   * 统一收尾入口：停录 / 换书 / 切听书 / 离开阅读都走这里。
   * 顺序：停录接收尾段 → 等该会话转写归零 → 保存 endTime/navLog → （可选）自动分析。
   */
  const finalizeRecording = useCallback(
    async (options: { session?: TranscriptSession } = {}) => {
      const session = options.session ?? sessionRef.current
      if (!session) {
        if (recorder.isRecording) await recorder.stop()
        return
      }
      setWrapUpPhase('stopping')
      try {
        if (recorder.isRecording) await recorder.stop()
        setWrapUpPhase('waiting_transcript')
        await settleTranscriptTasks(session.bookId, session.id)
        await flushDiagnostics({ bookId: session.bookId, sessionId: session.id })
        try {
          const next = await window.api.transcriptUpdateSession(session.bookId, session.id, {
            endTime: Date.now(),
            navLog: navLogRef.current.list()
          })
          if (sessionRef.current?.id === session.id && currentBookIdRef.current === session.bookId) {
            sessionRef.current = next
            useTranscriptStore.getState().setSession(next)
          }
          void loadSessionSummaries(session.bookId)
        } catch (error) {
          showToast?.(
            'error',
            `保存转写会话失败：${error instanceof Error ? error.message : String(error)}`
          )
        }
      } finally {
        setWrapUpPhase('idle')
        // 收尾期间用户可能已在新书开录：只清自己这一条
        if (sessionRef.current?.id === session.id) sessionRef.current = null
      }
    },
    [flushDiagnostics, loadSessionSummaries, recorder, settleTranscriptTasks, showToast]
  )

  finalizeRecordingRef.current = finalizeRecording

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      const bookId = currentBook?.id || useTranscriptStore.getState().session?.bookId
      if (!bookId) return
      try {
        const session = await window.api.transcriptGetSession(bookId, sessionId)
        if (currentBookIdRef.current !== bookId) return
        if (!session) {
          showToast?.('error', '该录音不存在或已损坏')
          return
        }
        useTranscriptStore.getState().openViewSession(session)
      } catch (error) {
        showToast?.(
          'error',
          `打开录音失败：${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
    [currentBook, showToast]
  )

  // 打开转写侧栏时刷新本书录音列表（历史回听入口）
  useEffect(() => {
    if (rightPanelTab !== 'transcript' || !currentBook?.id) return
    void loadSessionSummaries(currentBook.id)
  }, [currentBook?.id, loadSessionSummaries, rightPanelTab])

  /** 失败段重转：音频已被清理时明确提示，不静默失败 */
  const handleRetrySegment = useCallback(
    async (segmentId: string) => {
      const session = useTranscriptStore.getState().getDisplayedSession()
      const bookId = session?.bookId
      if (!session || !bookId) return
      if (recorder.isRecording || analysisBusy || wrapUpPhase !== 'idle') {
        showToast?.('warning', '请先停止录音再重转')
        return
      }
      // D8：重转只更新识别稿，人工稿永远保留；先明确告知，避免用户以为改稿会被换掉
      if (session.segments.find((item) => item.id === segmentId)?.editedText?.trim()) {
        showToast?.('info', '这段已有人工改稿：重转只更新识别稿，不会覆盖你的修改')
      }
      try {
        const audio = await window.api.transcriptGetAudio(bookId, session.id, segmentId)
        if (!audio) {
          showToast?.('warning', '该段音频已清理，无法重转')
          return
        }
        let result = await window.api.asrTranscribe(audio, 'webm', session.engineId)
        if (!result.success) {
          try {
            const wav = await blobToWav16k(new Blob([audio], { type: 'audio/webm' }))
            const fallback = await window.api.asrTranscribe(wav, 'wav', session.engineId)
            if (fallback.success) result = fallback
            else result = { ...fallback, error: fallback.error || result.error }
          } catch (convertError) {
            console.warn('[Transcript] 重转 wav 兜底失败', convertError)
          }
        }
        const patch: Partial<TranscriptSegment> = result.success
          ? { rawText: result.text || '', status: 'transcribed', error: undefined }
          : { status: 'failed', error: result.error || '重转失败' }
        const next = await window.api.transcriptUpdateSegment(bookId, session.id, segmentId, patch)
        const state = useTranscriptStore.getState()
        if (state.viewSession?.id === session.id) state.openViewSession(next)
        else if (state.session?.id === session.id) state.setSession(next)
        if (!result.success) showToast?.('error', `重转失败：${result.error || '未知错误'}`)
      } catch (error) {
        showToast?.(
          'error',
          `重转失败：${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
    [analysisBusy, recorder.isRecording, showToast, wrapUpPhase]
  )

  /**
   * 人工改稿：只写 editedText/editedAt。路由到发起编辑时的会话，
   * 历史会话写回 viewSession，活动会话同步 sessionRef，绝不写错会话。
   */
  const handleSaveSegmentText = useCallback(
    async (
      target: { bookId: string; sessionId: string; segmentId: string },
      text: string | null
    ): Promise<boolean> => {
      if (recorder.isRecording || recorder.isStarting || wrapUpPhase !== 'idle') {
        showToast?.('warning', '录音或收尾中不能编辑转写，请先停止录音')
        return false
      }
      try {
        const next = await window.api.transcriptUpdateSegmentText(
          target.bookId,
          target.sessionId,
          target.segmentId,
          text
        )
        const state = useTranscriptStore.getState()
        if (state.viewSession?.id === next.id) {
          state.openViewSession(next)
        } else if (state.session?.id === next.id) {
          sessionRef.current = next
          state.setSession(next)
        }
        return true
      } catch (error) {
        showToast?.(
          'error',
          `保存人工改稿失败：${error instanceof Error ? error.message : String(error)}`
        )
        return false
      }
    },
    [recorder.isRecording, recorder.isStarting, showToast, wrapUpPhase]
  )

  const readerMode = useBookStore((state) => state.readerMode)
  // 切听书 / 离开 AI 阅读：先收尾录音，迟到结果只写原会话
  useEffect(() => {
    if (readerMode === 'ai-reading') return
    const session = sessionRef.current
    if (!session) return
    void finalizeRecordingRef.current({ session })
  }, [readerMode])

  // 卸载离开阅读：不能 await，但仍尽力保存会话尾段元数据（麦克风由 useRecorder cleanup 释放）
  useEffect(() => {
    return () => {
      const session = sessionRef.current
      if (!session) return
      void finalizeRecordingRef.current({ session })
    }
  }, [])

  // 关闭窗口/隐藏到托盘：先停录音并释放麦克风
  useEffect(() => {
    const unsubscribe = window.api.onWindowWillHide(() => {
      const session = sessionRef.current
      if (!session) return
      void finalizeRecordingRef.current({ session })
    })
    return unsubscribe
  }, [])

  const handleToggleRecording = useCallback(async () => {
    if (wrapUpPhase !== 'idle' || analysisBusy || memoryRetryBusy || recorder.isStarting) return
    if (recorder.isRecording) {
      // 停录只保存：分析与记忆整合由用户显式发起（默认不花模型调用）
      await finalizeRecording()
      return
    }

    if (!currentBook) return
    if (currentBook.ephemeral) {
      showToast?.('warning', '临时文本不支持朗读记录，请先加入书架')
      return
    }
    // 录音会拾取外放声音：开始前暂停 TTS，停录后由用户主动恢复
    onPause?.()
    stopTranscriptAudio()
    pendingSegmentsRef.current = pendingSegmentsRef.current.filter((task) => !task.settled)
    sessionRef.current = null
    setAiPanelMounted(true)
    setAiPanelOpen(true)
    setRightPanelTab('transcript')
    try {
      let session: TranscriptSession | null = sessionRef.current
      if (!session) {
        const engines = await window.api.asrGetEngines()
        const activeId = await window.api.asrGetActiveEngine()
        const engine = engines?.find((item) => item.id === activeId)
        // 本地引擎不需要 Key；云端仍要求 Key，两者都在设置页修
        const ready = Boolean(
          engine && (engine.type === 'local_sherpa' || engine.apiKey?.trim())
        )
        if (!ready) {
          showToast?.(
            'warning',
            engine?.type === 'local_sherpa'
              ? '本地转写引擎缺少模型目录，请到「设置 → 模型 → 语音识别」检查'
              : '请先在「设置 → 模型 → 语音识别」填写 API Key'
          )
          return
        }
        const bookChapters = currentBook.chapters
        const chapterIndex = findChapterIndex(bookChapters, currentSentenceIndex)
        const chapter = bookChapters[chapterIndex]
        session = await window.api.transcriptCreateSession(
          currentBook.id,
          chapter ? chapterKey(chapter, chapterIndex) : '',
          activeId,
          {
            bookContentHash: currentBook.structureMeta?.contentHash,
            chapterIndex,
            chapterTitle: chapter
              ? chapterDisplayTitle(chapter, `第${chapterIndex + 1}章`)
              : '',
            startIndex: chapter?.startIndex ?? 0
          }
        )
        sessionRef.current = session as TranscriptSession | null
        useTranscriptStore.getState().setSession(session)
      }
      sessionStartRef.current = performance.now()
      navLogRef.current.reset()
      const bookChapters = currentBook.chapters
      const chapterIndex = findChapterIndex(bookChapters, currentSentenceIndex)
      const chapter = bookChapters[chapterIndex]
      if (chapter) {
        navLogRef.current.record({
          chapterKey: chapterKey(chapter, chapterIndex),
          chapterIndex,
          title: chapterDisplayTitle(chapter, `第${chapterIndex + 1}章`),
          startIndex: chapter.startIndex,
          ts: 0
        })
      }
      await recorder.start()
    } catch (error) {
      showToast?.(
        'error',
        `开始录音失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }, [
    currentBook,
    currentSentenceIndex,
    finalizeRecording,
    onPause,
    recorder,
    showToast,
    wrapUpPhase,
    analysisBusy,
    memoryRetryBusy,
    stopTranscriptAudio
  ])

  // 录音期间记录章节导航时间线（停录时随会话落盘）
  useEffect(() => {
    if (!recorder.isRecording || !currentBook || sessionRef.current?.bookId !== currentBook.id) return
    const bookChapters = currentBook.chapters
    const chapterIndex = findChapterIndex(bookChapters, currentSentenceIndex)
    const chapter = bookChapters[chapterIndex]
    if (!chapter) return
    navLogRef.current.record({
      chapterKey: chapterKey(chapter, chapterIndex),
      chapterIndex,
      title: chapterDisplayTitle(chapter, `第${chapterIndex + 1}章`),
      startIndex: chapter.startIndex,
      ts: Math.max(0, performance.now() - sessionStartRef.current)
    })
  }, [recorder.isRecording, currentSentenceIndex, currentBook])

  // 全局快捷键由 App 统一收键，阅读页消费 toggle 请求。
  // 本组件离开阅读页只是隐藏不卸载，所以必须在这里挡：只有「AI 阅读 + 窗口可见 + 前台」才开麦，
  // 否则在书架/听书/后台按快捷键会静默打开麦克风。停录不受限制。
  const toggleRequestId = useTranscriptStore((state) => state.toggleRequestId)
  const handledToggleRef = useRef(0)
  useEffect(() => {
    if (toggleRequestId === handledToggleRef.current) return
    handledToggleRef.current = toggleRequestId
    const decision = decideRecordingShortcut({
      isRecording: recorder.isRecording,
      readerMode,
      visible: typeof document === 'undefined' || document.visibilityState === 'visible',
      focused: typeof document === 'undefined' || document.hasFocus()
    })
    if (!decision.allow) {
      if (decision.reason) showToast?.('warning', decision.reason)
      return
    }
    void handleToggleRecording()
  }, [toggleRequestId, handleToggleRecording, readerMode, recorder.isRecording, showToast])

  // 录音状态镜像到全局 store：标题栏常驻「录音中」，不依赖 AI 面板是否展开
  const setRecordingFlag = useTranscriptStore((state) => state.setRecording)
  useEffect(() => {
    setRecordingFlag(recorder.isRecording)
  }, [recorder.isRecording, setRecordingFlag])

  const handleJumpToSentence = useCallback(
    (sentenceIndex: number) => {
      const displayed = useTranscriptStore.getState().getDisplayedSession()
      const book = currentBook
      if (!book || displayed?.bookId !== book.id) return
      const segment = displayed.segments.find((item) => item.anchor && item.anchor !== 'pending' && item.anchor.sentenceIndex === sentenceIndex)
      const anchor = segment?.anchor
      const versionChanged = displayed.bookContentHash && book.structureMeta?.contentHash &&
        displayed.bookContentHash !== book.structureMeta.contentHash
      if (anchor && anchor !== 'pending' && (
        versionChanged || !book.sentences[sentenceIndex]?.includes(anchor.quote || anchor.content)
      )) {
        const chapterIndex = resolveTranscriptChapter(book, {
          bookId: displayed.bookId,
          chapterKey: anchor.chapterKey,
          chapterTitle: segment?.chapterTitle
        })
        if (chapterIndex >= 0) onSeekToSentence?.(book.chapters[chapterIndex].startIndex)
        showToast?.('warning', chapterIndex >= 0 ? '正文已变化，已定位到来源章' : '正文已变化，原句与来源章暂时无法核实')
        return
      }
      setActiveTranscriptSentence(sentenceIndex)
      onSeekToSentence?.(sentenceIndex)
    },
    [currentBook, onSeekToSentence, showToast]
  )

  useEffect(() => {
    /**
     * 进度/结果按 sessionId 路由：历史会话整理要写回 viewSession，
     * 活动录音会话走 setSession + sessionRef；两者都不匹配时忽略（迟到的旧会话）。
     */
    const cleanup = window.api?.onTranscriptAnalysisProgress((progress) => {
      const state = useTranscriptStore.getState()
      if (progress.sessionId !== state.session?.id && progress.sessionId !== state.viewSession?.id) {
        return
      }
      if (progress.session) applySessionSnapshot(progress.session)
      if (progress.status === 'running') {
        setAnalysisBusy(true)
        setAnalysisError(undefined)
        return
      }
      setAnalysisBusy(false)
      if (progress.status === 'done') {
        setAnalysisError(progress.session?.analysis?.error)
        // 历史列表的「已整理/已清空」依赖 listSessions，完成后刷新一次
        if (progress.session) void loadSessionSummaries(progress.session.bookId)
      } else {
        setAnalysisError(progress.error)
        if (progress.error) showToast?.('error', `整理未完成：${progress.error}`)
      }
    })
    const cleanupMemory = window.api?.onTranscriptMemoryResult((result) => {
      const state = useTranscriptStore.getState()
      const isView = state.viewSession?.id === result.sessionId
      const isActive = state.session?.id === result.sessionId
      if (!isView && !isActive) return
      setMemoryResult(result)
      setMemoryRetryBusy(false)
      setMemoryRefreshToken((value) => value + 1)
      if (result.status === 'failed' || result.status === 'partial') {
        showToast?.('warning', `记忆未全部更新：${result.error || '请查看转写台详情'}`)
      }
    })
    return () => {
      cleanup?.()
      cleanupMemory?.()
    }
  }, [applySessionSnapshot, loadSessionSummaries, showToast])

  const handleRunAnalysis = useCallback(
    async (options?: { skipMemory?: boolean }) => {
      const session = useTranscriptStore.getState().getDisplayedSession()
      if (!session) return
      const bookId = currentBook?.id || session.bookId
      if (wrapUpPhase !== 'idle' || analysisBusy || memoryRetryBusy) {
        showToast?.('warning', '正在收尾本次录音，请稍候')
        return
      }
      if (recorder.isRecording) {
        showToast?.('warning', '请先停止录音再整理')
        return
      }
      // 记忆开启时默认 auto（幂等整合）；用户勾"只整理不更新记忆"才 skip
      const mode: 'auto' | 'skip' = memoryEnabled && !options?.skipMemory ? 'auto' : 'skip'
      await startAnalysis(bookId, session.id, { memoryConsolidation: mode })
    },
    [
      analysisBusy,
      currentBook,
      memoryEnabled,
      memoryRetryBusy,
      recorder.isRecording,
      showToast,
      startAnalysis,
      wrapUpPhase
    ]
  )

  /** 记忆引文来自口述，只定位可核实的来源章。 */
  const handleOpenTextEvidence = useCallback(
    (evidence: {
      bookId: string
      chapterKey?: string
      chapterTitle?: string
    }) => {
      const book = currentBook
      if (!book) return
      if (recorder.isRecording || recorder.isStarting || analysisBusy || wrapUpPhase !== 'idle') {
        showToast?.('warning', '录音或分析中不能跳转证据，请先停录')
        return
      }
      const isCurrent = evidence.bookId === book.id
      if (isCurrent) {
        const chapterIndex = resolveTranscriptChapter(book, evidence)
        if (chapterIndex >= 0) {
          onSeekToSentence?.(book.chapters[chapterIndex].startIndex)
          showToast?.('info', '已打开来源章，口述引文可在录音原段核对')
          return
        }
        showToast?.('warning', '原文已变，找不到对应章')
        return
      }
      if (onOpenBookAtById) {
        void onOpenBookAtById(evidence.bookId, evidence)
        return
      }
      showToast?.('warning', '无法直接从记忆打开其它书')
    },
    [
      analysisBusy,
      currentBook,
      onOpenBookAtById,
      onSeekToSentence,
      recorder.isRecording,
      recorder.isStarting,
      showToast,
      wrapUpPhase
    ]
  )

  /** 口述证据：打开对应历史会话（不影响活动录音），并请求聚焦该段 */
  const handleOpenOralEvidence = useCallback(
    async (evidence: { bookId: string; sessionId: string; segmentIds: string[] }) => {
      if (recorder.isRecording || recorder.isStarting || analysisBusy || wrapUpPhase !== 'idle') {
        showToast?.('warning', '录音或分析中不能回听证据，请先停录')
        return
      }
      const segmentId = evidence.segmentIds[0]
      if (!segmentId) return
      useTranscriptStore.getState().requestPendingEvidence({ ...evidence, segmentId })
      if (evidence.bookId !== currentBook?.id) {
        const opened = await onOpenBookAtById?.(evidence.bookId, {})
        if (!opened) {
          useTranscriptStore.getState().clearPendingEvidence()
          showToast?.('warning', '来源书不存在，无法回听')
        }
      }
    },
    [analysisBusy, currentBook?.id, onOpenBookAtById, recorder.isRecording, recorder.isStarting, showToast, wrapUpPhase]
  )

  useEffect(() => {
    if (!pendingEvidence || pendingEvidence.bookId !== currentBook?.id) return
    let cancelled = false
    void (async () => {
      try {
        const session = await window.api.transcriptGetSession(pendingEvidence.bookId, pendingEvidence.sessionId)
        if (cancelled) return
        if (!session || !session.segments.some((segment) => segment.id === pendingEvidence.segmentId)) {
          showToast?.('warning', '来源转写或原段已删除，无法回听')
          return
        }
        const state = useTranscriptStore.getState()
        state.openViewSession(session)
        state.requestEvidenceFocus(session.id, pendingEvidence.segmentId)
        setAiPanelMounted(true)
        setAiPanelOpen(true)
        setRightPanelTab('transcript')
      } catch (error) {
        if (!cancelled) showToast?.('error', `打开录音会话失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        if (!cancelled) useTranscriptStore.getState().clearPendingEvidence()
      }
    })()
    return () => { cancelled = true }
  }, [currentBook?.id, pendingEvidence, showToast])

  const handlePlaySegment = useCallback(async (segmentId: string) => {
    const session = useTranscriptStore.getState().getDisplayedSession()
    if (!session || recorder.isRecording || wrapUpPhase !== 'idle') return
    const wasPlaying = playingSegmentId === segmentId
    stopTranscriptAudio()
    if (wasPlaying) return
    const request = audioRequestRef.current
    try {
      const bytes = await window.api.transcriptGetAudio(session.bookId, session.id, segmentId)
      if (request !== audioRequestRef.current) return
      if (!bytes) {
        showToast?.('warning', '该段音频已清理，无法回听')
        return
      }
      const audio = new Audio()
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]))
      audio.src = url
      transcriptAudioRef.current = { audio, url }
      audio.onended = stopTranscriptAudio
      audio.onerror = () => {
        stopTranscriptAudio()
        showToast?.('error', '录音无法播放，音频可能已损坏')
      }
      setPlayingSegmentId(segmentId)
      await audio.play()
    } catch (error) {
      if (request !== audioRequestRef.current) return
      stopTranscriptAudio()
      showToast?.('error', `回听失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [playingSegmentId, recorder.isRecording, showToast, stopTranscriptAudio, wrapUpPhase])

  const handleRetryMemory = useCallback(async () => {
    const session = useTranscriptStore.getState().session
    const bookId = currentBook?.id || session?.bookId
    if (!session || !bookId || memoryRetryBusy || analysisBusy || recorder.isRecording) return
    setMemoryRetryBusy(true)
    try {
      const result = await window.api.transcriptRunAnalysis(bookId, session.id, {
        memoryConsolidation: 'retry',
        expectedMemoryInputFingerprint: memoryResult?.inputFingerprint
      })
      if (result.status === 'failed') {
        setMemoryRetryBusy(false)
        showToast?.('warning', result.error || '补记忆未能启动')
      }
    } catch (error) {
      setMemoryRetryBusy(false)
      showToast?.('error', `补记忆失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [analysisBusy, currentBook, memoryResult?.inputFingerprint, memoryRetryBusy, recorder.isRecording, showToast])

  const handleCancelAnalysis = useCallback(() => {
    // 历史会话也可能在整理：取消要打给正在整理的那一场
    const session = useTranscriptStore.getState().getDisplayedSession()
    if (!session) return
    void window.api.transcriptCancelAnalysis(session.bookId, session.id)
  }, [])

  const handlePushFinding = useCallback(
    async (findingId: string) => {
      const session = useTranscriptStore.getState().getDisplayedSession()
      if (!session || !currentBook) return
      const bookmark = await window.api.transcriptBuildFindingBookmark(
        session.bookId,
        session.id,
        findingId
      )
      if (!bookmark) {
        showToast?.('warning', '该发现暂时无法定位到书中位置，不能存为笔记')
        return
      }
      const result = await useBookmarkStore.getState().addNote(bookmark)
      if (result === 'failed') {
        showToast?.('error', '存笔记失败，请重试')
        return
      }
      if (result === 'duplicate') showToast?.('info', '这条发现已经存过笔记了')
      else showToast?.('success', '已存为笔记，可在书签页查看')
      // 把 bookmarkId 落到 finding 上：重开面板后按钮不会退回「存为笔记」
      try {
        const next = await window.api.transcriptFindingPushed(
          session.bookId,
          session.id,
          findingId,
          bookmark.id
        )
        applySessionSnapshot(next)
      } catch (error) {
        showToast?.(
          'warning',
          `已存笔记，但状态记录失败：${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
    [applySessionSnapshot, currentBook, showToast]
  )

  /** 结果区关闭/重开、删除单条、清空、恢复已删条目：全部落盘后回写展示会话 */
  const mutateAnalysis = useCallback(
    async (
      action: (session: TranscriptSession) => Promise<TranscriptSession>,
      failureLabel: string
    ): Promise<void> => {
      const session = useTranscriptStore.getState().getDisplayedSession()
      if (!session) return
      try {
        applySessionSnapshot(await action(session))
      } catch (error) {
        showToast?.(
          'error',
          `${failureLabel}：${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
    [applySessionSnapshot, showToast]
  )

  const handleDismissAnalysis = useCallback(
    (dismissed: boolean) => {
      void mutateAnalysis(
        (session) =>
          window.api.transcriptAnalysisDismiss(session.bookId, session.id, dismissed),
        '更新结果区状态失败'
      )
    },
    [mutateAnalysis]
  )

  const handleDeleteFinding = useCallback(
    (findingId: string) => {
      void mutateAnalysis(
        (session) => window.api.transcriptFindingDelete(session.bookId, session.id, findingId),
        '删除整理结果失败'
      )
    },
    [mutateAnalysis]
  )

  const handleClearAnalysis = useCallback(() => {
    void mutateAnalysis(
      (session) => window.api.transcriptAnalysisClear(session.bookId, session.id),
      '清空整理结果失败'
    )
  }, [mutateAnalysis])

  const handleRestoreRemovedFindings = useCallback(() => {
    void mutateAnalysis(
      (session) => window.api.transcriptAnalysisRestoreFindings(session.bookId, session.id),
      '恢复已删条目失败'
    )
  }, [mutateAnalysis])

  /** 问这次口述：组装材料 → 确认范围 → 交接给下一次发送 */
  const handleAskTranscript = useCallback(() => {
    const session = useTranscriptStore.getState().getDisplayedSession()
    if (!session) return
    if (recorder.isRecording || analysisBusy) {
      showToast?.('warning', '录音或整理中不能提问，请先停录')
      return
    }
    const context = buildTranscriptAskContext(session)
    if (!context) {
      showToast?.('warning', '这次录音还没有可用的转写文本')
      return
    }
    setAskConfirm({ transcriptContext: context })
  }, [analysisBusy, recorder.isRecording, showToast])

  /** 问这些记忆：按面板范围（本书 / 不分书的全局）组装 */
  const handleAskMemory = useCallback(
    async (scope: 'book' | 'global', claimIds?: string[]) => {
      const bookId = currentBook?.id
      if (scope === 'book' && !bookId) {
        showToast?.('warning', '还没有打开书，只能问全局记忆')
        return
      }
      try {
        const result = await window.api.transcriptMemoryGet(scope === 'book' ? bookId! : null)
        if (!result.success) {
          showToast?.('error', `读取记忆失败：${result.error || '未知错误'}`)
          return
        }
        const context = buildMemoryAskContext(
          result.file.claims,
          scope,
          claimIds?.length ? { claimIds } : {}
        )
        if (!context) {
          showToast?.('warning', '这一范围还没有可用记忆')
          return
        }
        setAskConfirm({ memoryContext: context })
      } catch (error) {
        showToast?.(
          'error',
          `读取记忆失败：${error instanceof Error ? error.message : String(error)}`
        )
      }
    },
    [currentBook?.id, showToast]
  )

  const askConfirmDescription = askConfirm?.transcriptContext
    ? `将把这次口述的 ${askConfirm.transcriptContext.segments.length} 段${
        askConfirm.transcriptContext.omitted
          ? `（另省略 ${askConfirm.transcriptContext.omitted.segments} 段）`
          : ''
      }和你的问题一起发送给当前对话模型；回答里用 [T1]… 标注出处。`
    : askConfirm?.memoryContext
      ? `将把${
          askConfirm.memoryContext.scope === 'book' ? '本书记忆' : '跨书记忆'
        }的 ${askConfirm.memoryContext.claims.length} 条${
          askConfirm.memoryContext.omitted
            ? `（另省略 ${askConfirm.memoryContext.omitted} 条）`
            : ''
        }和你的问题一起发送给当前对话模型；回答里用 [K1]… 标注出处。`
      : ''

  /** 回答里的 [T]/[K] 回跳：口述段复用证据回听链路，记忆定位到条目 */
  const memoryFocusSeqRef = useRef(0)
  const [memoryFocusRequest, setMemoryFocusRequest] = useState<{
    claimId: string
    scope: 'book' | 'global'
    requestId: number
  } | null>(null)
  const handleNavigateAsk = useCallback(
    (kind: 'transcript' | 'memory', index: number, summary: AiAskContextSummary) => {
      if (kind === 'memory') {
        setAiPanelMounted(true)
        setAiPanelOpen(true)
        setRightPanelTab('memory')
        const ref =
          index > 0
            ? summary.memoryRefs?.find((item) => item.index === index)
            : summary.memoryRefs?.[0]
        if (!ref) {
          showToast?.('warning', '这条记忆的出处信息缺失')
          return
        }
        if (summary.memoryScope === 'wiki') {
          showToast?.('info', 'LLM Wiki 的记忆还没接入，已打开跨书记忆')
        }
        memoryFocusSeqRef.current += 1
        setMemoryFocusRequest({
          claimId: ref.claimId,
          scope: summary.memoryScope === 'book' ? 'book' : 'global',
          requestId: memoryFocusSeqRef.current
        })
        return
      }
      const bookId = summary.bookId || currentBook?.id
      const ref =
        index > 0
          ? summary.transcriptRefs?.find((item) => item.index === index)
          : summary.transcriptRefs?.[0]
      if (!bookId || !summary.sessionId || !ref) {
        showToast?.('warning', '这场录音的出处信息缺失，无法回跳')
        return
      }
      void handleOpenOralEvidence({
        bookId,
        sessionId: summary.sessionId,
        segmentIds: [ref.segmentId]
      })
    },
    [currentBook?.id, handleOpenOralEvidence, showToast]
  )

  const handleDeepDive = useCallback((findingId: string) => {
    const session = useTranscriptStore.getState().getDisplayedSession()
    const finding = session?.analysis?.findings.find((item) => item.id === findingId)
    if (!finding) return
    const anchorQuote = finding.anchor?.quote || finding.anchor?.content
    // 没有书文句位时用口述出处原文，保证「只有口述证据也能深挖」
    const oralQuote =
      !anchorQuote && finding.oralSource && session
        ? session.segments
            .filter((segment) => finding.oralSource?.segmentIds.includes(segment.id))
            .map((segment) => resolveSegmentText(segment))
            .filter(Boolean)
            .join(' ')
        : ''
    const quote = anchorQuote || oralQuote
    if (quote) useAiStore.getState().addQuote(quote)
    useAiStore
      .getState()
      .requestDraft(
        `请结合原文${quote ? `「${quote}」` : ''}，深入解释这条发现：${finding.text}`
      )
    setRightPanelTab('chat')
  }, [])

  const handleExport = useCallback(async () => {
    const session = useTranscriptStore.getState().getDisplayedSession()
    if (!session || !currentBook) return
    setExporting(true)
    try {
      const ok = await window.api.transcriptExportMarkdown(
        session.bookId,
        session.id,
        currentBook.title
      )
      if (ok) showToast?.('success', '朗读记录已导出')
    } catch (error) {
      showToast?.('error', `导出失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setExporting(false)
    }
  }, [currentBook, showToast])

  const rawChapter = structure[activeChapter]
  // 当前章才生成段落块，其它章保持空骨架
  const chapter = useMemo(() => {
    if (!rawChapter || !currentBook) return rawChapter
    if (rawChapter.blocks.length > 0) return rawChapter
    const gIdx =
      fullStructure.findIndex((c) => c.sentenceRange[0] === rawChapter.sentenceRange[0]) >= 0
        ? fullStructure.findIndex((c) => c.sentenceRange[0] === rawChapter.sentenceRange[0])
        : activeChapter
    return ensureChapterBlocks(rawChapter, sentences, currentBook.id, gIdx)
  }, [rawChapter, currentBook, sentences, fullStructure, activeChapter])
  const rangeStart = chapter?.sentenceRange[0] ?? 0
  const rangeEnd = chapter?.sentenceRange[1] ?? rangeStart
  // 章节标题/范围统一以 structure 为准（与正文同源），消除 structure/chapters 下标错配。
  // chapters 里同 startIndex 的项只用来补 customTitle（用户改名后 structure 也会同步更新）。
  const matchedPersisted = currentBook?.chapters.find(
    (c) => c.startIndex === rangeStart
  )
  const chapterIdentity = {
    title: chapter?.title || matchedPersisted?.title || currentBook?.title || '正文',
    customTitle: matchedPersisted?.customTitle,
    originalTitle: matchedPersisted?.originalTitle,
    startIndex: rangeStart,
    sentenceCount: rangeEnd - rangeStart
  }
  // 大纲缓存 key 用全局章节下标（在未过滤的 fullStructure 中的位置），
  // 保证预选范围变化时同一章的缓存仍命中，不因过滤后下标位移而失效。
  const globalChapterIndex = useMemo(
    () => fullStructure.findIndex((c) => c.sentenceRange[0] === rangeStart),
    [fullStructure, rangeStart]
  )
  const stableIndex = globalChapterIndex >= 0 ? globalChapterIndex : activeChapter
  const activeChapterKey = chapterKey(chapterIdentity, stableIndex)
  const chapterTitle = chapterDisplayTitle(chapterIdentity)
  const request = useMemo(() => {
    if (!currentBook) return null
    // 纯内存临时书（剪贴板/OCR/悬浮球/快速文本）：主进程书架查无此书，
    // 需随请求携带当前展示章正文（与伪结构/正文同源），书架书不带该字段。
    const ephemeralText = currentBook.ephemeral
      ? {
          chapterTitle,
          sentences: sentences.slice(rangeStart, rangeEnd)
        }
      : undefined
    return {
      bookId: currentBook.id,
      chapterIndex: stableIndex,
      chapterKey: activeChapterKey,
      ...(ephemeralText ? { ephemeralText } : {})
    }
  }, [currentBook, stableIndex, activeChapterKey, chapterTitle, sentences, rangeStart, rangeEnd])

  const requestBookId = request?.bookId ?? ''
  const requestChapterIndex = request?.chapterIndex ?? -1
  const requestChapterKey = request?.chapterKey ?? ''

  // 选区「存为笔记」：句锚点 + 章锚点一起存，句子索引漂移时还能按内容找回
  const addNote = useBookmarkStore((state) => state.addNote)
  const saveSelectionNote = useCallback(
    async ({ quote, sentenceIndex }: { quote: string; sentenceIndex: number | null }) => {
      if (!currentBook) return 'failed' as const
      const target =
        sentenceIndex != null && Number.isFinite(sentenceIndex) && sentenceIndex >= 0
          ? sentenceIndex
          : rangeStart
      const chapterIndexOfSentence = currentBook.chapters.length
        ? findChapterIndex(currentBook.chapters, target)
        : stableIndex
      const result = await addNote({
        bookId: currentBook.id,
        bookTitle: currentBook.title,
        sentenceIndex: target,
        chapterIndex: chapterIndexOfSentence,
        chapterKey: activeChapterKey,
        content: (sentences[target] || quote).slice(0, 200),
        quote
      })
      if (result === 'failed') showToast?.('error', '笔记保存失败，请查看日志')
      return result
    },
    [currentBook, sentences, rangeStart, stableIndex, activeChapterKey, addNote, showToast]
  )

  // === 书籍索引（人物与概念）：只读视图，生成走 IPC（aux 引擎） ===
  const atlas = useAtlasStore((state) => state.atlas)
  const atlasStale = useAtlasStore((state) => state.stale)
  const atlasLoading = useAtlasStore((state) => state.loading)
  const atlasGenerating = useAtlasStore((state) => state.generating)
  const atlasProgress = useAtlasStore((state) => state.progress)
  const atlasError = useAtlasStore((state) => state.error)
  const loadAtlas = useAtlasStore((state) => state.load)
  const generateAtlasChapter = useAtlasStore((state) => state.generateChapter)
  const browseAtlas = useAtlasStore((state) => state.browseBook)
  const cancelAtlas = useAtlasStore((state) => state.cancel)
  // 实体面板默认展开：大纲默认收起，展开大纲即可直接看到实体
  const [entitiesCollapsed, setEntitiesCollapsed] = useState(false)

  // === 搜索：计算匹配（只对防抖后的查询词全文扫描；带别名扩展） ===
  useEffect(() => {
    if (!debouncedQuery.trim()) {
      setSearchMatches([])
      setSearchCurrent(0)
      setSearchAliasHint(false)
      return
    }
    // 索引存在时把别名一起纳入候选：「老张」也能搜到只写「张三」的句子
    const terms = expandSearchTerms(atlas, debouncedQuery)
    const matches: number[] = []
    for (let i = 0; i < sentences.length; i++) {
      const lower = sentences[i].toLowerCase()
      if (terms.some((term) => lower.includes(term))) matches.push(i)
    }
    setSearchMatches(matches)
    setSearchCurrent(0)
    setSearchAliasHint(terms.length > 1)
  }, [debouncedQuery, sentences, atlas])

  const chapterEntities = useMemo(
    () => entitiesForChapter(atlas, stableIndex),
    [atlas, stableIndex]
  )

  useEffect(() => {
    if (currentBook?.id) void loadAtlas(currentBook.id)
  }, [currentBook?.id, loadAtlas])

  useEffect(() => {
    if (!requestBookId || requestChapterIndex < 0 || !window.api?.aiOutlineGet) return
    // 正在生成时不重复拉取
    if (outlineStates[requestChapterKey]?.generating) return
    // 本会话已加载过该章缓存，避免切回时反复 loading 闪烁
    if (loadedKeysRef.current.has(requestChapterKey) && chapterRecords.has(requestChapterKey)) return

    let cancelled = false
    const hasCached = chapterRecords.has(requestChapterKey)

    const run = () => {
      if (cancelled) return
      // 有缓存时静默刷新，不把整个面板打成 loading 闪烁
      if (!hasCached) {
        setOutlineStates((state) => ({
          ...state,
          [requestChapterKey]: { ...state[requestChapterKey], loading: true, error: undefined }
        }))
      }

      window.api
        ?.aiOutlineGet({
          bookId: requestBookId,
          chapterIndex: requestChapterIndex,
          chapterKey: requestChapterKey,
          ...(request?.ephemeralText ? { ephemeralText: request.ephemeralText } : {})
        })
        .then((result) => {
          if (cancelled) return
          loadedKeysRef.current.add(requestChapterKey)
          if (result.record) {
            setChapterRecords((records) => new Map(records).set(requestChapterKey, result.record!))
          }
          setOutlineStates((state) => ({
            ...state,
            [requestChapterKey]: { loading: false, generating: false, error: result.error }
          }))
        })
        .catch((error) => {
          if (!cancelled) {
            setOutlineStates((state) => ({
              ...state,
              [requestChapterKey]: {
                loading: false,
                generating: false,
                error: error instanceof Error ? error.message : '大纲读取失败'
              }
            }))
          }
        })
    }

    // 空闲再拉大纲，避免与正文首屏滚动抢主线程
    let idleId: number | undefined
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
        cancelIdleCallback?: (id: number) => void
      }
    ).requestIdleCallback
    if (typeof ric === 'function') {
      idleId = ric(run, { timeout: 1500 })
    } else {
      timeoutId = setTimeout(run, 350)
    }

    return () => {
      cancelled = true
      if (idleId !== undefined) {
        ;(
          window as unknown as { cancelIdleCallback?: (id: number) => void }
        ).cancelIdleCallback?.(idleId)
      }
      if (timeoutId) clearTimeout(timeoutId)
    }
    // outlineStates / chapterRecords 故意不进依赖，避免自触发循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestBookId, requestChapterIndex, requestChapterKey])

  const generateOutline = useCallback((force?: boolean, summaryLength?: number) => {
    if (!request || !window.api?.aiOutlineGenerate) return
    if (bookOutlineRunningRef.current) {
      showToast?.('warning', '全书大纲正在生成中，请稍候或先取消。')
      return
    }
    const key = request.chapterKey
    // 无缓存 → force=false（缓存层 miss 才生成，不浪费）；有缓存 → force=true（用户主动重生成/升级）
    const effectiveForce = force ?? chapterRecords.has(key)
    setOutlineStates((state) => ({
      ...state,
      [key]: { loading: false, generating: true, progress: 8, error: undefined }
    }))
    // 伪进度：让用户知道还在跑，完成后跳到 100
    const startedAt = Date.now()
    const tick = window.setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000
      // 约 45s 逼近 90%，之后缓慢爬升，避免假满
      const pseudo = Math.min(92, 8 + Math.log1p(elapsed) * 22)
      setOutlineStates((state) => {
        if (!state[key]?.generating) return state
        return { ...state, [key]: { ...state[key], progress: pseudo } }
      })
    }, 400)
    activeIntervalsRef.current.push(tick)

    window.api.aiOutlineGenerate({ ...request, force: effectiveForce, ...(summaryLength ? { summaryLength } : {}) }).then((result) => {
      window.clearInterval(tick)
      if (result.record) setChapterRecords((records) => new Map(records).set(key, result.record!))
      loadedKeysRef.current.add(key)
      setOutlineStates((state) => ({
        ...state,
        [key]: {
          loading: false,
          generating: false,
          progress: result.success ? 100 : undefined,
          error: result.success ? undefined : result.error
        }
      }))
    }).catch((error) => {
      window.clearInterval(tick)
      setOutlineStates((state) => ({
        ...state,
        [key]: {
          loading: false,
          generating: false,
          progress: undefined,
          error: error instanceof Error ? error.message : '大纲生成失败'
        }
      }))
    })
  }, [request, chapterRecords, showToast])

  // 展开懒触发：面板展开（collapsed→false）时，若该章无缓存且未在生成，自动生成简述
  useEffect(() => {
    if (outlineCollapsed) return
    if (!request || !window.api?.aiOutlineGenerate) return
    const key = request.chapterKey
    if (chapterRecords.has(key)) return
    if (outlineStates[key]?.generating) return
    generateOutline(false)
    // generateOutline / outlineStates / chapterRecords 故意不进依赖，避免自触发循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlineCollapsed, request])

  const cancelBookOutlineJob = useCallback(() => {
    if (!bookOutlineRunningRef.current) return
    bookOutlineCancelRef.current = true
    setBookOutlineJob((job) =>
      job ? { ...job, chapterTitle: `${job.chapterTitle}（取消中…）` } : job
    )
  }, [])

  /**
   * 手动全书大纲：按章顺序排队生成（复用单章 IPC + 进程内队列）。
   * - force=false：已有大纲跳过
   * - force=true（按住 Shift）：覆盖重生成
   * 绝不自动触发。
   */
  const requestBookOutlines = useCallback(
    (force: boolean) => {
      if (!currentBook || !window.api?.aiOutlineGenerate || !window.api?.aiOutlineGet) return
      if (bookOutlineRunningRef.current) {
        showToast?.('warning', '全书大纲已在生成中。可点进度条右侧「取消」停止后续章节。')
        return
      }
      const chapters: Chapter[] = currentBook.chapters.length
        ? currentBook.chapters
        : [
            {
              title: currentBook.title || '正文',
              startIndex: 0,
              sentenceCount: currentBook.sentences.length
            }
          ]
      if (chapters.length === 0) return
      setBookOutlineConfirm({ force, total: chapters.length })
    },
    [currentBook, showToast]
  )

  const generateBookOutlines = useCallback(
    async (options?: { force?: boolean }) => {
      if (!currentBook || !window.api?.aiOutlineGenerate || !window.api?.aiOutlineGet) return
      if (bookOutlineRunningRef.current) return

      const chapters: Chapter[] = currentBook.chapters.length
        ? currentBook.chapters
        : [
            {
              title: currentBook.title || '正文',
              startIndex: 0,
              sentenceCount: currentBook.sentences.length
            }
          ]
      const total = chapters.length
      if (total === 0) return

      const force = Boolean(options?.force)

      bookOutlineRunningRef.current = true
      bookOutlineCancelRef.current = false
      let done = 0
      let failed = 0
      let skipped = 0

      setBookOutlineJob({
        running: true,
        current: 0,
        total,
        chapterTitle: '准备中…',
        done: 0,
        failed: 0,
        skipped: 0
      })

      for (let index = 0; index < total; index += 1) {
        if (bookOutlineCancelRef.current) break

        const chapterMeta = chapters[index]
        const key = chapterKey(chapterMeta, index)
        const title = chapterDisplayTitle(chapterMeta)
        // 临时书（剪贴板/OCR 等内存书）：随请求带本章正文，主进程书架查无此书时回退使用
        const ephemeralText = currentBook.ephemeral
          ? {
              chapterTitle: title,
              sentences: currentBook.sentences.slice(
                chapterMeta.startIndex,
                chapterMeta.startIndex + chapterMeta.sentenceCount
              )
            }
          : undefined

        setBookOutlineJob({
          running: true,
          current: index + 1,
          total,
          chapterTitle: title,
          done,
          failed,
          skipped
        })

        // 非强制：先查缓存，有则跳过（不打生成接口）
        if (!force) {
          try {
            const cached = await window.api.aiOutlineGet({
              bookId: currentBook.id,
              chapterIndex: index,
              chapterKey: key,
              ...(ephemeralText ? { ephemeralText } : {})
            })
            if (
              cached.record &&
              (cached.record.status === 'generated' || cached.record.status === 'short_chapter')
            ) {
              setChapterRecords((records) => new Map(records).set(key, cached.record!))
              loadedKeysRef.current.add(key)
              setOutlineStates((state) => ({
                ...state,
                [key]: { loading: false, generating: false, error: undefined }
              }))
              skipped += 1
              continue
            }
          } catch {
            // 读取失败则继续尝试生成
          }
        }

        if (bookOutlineCancelRef.current) break

        setOutlineStates((state) => ({
          ...state,
          [key]: { loading: false, generating: true, progress: 8, error: undefined }
        }))
        const startedAt = Date.now()
        const tick = window.setInterval(() => {
          const elapsed = (Date.now() - startedAt) / 1000
          const pseudo = Math.min(92, 8 + Math.log1p(elapsed) * 22)
          setOutlineStates((state) => {
            if (!state[key]?.generating) return state
            return { ...state, [key]: { ...state[key], progress: pseudo } }
          })
        }, 400)
        activeIntervalsRef.current.push(tick)

        try {
          const result = await window.api.aiOutlineGenerate({
            bookId: currentBook.id,
            chapterIndex: index,
            chapterKey: key,
            force,
            ...(ephemeralText ? { ephemeralText } : {})
          })
          window.clearInterval(tick)
          if (result.success && result.record) {
            setChapterRecords((records) => new Map(records).set(key, result.record!))
            loadedKeysRef.current.add(key)
            setOutlineStates((state) => ({
              ...state,
              [key]: { loading: false, generating: false, progress: 100, error: undefined }
            }))
            done += 1
          } else {
            setOutlineStates((state) => ({
              ...state,
              [key]: {
                loading: false,
                generating: false,
                progress: undefined,
                error: result.error || '生成失败'
              }
            }))
            failed += 1
          }
        } catch (error) {
          window.clearInterval(tick)
          setOutlineStates((state) => ({
            ...state,
            [key]: {
              loading: false,
              generating: false,
              progress: undefined,
              error: error instanceof Error ? error.message : '大纲生成失败'
            }
          }))
          failed += 1
        }
      }

      const cancelled = bookOutlineCancelRef.current
      bookOutlineRunningRef.current = false
      bookOutlineCancelRef.current = false
      setBookOutlineJob(null)

      const parts = [
        `完成 ${done} 章`,
        skipped > 0 ? `跳过 ${skipped} 章` : '',
        failed > 0 ? `失败 ${failed} 章` : '',
        cancelled ? '（已取消后续）' : ''
      ].filter(Boolean)
      showToast?.(
        failed > 0 ? 'warning' : 'success',
        `全书大纲任务结束：${parts.join('，')}`
      )
    },
    [currentBook, showToast]
  )

  // ── AI 章节名（阅读页手动触发；仅「未命名/合并拼接/硬切分段」章节，原章与纯编号第N部分永不动）──
  // 收集/执行链路为共享实现（utils/aiChapterTitleRun.ts + bookData.collectAiChapterTitleTargets），与书架右键同源

  const requestChapterTitles = useCallback(() => {
    if (chapterTitleBusy) return
    if (!window.api?.aiChapterTitleGenerate) return
    if (!currentBook || currentBook.ephemeral) {
      showToast?.('info', '临时文本不入书架，章节名无法保存。')
      return
    }
    const items = collectAiChapterTitleTargets(currentBook)
    if (items.length === 0) {
      showToast?.('info', '没有需要 AI 命名的章节：原章标题与纯编号（第N部分）章节保持不变。')
      return
    }
    setChapterTitleConfirm({ count: items.length, items })
  }, [chapterTitleBusy, currentBook, showToast])

  const generateChapterTitlesNow = useCallback(
    (items: AiChapterTitleItem[]) => {
      if (!currentBook || chapterTitleBusy) return
      setChapterTitleConfirm(null)
      void generateAndApplyChapterTitles(currentBook, items, (type, message) =>
        showToast?.(type, message), {
        onStart: () => setChapterTitleBusy(true),
        onEnd: () => setChapterTitleBusy(false)
      })
    },
    [chapterTitleBusy, currentBook, showToast]
  )

  // 版本下拉删除历史记录：整条移除（含句子快照）并落盘；当前正文不受影响
  const handleDeleteVersionRecord = useCallback(async (record: EditRecord) => {
    setDeleteVersionRecord(null)
    const bookId = currentBook?.id
    if (!bookId) return
    const book = useBookStore.getState().books.find((b) => b.id === bookId)
    if (!book) return
    const saved = await useBookStore
      .getState()
      .deleteEditRecord(book.id, record.id)
    if (!saved) {
      console.error(`删除版本记录失败：${record.label}`)
    }
  }, [currentBook])

  const navigateToChapter = useCallback((index: number) => {
    const clamped = Math.max(0, Math.min(structure.length - 1, index))
    const start = structure[clamped]?.sentenceRange[0]
    if (start === undefined) return
    // 点章节=把播放头/阅读位置移到该章首句，activeChapter 随之派生，唯一权威、绝不回跳
    seekOnly(start)
  }, [structure, seekOnly])

  // 字数：本章即时算；全书延后到空闲再算，避免进书瞬间扫全量句子
  const chapterCharCount = useMemo(() => {
    if (!chapter) return 0
    const [start, end] = chapter.sentenceRange
    let n = 0
    for (let i = start; i < end && i < sentences.length; i++) n += sentences[i]?.length ?? 0
    return n
  }, [chapter, sentences])
  const [bookCharCount, setBookCharCount] = useState(0)
  useEffect(() => {
    let cancelled = false
    const compute = () => {
      if (cancelled) return
      let n = 0
      for (let i = 0; i < sentences.length; i++) n += sentences[i]?.length ?? 0
      if (!cancelled) setBookCharCount(n)
    }
    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
        cancelIdleCallback?: (id: number) => void
      }
    ).requestIdleCallback
    let idleId: number | undefined
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    if (typeof ric === 'function') idleId = ric(compute, { timeout: 2000 })
    else timeoutId = setTimeout(compute, 400)
    return () => {
      cancelled = true
      if (idleId !== undefined) {
        ;(window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(
          idleId
        )
      }
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [sentences])

  // 注意：不要在 isLoading 时卸载正文！
  // 全局 LoadingOverlay 盖在上面时，真实 ContentCards 必须继续挂载，
  // 否则 waitForReaderReady 只能等到占位页，遮罩一关立刻卡死滚轮。
  // isLoading 仅用于禁用重操作（见大纲/全书按钮），不阻断首屏渲染。
  if (!currentBook || sentences.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-subtle">
        <div className="text-center">
          <BookOpenText className="mx-auto mb-3 h-12 w-12 opacity-40" />
          <p className="text-sm">请从书架选择一本书开始阅读</p>
        </div>
      </div>
    )
  }

  const hasMultipleChapters = structure.length > 1
  const state = outlineStates[activeChapterKey]
  const record = chapterRecords.get(activeChapterKey)
  const fmtCount = (n: number) => n.toLocaleString('zh-CN')

  const bookJobPct =
    bookOutlineJob && bookOutlineJob.total > 0
      ? Math.round(
          ((bookOutlineJob.done + bookOutlineJob.skipped + bookOutlineJob.failed) /
            bookOutlineJob.total) *
            100
        )
      : 0

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-transparent">
      <ReaderHeader
        immersive={immersive}
        left={hasMultipleChapters ? <div className="relative"><button type="button" onClick={(event) => { const r = (event.currentTarget as HTMLButtonElement).getBoundingClientRect(); setChapterDropdownRect({ top: r.bottom, left: r.left, width: r.width }); setChapterDropdownOpen((value) => !value) }} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg hover:bg-surface-muted dark:hover:bg-surface/5"><span className="max-w-[12rem] truncate">{chapterTitle}</span><ChevronDown className="h-3 w-3 opacity-50" /></button></div> : undefined}
        right={
          <>
            {onPlay && onPause && onPrevSentence && onNextSentence && (
              <AiPlaybackCapsule
                onPlay={onPlay}
                onPause={onPause}
                onPrevSentence={onPrevSentence}
                onNextSentence={onNextSentence}
                variant="header"
              />
            )}
            <span className="mr-1 hidden truncate text-[11px] text-fg-subtle xl:inline" style={{ maxWidth: '8rem' }}>
              {currentBook.title}
            </span>
            <span className="hidden xl:inline-flex">
              <button
                type="button"
                data-book-outline-btn="true"
                className="icon-btn"
                title={
                  bookOutlineJob
                    ? '全书大纲生成中…点击进度条可取消'
                    : '全书大纲（手动；Shift+点击=强制重生成）'
                }
                disabled={Boolean(bookOutlineJob)}
                onClick={(event) => {
                  requestBookOutlines(event.shiftKey)
                }}
              >
                {bookOutlineJob ? (
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                ) : (
                  <ListTree className="h-4 w-4" />
                )}
              </button>
            </span>
            <span className="hidden xl:inline-flex">
              <button
                type="button"
                className="icon-btn"
                title="AI 生成章节名（按内容为「未命名/合并拼接/硬切分段」章节命名；原章与纯编号不变）"
                disabled={chapterTitleBusy}
                onClick={requestChapterTitles}
              >
                {chapterTitleBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
              </button>
            </span>
            {onSelectVersion && (
              <span className="hidden xl:inline-flex">
                <button
                  type="button"
                  onClick={(event) => {
                    const r = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                    setVersionDropdownRect({ top: r.bottom, left: r.left, width: r.width })
                    setChapterDropdownOpen(false)
                    setVersionDropdownOpen((value) => !value)
                  }}
                  className={`icon-btn ${versionDropdownOpen ? 'text-primary bg-primary/10' : ''}`}
                  title="切换版本"
                >
                  <Layers className="h-4 w-4" />
                </button>
                <AnchoredDropdown
                  open={versionDropdownOpen}
                  anchor={versionDropdownRect}
                  onClose={() => setVersionDropdownOpen(false)}
                  minWidth={256}
                  align="right"
                >
                  <button
                    type="button"
                    aria-pressed={currentVersionId === null}
                    onClick={() => {
                      setVersionDropdownOpen(false)
                      onSelectVersion?.()
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-surface-muted dark:hover:bg-surface/5"
                  >
                    当前正文 · {baseSentenceCount}句
                  </button>
                  <button
                    type="button"
                    aria-pressed={currentVersionId === '__original__'}
                    onClick={() => {
                      setVersionDropdownOpen(false)
                      onSelectVersion?.('__original__')
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-surface-muted dark:hover:bg-surface/5"
                  >
                    原始版本 · {(currentBook?.originalSentences ?? sentences).length}句
                  </button>
                  {currentBook?.editHistory && currentBook.editHistory.length > 0
                    ? currentBook.editHistory
                        .slice()
                        .reverse()
                        .map((r) => (
                          <div key={r.id} className="flex items-center">
                            <button
                              type="button"
                              onClick={() => {
                                setVersionDropdownOpen(false)
                                onSelectVersion?.(r.id)
                              }}
                              className="flex-1 min-w-0 w-full text-left px-3 py-1.5 text-xs text-fg hover:bg-surface-muted dark:hover:bg-surface/5 flex items-center justify-between gap-2"
                            >
                              <span className="truncate">{r.label}</span>
                              <span className="text-fg-subtle flex-shrink-0">{r.sentenceCount}句</span>
                            </button>
                            <button
                              type="button"
                              title="删除此版本"
                              onClick={(event) => {
                                event.stopPropagation()
                                setDeleteVersionRecord(r)
                              }}
                              className="p-1.5 mr-1 text-fg-subtle hover:text-red-500 rounded hover:bg-red-50 dark:hover:bg-red-900/20 flex-shrink-0"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))
                    : null}
                </AnchoredDropdown>
              </span>
            )}
            {onReselectRange && (
              <span className="hidden xl:inline-flex">
                <button type="button" onClick={() => onReselectRange()} className="icon-btn" title="重选章节范围">
                  <ListChecks className="h-4 w-4" />
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                searchOriginRef.current = currentSentenceIndex
                setSearchOpen(true)
                safeTimeout(() => searchInputRef.current?.focus(), 50)
              }}
              className="icon-btn"
              title="搜索 (Ctrl+F)"
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setAiPanelMounted(true)
                setAiPanelOpen((value) => !value)
              }}
              className="icon-btn"
              title="AI 对话"
            >
              <MessageSquareText className="h-4 w-4" />
            </button>
            {/* 窄窗口：次要工具收进「更多」，中间的模式切换与播放胶囊优先占位 */}
            <span className="xl:hidden">
              <button
                type="button"
                onClick={(event) => {
                  const r = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                  setMoreToolsRect({ top: r.bottom, left: r.left, width: r.width })
                  setMoreToolsOpen((value) => !value)
                }}
                aria-haspopup="menu"
                aria-expanded={moreToolsOpen}
                className={`icon-btn ${moreToolsOpen ? 'bg-primary/10 text-primary' : ''}`}
                title="更多工具（全书大纲 / 章名 / 版本 / 重选范围）"
                aria-label="更多工具"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </span>
            <AnchoredDropdown
              open={moreToolsOpen}
              anchor={moreToolsRect}
              onClose={() => setMoreToolsOpen(false)}
              align="right"
              minWidth={196}
            >
              <button
                type="button"
                disabled={Boolean(bookOutlineJob)}
                onClick={(event) => {
                  setMoreToolsOpen(false)
                  requestBookOutlines(event.shiftKey)
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted disabled:opacity-50 dark:hover:bg-surface/5"
              >
                <ListTree className="h-4 w-4" />
                <span>{bookOutlineJob ? '全书大纲生成中…' : '全书大纲'}</span>
              </button>
              <button
                type="button"
                disabled={chapterTitleBusy}
                onClick={() => {
                  setMoreToolsOpen(false)
                  requestChapterTitles()
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted disabled:opacity-50 dark:hover:bg-surface/5"
              >
                <Sparkles className="h-4 w-4" />
                <span>AI 生成章节名</span>
              </button>
              {onSelectVersion && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreToolsOpen(false)
                    if (moreToolsRect) setVersionDropdownRect(moreToolsRect)
                    setVersionDropdownOpen(true)
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted dark:hover:bg-surface/5"
                >
                  <Layers className="h-4 w-4" />
                  <span>切换版本</span>
                </button>
              )}
              {onReselectRange && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreToolsOpen(false)
                    onReselectRange()
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted dark:hover:bg-surface/5"
                >
                  <ListChecks className="h-4 w-4" />
                  <span>重选章节范围</span>
                </button>
              )}
            </AnchoredDropdown>
          </>
        }
      />
      {/* 搜索栏 */}
      {searchOpen && !immersive && (
        <div className="panel-chrome px-3 sm:px-4 py-2 bg-surface-muted border-b border-line flex-shrink-0 flex items-center gap-2 z-30">
          <Search className="w-4 h-4 text-fg-subtle flex-shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                goToMatch(e.shiftKey ? searchCurrent - 1 : searchCurrent + 1)
              }
              if (e.key === 'Escape') {
                setSearchOpen(false)
                setSearchQuery('')
              }
            }}
            placeholder="搜索文本..."
            className="flex-1 max-w-xs text-sm px-2 py-1 rounded border border-line bg-surface text-fg outline-none focus:border-primary"
          />
          {searchQuery && (
            <span className="text-xs text-fg-muted whitespace-nowrap" title={searchAliasHint ? '结果包含别名命中' : undefined}>
              {searchAliasHint && searchMatches.length > 0 ? '含别名 · ' : ''}
              {searchMatches.length > 0 ? `${searchCurrent + 1}/${searchMatches.length}` : '无匹配'}
            </span>
          )}
          <button
            onClick={() => goToMatch(searchCurrent - 1)}
            disabled={searchMatches.length === 0}
            className="p-1 rounded hover:bg-line dark:hover:bg-surface-raised text-fg-muted disabled:opacity-30"
            title="上一个 (Shift+Enter)"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => goToMatch(searchCurrent + 1)}
            disabled={searchMatches.length === 0}
            className="p-1 rounded hover:bg-line dark:hover:bg-surface-raised text-fg-muted disabled:opacity-30"
            title="下一个 (Enter)"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            onClick={handleSearchReturn}
            disabled={searchOriginRef.current == null}
            className="text-xs text-fg-muted hover:text-primary px-1.5 py-0.5 rounded hover:bg-line dark:hover:bg-surface-raised disabled:opacity-30 whitespace-nowrap"
            title="返回搜索前的位置"
          >
            返回
          </button>
          <button
            onClick={() => {
              setSearchOpen(false)
              setSearchQuery('')
            }}
            className="p-1 rounded hover:bg-line dark:hover:bg-surface-raised text-fg-subtle"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {bookOutlineJob && !immersive && (
        <div
          data-book-outline-progress="true"
          className="flex flex-shrink-0 items-center gap-2 border-b border-primary/20 bg-primary/5 px-3 py-1.5 dark:bg-primary/10"
        >
          <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-primary" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[10px] text-fg-muted">
              <span className="truncate">
                全书大纲 {bookOutlineJob.current}/{bookOutlineJob.total}：{bookOutlineJob.chapterTitle}
              </span>
              <span className="flex-shrink-0 tabular-nums text-fg-subtle">
                完成{bookOutlineJob.done} 跳过{bookOutlineJob.skipped}
                {bookOutlineJob.failed > 0 ? ` 失败${bookOutlineJob.failed}` : ''} · {bookJobPct}%
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-line">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${Math.max(4, bookJobPct)}%` }}
              />
            </div>
          </div>
          <button
            type="button"
            className="icon-btn h-6 w-6 flex-shrink-0"
            title="取消后续章节（当前章会跑完）"
            onClick={cancelBookOutlineJob}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {!immersive && chapter && (
          <ChapterOutlinePanel
            chapter={chapter}
            record={record}
            loading={state?.loading}
            generating={state?.generating}
            progress={state?.progress}
            error={state?.error}
            collapsed={outlineCollapsed}
            onCollapsedChange={setOutlineCollapsed}
            onGenerate={generateOutline}
            extra={
              <ChapterEntitiesPanel
                entities={chapterEntities}
                totalEntities={atlas?.entities.length ?? 0}
                stale={atlasStale}
                loading={atlasLoading}
                generating={atlasGenerating}
                progress={atlasProgress}
                error={atlasError}
                collapsed={entitiesCollapsed}
                onCollapsedChange={setEntitiesCollapsed}
                onGenerate={(force) => {
                  if (currentBook) void generateAtlasChapter(currentBook.id, stableIndex, force)
                }}
                onBrowse={() => {
                  if (currentBook) void browseAtlas(currentBook.id)
                }}
                onCancel={() => void cancelAtlas()}
                onNavigateChapter={(chapterIndex) => {
                  // 实体卡章号是全书下标，可能落在预选范围外：用跨范围定位，避免被 clamp
                  const target = fullStructure[chapterIndex]
                  if (target) seekAcrossRange(target.sentenceRange[0])
                }}
              />
            }
          />
        )}
        <main className="flex min-w-0 flex-1 flex-col p-2 sm:p-2.5">
          {/* 正文舞台：加厚毛玻璃垫，字可读，四周仍透出底图色彩。
              fontSize 是缩放唯一入口：只改 font-size，不用 CSS zoom（虚拟列表坐标系会分裂）。 */}
          <div
            ref={zoomScopeRef}
            data-reader-zoom={formatReaderZoom(zoom)}
            className="reader-stage panel-readable flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl"
            style={{ fontSize: `${readerFontPx(zoom)}px` }}
          >
            <ContentCards
              chapter={chapter}
              sentences={sentences}
              onSpeakRaw={onSpeakRaw}
              onStopRaw={onStopRaw}
              onSeekToSentence={seekWithTranscript}
              onPlayFromSentence={playFrom}
              highlightedReadIndexes={highlightedReadIndexes}
              activeReadSentenceIndex={activeTranscriptSentence}
              onGenerateBookOutlines={() => {
                requestBookOutlines(false)
              }}
              onForceGenerateBookOutlines={() => {
                requestBookOutlines(true)
              }}
              bookOutlineRunning={Boolean(bookOutlineJob)}
              zoom={zoom}
              onSaveNote={saveSelectionNote}
            />
          </div>
          {!immersive && (
            <div className="mt-2 flex flex-shrink-0 items-center gap-2 rounded-xl border border-line/5 bg-surface/40 px-3 py-1.5 backdrop-blur-sm">
              {hasMultipleChapters ? (
                <>
                  <button
                    type="button"
                    disabled={activeChapter === 0}
                    onClick={() => navigateToChapter(activeChapter - 1)}
                    className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted disabled:opacity-30"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span className="max-w-[8rem] truncate sm:max-w-[10rem]">
                      {structure[activeChapter - 1]?.title || '上一章'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={activeChapter === structure.length - 1}
                    onClick={() => navigateToChapter(activeChapter + 1)}
                    className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted disabled:opacity-30"
                  >
                    <span className="max-w-[8rem] truncate sm:max-w-[10rem]">
                      {structure[activeChapter + 1]?.title || '下一章'}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <span className="text-[10px] text-fg-subtle">正文</span>
              )}
              <div className="flex-1" />
              {/* 缩放控件放正文底部条：顶栏右侧已有 8 个按钮，不再往里塞。
                  与书架共用同一套「− / 滑条 / +」素材，百分比小字点击恢复 100%。 */}
              <ScaleSlider
                value={zoom}
                min={READER_ZOOM_MIN}
                max={READER_ZOOM_MAX}
                step={READER_ZOOM_WHEEL_STEP}
                buttonStep={READER_ZOOM_STEP}
                onChange={setZoom}
                label="阅读正文缩放"
                valueLabel={formatReaderZoom(zoom)}
                trailing={
                  <button
                    type="button"
                    data-reader-zoom-reset="true"
                    onClick={resetZoom}
                    className="min-w-[2.75rem] px-1 text-center text-[10px] tabular-nums text-fg-subtle transition-colors hover:text-primary"
                    title={`当前 ${formatReaderZoom(zoom)}；点击恢复 100%（Ctrl+0）`}
                    aria-label={`当前缩放 ${formatReaderZoom(zoom)}，点击恢复 100%`}
                  >
                    {formatReaderZoom(zoom)}
                  </button>
                }
              />
              <span
                data-reader-char-count="true"
                className="flex-shrink-0 tabular-nums text-[10px] text-fg-subtle"
                title={
                  chapterCharCount > 50000
                    ? '本章超过 5 万字，对话不注入本章正文（仍会检索）'
                    : '本章字数 / 全书字数（注入按本章 ≤5 万）'
                }
              >
                本章 {fmtCount(chapterCharCount)} / 全书 {fmtCount(bookCharCount)}
                {chapterCharCount > 50000 ? (
                  <span className="ml-1 text-amber-500/80">·本章超5万</span>
                ) : null}
              </span>
            </div>
          )}
        </main>
        {immersive && recorder.isRecording && (
          <div className="fixed bottom-5 left-1/2 z-40 flex max-w-[min(92vw,32rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-line/60 bg-surface/90 px-3 py-1.5 shadow-lg backdrop-blur">
            <span className="h-2 w-2 flex-shrink-0 animate-pulse rounded-full bg-red-500" />
            <span className="flex-shrink-0 text-[11px] font-medium tabular-nums text-fg">
              正在朗读 {Math.floor(recorder.elapsedMs / 60000)}:
              {String(Math.floor((recorder.elapsedMs % 60000) / 1000)).padStart(2, '0')}
            </span>
            <span className="min-w-0 flex-1 truncate text-[11px] text-fg-subtle">
              {resolveSegmentText(
                displaySession?.segments[displaySession.segments.length - 1]
              ) || '等待第一句…'}
            </span>
            <button
              type="button"
              onClick={() => void handleToggleRecording()}
              className="flex-shrink-0 rounded-full bg-red-500 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-600"
            >
              停止
            </button>
          </div>
        )}
        {aiPanelMounted ? (
          <div
            data-ai-chat-host="mounted"
            className={aiPanelOpen && !immersive ? 'contents' : 'hidden'}
            aria-hidden={!aiPanelOpen || immersive}
          >
            <AiChatPanel
              onNavigateAsk={handleNavigateAsk}
              onSpeakRaw={onSpeakRaw}
              onStopRaw={onStopRaw}
              onJumpToChapter={jumpToConversationChapter}
              onOpenSettings={onOpenSettings}
              rightPanelTabs={[
                { id: 'transcript', label: '转写台' },
                ...(memoryEnabled ? [{ id: 'memory', label: '伴读记忆' }] : []),
                { id: 'chat', label: '对话' }
              ]}
              rightPanelTab={rightPanelTab}
              onRightPanelTabChange={(tab) =>
                setRightPanelTab(tab === 'transcript' ? 'transcript' : tab === 'memory' ? 'memory' : 'chat')
              }
              alternativeContent={
                rightPanelTab === 'memory' ? (
                  <TranscriptMemoryPanel
                    bookId={currentBook?.id || null}
                    bookTitle={currentBook?.title}
                    refreshToken={memoryRefreshToken}
                    showToast={showToast}
                    onOpenTextEvidence={handleOpenTextEvidence}
                    onOpenOralEvidence={(evidence) => void handleOpenOralEvidence(evidence)}
                    onAskMemory={(scope, claimIds) => void handleAskMemory(scope, claimIds)}
                    focusClaimRequest={memoryFocusRequest}
                  />
                ) : (
                <TranscriptPanel
                  session={displaySession}
                  isRecording={recorder.isRecording}
                  isStarting={recorder.isStarting}
                  level={recorder.level}
                  elapsedMs={recorder.elapsedMs}
                  deviceLabel={recorder.deviceLabel}
                  recordingError={recorder.error}
                  engineName={asrEngine?.name}
                  engineReady={Boolean(
                    asrEngine && (asrEngine.type === 'local_sherpa' || asrEngine.apiKey?.trim())
                  )}
                  onToggle={() => void handleToggleRecording()}
                  onJumpToSentence={handleJumpToSentence}
                  activeSentenceIndex={activeTranscriptSentence}
                  onRunAnalysis={(options) => void handleRunAnalysis(options)}
                  onForceMemory={memoryEnabled ? () => setForceMemoryConfirm(true) : undefined}
                  onCancelAnalysis={handleCancelAnalysis}
                  onPushFinding={(findingId) => void handlePushFinding(findingId)}
                  onDeepDive={handleDeepDive}
                  pushedFindingIds={pushedFindingIds}
                  onDismissAnalysis={handleDismissAnalysis}
                  onDeleteFinding={handleDeleteFinding}
                  onClearAnalysis={handleClearAnalysis}
                  onRestoreRemovedFindings={handleRestoreRemovedFindings}
                  onAskTranscript={handleAskTranscript}
                  onExport={() => void handleExport()}
                  exporting={exporting}
                  analysisBusy={analysisBusy}
                  analysisError={analysisError}
                  memoryEnabled={memoryEnabled}
                  diagnostics={displaySession?.diagnostics}
                  wrapUpPhase={wrapUpPhase}
                  sessions={sessionSummaries}
                  viewingHistory={Boolean(viewSession)}
                  viewSessionId={viewSessionId}
                  onSelectSession={(sessionId) => void handleSelectSession(sessionId)}
                  onCloseHistory={() => useTranscriptStore.getState().closeViewSession()}
                  onRetrySegment={(segmentId) => void handleRetrySegment(segmentId)}
                  onPlaySegment={(segmentId) => void handlePlaySegment(segmentId)}
                  playingSegmentId={playingSegmentId}
                  memoryResult={memoryResult}
                  onRetryMemory={() => void handleRetryMemory()}
                  memoryRetryBusy={memoryRetryBusy}
                  focusSegmentId={evidenceFocus?.segmentId}
                  focusRequestId={evidenceFocus?.requestId}
                  onSaveSegmentText={handleSaveSegmentText}
                  onRefreshSessions={() => {
                    if (currentBook?.id) void loadSessionSummaries(currentBook.id)
                  }}
                />
                )
              }
            />
          </div>
        ) : null}
      </div>
      <AnchoredDropdown
        open={chapterDropdownOpen}
        anchor={chapterDropdownRect}
        onClose={() => setChapterDropdownOpen(false)}
      >
        {structure.map((item, index) => (
          <button
            key={`${item.sentenceRange[0]}-${index}`}
            type="button"
            onClick={() => {
              navigateToChapter(index)
              setChapterDropdownOpen(false)
            }}
            className={`flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs ${
              index === activeChapter
                ? 'bg-primary font-semibold text-white'
                : 'text-fg-subtle hover:bg-surface-muted dark:hover:bg-surface/5'
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            {index === activeChapter && (
              <span className="flex-shrink-0 rounded-full bg-surface/25 px-1.5 py-px text-[10px] leading-4 text-white">
                当前
              </span>
            )}
          </button>
        ))}
      </AnchoredDropdown>

      <ConfirmDialog
        open={askConfirm !== null}
        title="把这些材料带入提问"
        description={askConfirmDescription}
        confirmLabel="去提问"
        cancelLabel="取消"
        onConfirm={() => {
          const context = askConfirm
          setAskConfirm(null)
          if (!context) return
          const aiState = useAiStore.getState()
          aiState.setPendingAskContext(context)
          aiState.requestDraft('')
          setAiPanelMounted(true)
          setAiPanelOpen(true)
          setRightPanelTab('chat')
        }}
        onCancel={() => setAskConfirm(null)}
      />

      <ConfirmDialog
        open={forceMemoryConfirm}
        title="重新整理并强制更新本书记忆"
        description="将重新生成本次小结，并再次调用辅助任务引擎强制整合本书记忆（不做幂等跳过），可能产生额外费用。跨书洞见由后台做梦生成，这里不会改动它。"
        confirmLabel="重新整理并整合"
        onConfirm={() => {
          setForceMemoryConfirm(false)
          const session = useTranscriptStore.getState().getDisplayedSession()
          if (session && !recorder.isRecording && !analysisBusy && !memoryRetryBusy) {
            void startAnalysis(session.bookId, session.id, { memoryConsolidation: 'force' })
          }
        }}
        onCancel={() => setForceMemoryConfirm(false)}
      />

      <ConfirmDialog
        open={bookOutlineConfirm !== null}
        title={
          bookOutlineConfirm?.force
            ? '强制重新生成全书大纲'
            : '生成全书大纲'
        }
        description={
          bookOutlineConfirm
            ? bookOutlineConfirm.force
              ? `将强制重新生成《${currentBook.title}》全部 ${bookOutlineConfirm.total} 章大纲（覆盖已有），可能较久。`
              : `将为《${currentBook.title}》全部 ${bookOutlineConfirm.total} 章生成大纲（手动）。已有大纲的章节会跳过；按住 Shift 再点可强制全部重生成；生成中可取消后续章节。`
            : undefined
        }
        confirmLabel="开始"
        onConfirm={() => {
          const opt = bookOutlineConfirm
          setBookOutlineConfirm(null)
          if (opt) void generateBookOutlines({ force: opt.force })
        }}
        onCancel={() => setBookOutlineConfirm(null)}
      />

      <ConfirmDialog
        open={chapterTitleConfirm !== null}
        title="AI 生成章节名"
        description={`将为 ${chapterTitleConfirm?.count ?? 0} 个章节根据内容生成标题（2-16 字）。仅处理「未命名 / 合并拼接 / 硬切分段」章节；原章标题与纯编号（第N部分）保持不变。走辅助任务引擎，命名后可随时恢复原名。`}
        confirmLabel="开始生成"
        onConfirm={() => {
          const items = chapterTitleConfirm?.items
          if (items && items.length > 0) void generateChapterTitlesNow(items)
          else setChapterTitleConfirm(null)
        }}
        onCancel={() => setChapterTitleConfirm(null)}
      />

      <ConfirmDialog
        open={deleteVersionRecord !== null}
        title={deleteVersionRecord ? `删除版本「${deleteVersionRecord.label}」？` : ''}
        description="该版本的文本快照将从编辑历史中永久移除，不可恢复；当前正文与阅读进度不受影响。"
        danger
        confirmLabel="删除"
        onConfirm={() => {
          const record = deleteVersionRecord
          if (record) void handleDeleteVersionRecord(record)
        }}
        onCancel={() => setDeleteVersionRecord(null)}
      />
    </div>
  )
}

export default function AiReaderView(props: AiReaderViewProps) {
  const currentBook = useBookStore((state) => state.currentBook)
  const sentences = useBookStore((state) => state.sentences)
  const isLoading = useBookStore((state) => state.isLoading)
  const sentenceRange = useBookStore((state) => state.sentenceRange)
  const currentSentenceIndex = usePlayerStore((state) => state.currentSentenceIndex)
  return <AiReaderContent {...props} currentBook={currentBook} sentences={sentences} currentSentenceIndex={currentSentenceIndex} isLoading={isLoading} sentenceRange={sentenceRange} />
}
