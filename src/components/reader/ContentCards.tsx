import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type UIEvent
} from 'react'
import { Copy, FileText, ListTree, MessageCircle, Play, Quote, Volume2 } from 'lucide-react'
import type { Block, StructuredChapter } from '../../global'
import { useAiStore } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { usePlayerStore } from '../../stores/playerStore'
import ContentCard from './ContentCard'
import SelectionPopup, { queueSelectionForAi, type SaveNoteResult } from '../ai/SelectionPopup'
import ContextMenu, { type ContextMenuGroup } from '../ui/ContextMenu'

interface ContentCardsProps {
  chapter: StructuredChapter | undefined
  sentences: string[]
  onSpeakRaw?: (
    text: string,
    onSentence?: (sentenceIndex: number, total: number) => void
  ) => Promise<void>
  onStopRaw?: () => void
  /** 点击句子/段落：只设定播放起点，不启动 TTS */
  onSeekToSentence?: (sentenceIndex: number) => void
  /** 右键「从此处播放」：明确开始听书 */
  onPlayFromSentence?: (sentenceIndex: number) => void
  /** @deprecated 兼容旧名，等同 onPlayFromSentence */
  onSeekToChapter?: (sentenceIndex: number) => void
  /** 右键：手动全书大纲（跳过已有） */
  onGenerateBookOutlines?: () => void
  /** 右键：强制全书重生成 */
  onForceGenerateBookOutlines?: () => void
  bookOutlineRunning?: boolean
  /** AI 阅读页缩放倍率：字号变化会让实测块高失效，需重新测量虚拟列表 */
  zoom?: number
  /** 选区「存为笔记」：由阅读页注入（需要 bookId / 章锚点等上下文） */
  onSaveNote?: (payload: {
    quote: string
    sentenceIndex: number | null
  }) => SaveNoteResult | Promise<SaveNoteResult>
  /** 朗读伴读：本次会话已读原文句 */
  highlightedReadIndexes?: Set<number>
  /** 朗读伴读：当前选中的转写段对应原句 */
  activeReadSentenceIndex?: number | null
}

interface ReaderContextMenuState {
  block: Block
  text: string
  x: number
  y: number
  triggerElement: HTMLElement
}

/** 未测量前的估算高度（px）；虚拟列表靠它决定窗口 */
const ESTIMATED_BLOCK_HEIGHT = 96
/** 块间距（px）：必须与下面容器的 gap-4 一致，否则虚拟列表垫片算错会跳滚 */
const BLOCK_GAP_PX = 16
const OVERSCAN = 6

function normalizedHeading(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

export function hasEquivalentChapterHeading(chapter: StructuredChapter): boolean {
  const firstMeaningfulBlock = chapter.blocks.find((block) => block.text.trim().length > 0)
  return Boolean(
    firstMeaningfulBlock?.type === 'heading' &&
      normalizedHeading(firstMeaningfulBlock.text) === normalizedHeading(chapter.title)
  )
}

function ContentCards({
  chapter,
  sentences,
  onSpeakRaw,
  onStopRaw,
  onSeekToSentence,
  onPlayFromSentence,
  onSeekToChapter,
  onGenerateBookOutlines,
  onForceGenerateBookOutlines,
  bookOutlineRunning = false,
  zoom = 1,
  onSaveNote,
  highlightedReadIndexes,
  activeReadSentenceIndex
}: ContentCardsProps) {
  // 句子索引自订阅：逐句推进只让正文高亮/滚动自己重渲染，
  // 不再经 props 把高频 currentSentenceIndex 传导给父级整树。
  const currentSentenceIndex = usePlayerStore((state) => state.currentSentenceIndex)
  const containerRef = useRef<HTMLDivElement>(null)
  const [contextMenu, setContextMenu] = useState<ReaderContextMenuState | null>(null)
  const addQuote = useAiStore((state) => state.addQuote)
  const requestChatFocus = useAiStore((state) => state.requestChatFocus)
  const setReaderMode = useBookStore((state) => state.setReaderMode)
  const playFrom = onPlayFromSentence || onSeekToChapter
  // 用户手动滚动后暂停自动跟随；阅读位置变化(点句/翻章)时重新启用
  const autoFollowRef = useRef(true)
  const lastUserScrollAtRef = useRef(0)
  const prevIndexRef = useRef(currentSentenceIndex)

  // —— 虚拟列表状态 ——
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(640)
  const measuredHeightsRef = useRef<Map<string, number>>(new Map())
  const [measureTick, setMeasureTick] = useState(0)

  const blocks = useMemo(() => chapter?.blocks || [], [chapter])

  const getBlockHeight = useCallback((blockId: string) => {
    return measuredHeightsRef.current.get(blockId) ?? ESTIMATED_BLOCK_HEIGHT
  }, [])

  const offsets = useMemo(() => {
    const tops: number[] = new Array(blocks.length)
    let acc = 0
    for (let i = 0; i < blocks.length; i++) {
      tops[i] = acc
      acc += getBlockHeight(blocks[i].blockId) + BLOCK_GAP_PX
    }
    return { tops, total: acc }
    // measureTick：可见块实测高度更新后重算垫片
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, getBlockHeight, measureTick])

  // 二分找第一个 top >= scrollTop - overscan 的块
  const findStartIndex = useCallback(
    (targetTop: number) => {
      let lo = 0
      let hi = blocks.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if ((offsets.tops[mid] ?? 0) < targetTop) lo = mid + 1
        else hi = mid
      }
      return Math.max(0, lo - 1)
    },
    [blocks.length, offsets.tops]
  )

  const startIndex = useMemo(() => {
    if (blocks.length === 0) return 0
    return findStartIndex(Math.max(0, scrollTop - OVERSCAN * ESTIMATED_BLOCK_HEIGHT))
  }, [blocks.length, findStartIndex, scrollTop])

  const endIndex = useMemo(() => {
    if (blocks.length === 0) return 0
    const bottom = scrollTop + viewportHeight + OVERSCAN * ESTIMATED_BLOCK_HEIGHT
    let i = startIndex
    while (i < blocks.length && (offsets.tops[i] ?? 0) < bottom) i += 1
    return Math.min(blocks.length, i + 1)
  }, [blocks.length, offsets.tops, scrollTop, startIndex, viewportHeight])

  const visibleBlocks = useMemo(
    () => blocks.slice(startIndex, endIndex).map((block, offset) => ({ block, index: startIndex + offset })),
    [blocks, startIndex, endIndex]
  )

  const padTop = offsets.tops[startIndex] ?? 0
  const padBottom = Math.max(0, offsets.total - (offsets.tops[endIndex] ?? offsets.total))

  // 测量可见块真实高度。
  // zoom 必须进依赖：缩放改变字号 → 块高变化，旧实测值会让虚拟列表垫片错位。
  useEffect(() => {
    const root = containerRef.current
    if (!root || visibleBlocks.length === 0) return
    let changed = false
    for (const { block } of visibleBlocks) {
      const el = root.querySelector(`[data-vblock-id="${CSS.escape(block.blockId)}"]`) as HTMLElement | null
      if (!el) continue
      const h = el.offsetHeight
      if (h > 0 && measuredHeightsRef.current.get(block.blockId) !== h) {
        measuredHeightsRef.current.set(block.blockId, h)
        changed = true
      }
    }
    if (changed) setMeasureTick((n) => n + 1)
  }, [visibleBlocks, chapter?.title, zoom])

  // 视口高度
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setViewportHeight(el.clientHeight || 640)
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [chapter?.title])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop)
  }, [])

  // 监听用户手动滚动：滚轮/触摸/键盘翻页时，2.5 秒内不打断用户
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const markManual = () => {
      lastUserScrollAtRef.current = Date.now()
    }
    el.addEventListener('wheel', markManual, { passive: true })
    el.addEventListener('touchmove', markManual, { passive: true })
    return () => {
      el.removeEventListener('wheel', markManual)
      el.removeEventListener('touchmove', markManual)
    }
  }, [])

  // 阅读位置被显式改变（点句/翻章/大纲）→ 恢复自动跟随
  useEffect(() => {
    if (prevIndexRef.current !== currentSentenceIndex) {
      autoFollowRef.current = true
      prevIndexRef.current = currentSentenceIndex
    }
  }, [currentSentenceIndex])

  // 二分：blocks 按 sentenceRange 递增，O(log n) 定位当前句所在块
  const findBlockIndexForSentence = useCallback(
    (sentenceIndex: number) => {
      const list = chapter?.blocks
      if (!list || list.length === 0) return -1
      let lo = 0
      let hi = list.length - 1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const [start, end] = list[mid].sentenceRange
        if (sentenceIndex < start) hi = mid - 1
        else if (sentenceIndex >= end) lo = mid + 1
        else return mid
      }
      return -1
    },
    [chapter?.blocks]
  )

  // 切换章节时滚回顶部并清测量缓存。
  // 必须声明在自动跟随之前：同一 commit 内先归零，跟随再把视角定位到当前句
  const chapterStartSentence = chapter?.sentenceRange[0]
  useEffect(() => {
    containerRef.current?.scrollTo({ top: 0 })
    setScrollTop(0)
    setContextMenu(null)
    autoFollowRef.current = true
    measuredHeightsRef.current = new Map()
    setMeasureTick((n) => n + 1)
  }, [chapter?.title, chapterStartSentence])

  // 估算跳转后的句级居中重试定时器
  const followRetryTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (followRetryTimerRef.current !== null) window.clearTimeout(followRetryTimerRef.current)
    },
    []
  )

  // 自动跟随（句级）：目标句已渲染 → 贴近视口边缘时居中（与听书模式同款 block:'center'）；
  // 未渲染（虚拟窗口外）→ 先按估算 offset 把所在块拉进窗口，渲染后重试句级居中。
  // 不做「整块可见」判定：长段落块高普遍超过视口 3/4，旧判定恒为 false，
  // 每句都滚到同一位置，视角被钉死在段落开头——这是 TTS 跟随失效的主因。
  useEffect(() => {
    if (!chapter) return
    if (Date.now() - lastUserScrollAtRef.current < 2500) return
    if (!autoFollowRef.current) return
    const container = containerRef.current
    if (!container) return
    if (followRetryTimerRef.current !== null) {
      window.clearTimeout(followRetryTimerRef.current)
      followRetryTimerRef.current = null
    }

    // 句子 span 已在虚拟窗口内：贴边判定（离视口边缘不足 MARGIN 才滚动，避免逐句重心的抖动）
    const sentenceEl = container.querySelector<HTMLElement>(
      `[data-sentence-index="${currentSentenceIndex}"]`
    )
    if (sentenceEl) {
      const rect = sentenceEl.getBoundingClientRect()
      const view = container.getBoundingClientRect()
      const MARGIN = 48
      if (rect.top < view.top + MARGIN || rect.bottom > view.bottom - MARGIN) {
        sentenceEl.scrollIntoView({ behavior: 'auto', block: 'center' })
      }
      return
    }

    // 目标句不在 DOM：按块级估算把窗口拉过去，等渲染后重试精确居中
    const activeIdx = findBlockIndexForSentence(currentSentenceIndex)
    if (activeIdx < 0) return
    const top = offsets.tops[activeIdx] ?? activeIdx * ESTIMATED_BLOCK_HEIGHT
    const next = Math.max(0, top - container.clientHeight * 0.25)
    container.scrollTo({ top: next, behavior: 'auto' })
    setScrollTop(next)
    let retries = 3
    const retry = () => {
      followRetryTimerRef.current = null
      const el = container.querySelector<HTMLElement>(
        `[data-sentence-index="${currentSentenceIndex}"]`
      )
      if (!el) {
        if (retries-- > 0) followRetryTimerRef.current = window.setTimeout(retry, 80)
        return
      }
      el.scrollIntoView({ behavior: 'auto', block: 'center' })
    }
    followRetryTimerRef.current = window.setTimeout(retry, 80)
  }, [currentSentenceIndex, chapter, offsets.tops, findBlockIndexForSentence])

  const openContextMenu = (
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    block: Block,
    point: { x: number; y: number }
  ) => {
    const selection = window.getSelection()
    const selectedText = selection?.toString().trim() || ''
    const selectionNode = selection?.rangeCount ? selection.getRangeAt(0).commonAncestorContainer : null
    const selectionInsideReader = Boolean(
      selectedText && selectionNode && containerRef.current?.contains(selectionNode)
    )
    setContextMenu({
      block,
      text: selectionInsideReader ? selectedText : block.text,
      x: point.x,
      y: point.y,
      triggerElement: event.currentTarget
    })
  }

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>, block: Block) => {
    event.preventDefault()
    event.stopPropagation()
    openContextMenu(event, block, { x: event.clientX, y: event.clientY })
  }

  const handleBlockKeyDown = (event: KeyboardEvent<HTMLDivElement>, block: Block) => {
    if (!(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    openContextMenu(event, block, { x: rect.left + 32, y: rect.top + 32 })
  }

  const readerMenuGroups: ContextMenuGroup[] = contextMenu
    ? [
        {
          id: 'playback',
          items: [
            {
              id: 'play-from-here',
              label: '从此处播放',
              icon: <Play className="h-4 w-4" />,
              disabled: !playFrom,
              onSelect: () => playFrom?.(contextMenu.block.sentenceRange[0])
            },
            {
              id: 'read-block',
              label: '朗读本段',
              icon: <Volume2 className="h-4 w-4" />,
              disabled: !onSpeakRaw || contextMenu.block.ttsSkip,
              onSelect: () => onSpeakRaw?.(contextMenu.text)
            }
          ]
        },
        {
          id: 'text',
          items: [
            {
              id: 'copy',
              label: '复制',
              icon: <Copy className="h-4 w-4" />,
              onSelect: () => navigator.clipboard.writeText(contextMenu.text)
            },
            {
              id: 'quote',
              label: '引用',
              icon: <Quote className="h-4 w-4" />,
              onSelect: () => addQuote(contextMenu.text)
            },
            {
              id: 'ask-ai',
              label: '问 AI',
              icon: <MessageCircle className="h-4 w-4" />,
              onSelect: () =>
                queueSelectionForAi(contextMenu.text, {
                  addQuote,
                  setReaderMode,
                  requestChatFocus
                })
            }
          ]
        },
        {
          id: 'outline',
          items: [
            {
              id: 'book-outline',
              label: bookOutlineRunning ? '全书大纲生成中…' : '生成本书全部大纲',
              icon: <ListTree className="h-4 w-4" />,
              disabled: bookOutlineRunning || !onGenerateBookOutlines,
              onSelect: () => onGenerateBookOutlines?.()
            },
            {
              id: 'book-outline-force',
              label: '强制重生成全书大纲',
              icon: <ListTree className="h-4 w-4" />,
              disabled: bookOutlineRunning || !onForceGenerateBookOutlines,
              onSelect: () => onForceGenerateBookOutlines?.()
            }
          ]
        }
      ]
    : []

  if (!chapter || chapter.blocks.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-fg-subtle">
        <div className="text-center">
          <FileText className="mx-auto mb-3 h-10 w-10 opacity-40" />
          <p className="text-sm">当前章节没有可显示的内容</p>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      data-content-cards
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 py-6 sm:px-8 lg:px-10"
      onScroll={onScroll}
    >
      {/* 38rem ≈ 中文 36 字/行，接近纸质书阅读密度 */}
      <div className="mx-auto flex w-full max-w-[38rem] flex-col pb-10">
        {!hasEquivalentChapterHeading(chapter) && (
          <header
            data-chapter-title="true"
            className="mb-2 border-b border-line pb-4"
          >
            <p className="mb-1 text-xs font-medium text-fg-subtle">当前章节</p>
            <h1 className="reader-heading text-[1.5em] font-semibold leading-snug tracking-tight text-fg">
              {chapter.title}
            </h1>
          </header>
        )}

        {/* 虚拟列表：上下垫片 + 仅渲染可视窗口内段落 */}
        <div style={{ height: padTop }} aria-hidden />
        <div className="flex flex-col gap-4">
          {visibleBlocks.map(({ block }) => (
            <div
              key={block.blockId}
              data-vblock-id={block.blockId}
              data-sentence-start={block.sentenceRange[0]}
              tabIndex={0}
              aria-label={`段落操作：${block.text.slice(0, 32)}`}
              className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 reader-block-virtual"
              onContextMenu={(event) => handleContextMenu(event, block)}
              onKeyDown={(event) => handleBlockKeyDown(event, block)}
              onClick={() => {
                if (!onSeekToSentence) return
                onSeekToSentence(block.sentenceRange[0])
              }}
            >
              <ContentCard
                block={block}
                sentences={sentences}
                currentSentenceIndex={currentSentenceIndex}
                onSpeakRaw={onSpeakRaw}
                onStopRaw={onStopRaw}
                onSeekToSentence={onSeekToSentence}
                onPlayFromSentence={playFrom}
                highlightedReadIndexes={highlightedReadIndexes}
                activeReadSentenceIndex={activeReadSentenceIndex}
              />
            </div>
          ))}
        </div>
        <div style={{ height: padBottom }} aria-hidden />
      </div>
      <SelectionPopup
        containerRef={containerRef}
        onSpeakRaw={onSpeakRaw ? (text) => { void onSpeakRaw(text) } : undefined}
        onPlayFromSentence={playFrom}
        onSaveNote={onSaveNote}
      />
      <ContextMenu
        open={contextMenu !== null}
        point={{ x: contextMenu?.x ?? 0, y: contextMenu?.y ?? 0 }}
        groups={readerMenuGroups}
        ariaLabel="正文操作"
        triggerElement={contextMenu?.triggerElement}
        onClose={() => setContextMenu(null)}
      />
    </div>
  )
}

export default memo(ContentCards)
