import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Bookmark,
  Copy,
  Highlighter,
  MessageCircle,
  Play,
  Quote,
  Search,
  Sparkles,
  Volume2
} from 'lucide-react'
import { useAiStore } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { useSafeTimeout } from '../../hooks/useSafeTimeout'
import { cn } from '../../utils/cn'

interface SelectionRect {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

interface ViewportSize {
  width: number
  height: number
}

interface PopupSize {
  width: number
  height: number
}

/** 「存为笔记」的结果，用于给出真实反馈（禁止把失败显示成已保存） */
export type SaveNoteResult = 'added' | 'duplicate' | 'failed'

interface SelectionPopupProps {
  containerRef: RefObject<HTMLElement | null>
  onCopied?: () => void
  /** 朗读选中文本（raw TTS） */
  onSpeakRaw?: (text: string) => void | Promise<void>
  /** 从选区起点句开始播放书籍 TTS */
  onPlayFromSentence?: (sentenceIndex: number) => void
  /** 用选中文本打开本书搜索 */
  onSearchInBook?: (text: string) => void
  /** 把选中片段存为笔记；不传则不渲染该按钮 */
  onSaveNote?: (payload: {
    quote: string
    sentenceIndex: number | null
  }) => SaveNoteResult | Promise<SaveNoteResult>
}

interface SelectionAiActions {
  addQuote: (text: string) => void
  setReaderMode: (mode: 'ai-reading') => void
  requestChatFocus: () => void
}

/** 划选快捷问：只生成问题草稿，交由用户确认后发送（不自动调用 AI） */
export type QuickAskAction = 'explain' | 'translate' | 'thesis' | 'critique'

export const QUICK_ASK_ACTIONS: Array<{ id: QuickAskAction; label: string; hint: string }> = [
  { id: 'explain', label: '深度解读', hint: '解释字面与论证脉络' },
  { id: 'translate', label: '翻译并解析', hint: '译文 + 关键术语解析' },
  { id: 'thesis', label: '提炼论点', hint: '抓核心主张' },
  { id: 'critique', label: '批判追问', hint: '质疑前提与边界' }
]

const QUICK_ASK_PROMPTS: Record<QuickAskAction, string> = {
  explain: '请深度解读下面这段原文：先解释字面意思，再说明它在本章论证中的位置、使用的关键概念，以及容易误读的地方。请引用原文措辞作为依据。',
  translate: '请把下面这段原文翻译成通顺的现代汉语，并逐句解析其中的关键术语、句式与思想含义；若有德/英/希腊等原文术语，请一并指出。',
  thesis: '请提炼下面这段原文的核心论点，用编号列出，并为每条论点附上原文依据与推断过程；不要补充原文没有的结论。',
  critique: '请对下面这段原文做批判性追问：指出它的隐含前提、可能不成立之处，以及可以反驳的三个问题；区分原文明确说的与你的推断。'
}

export function buildQuickAskDraft(action: QuickAskAction, quote: string): string {
  return `${QUICK_ASK_PROMPTS[action]}\n\n【原文】\n${quote}`
}

export function queueQuickAsk(
  text: string,
  action: QuickAskAction,
  actions: SelectionAiActions & { requestDraft: (text: string) => void }
): void {
  actions.addQuote(text)
  actions.setReaderMode('ai-reading')
  actions.requestChatFocus()
  actions.requestDraft(buildQuickAskDraft(action, text))
}

const VIEWPORT_MARGIN = 8
const SELECTION_GAP = 8
const DEFAULT_POPUP_SIZE = { width: 360, height: 44 }

export function isSelectableText(text: string): boolean {
  return text.trim().length > 2
}

export function queueSelectionForAi(text: string, actions: SelectionAiActions): void {
  actions.addQuote(text)
  actions.setReaderMode('ai-reading')
  actions.requestChatFocus()
}

export function clampSelectionPopupPosition(
  rect: SelectionRect,
  viewport: ViewportSize,
  popup: PopupSize = DEFAULT_POPUP_SIZE
): { left: number; top: number } {
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - popup.width - VIEWPORT_MARGIN)
  const left = Math.min(
    maxLeft,
    Math.max(VIEWPORT_MARGIN, rect.left + rect.width / 2 - popup.width / 2)
  )
  const above = rect.top - popup.height - SELECTION_GAP
  const below = rect.bottom + SELECTION_GAP
  const preferredTop = above >= VIEWPORT_MARGIN ? above : below
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - popup.height - VIEWPORT_MARGIN)
  return {
    left: Math.round(left),
    top: Math.round(Math.min(maxTop, Math.max(VIEWPORT_MARGIN, preferredTop)))
  }
}

/** 从选区 DOM 解析 data-sentence-index（AI 阅读句级 span） */
export function findSentenceIndexFromRange(range: Range): number | null {
  const candidates: Node[] = [range.startContainer, range.endContainer]
  for (const start of candidates) {
    let node: Node | null = start
    while (node) {
      if (node instanceof HTMLElement) {
        const raw = node.getAttribute('data-sentence-index')
        if (raw != null && raw !== '') {
          const index = Number(raw)
          if (Number.isFinite(index) && index >= 0) return index
        }
        const blockStart = node.getAttribute('data-sentence-start')
        if (blockStart != null && blockStart !== '') {
          const index = Number(blockStart)
          if (Number.isFinite(index) && index >= 0) return index
        }
      }
      if (node === range.commonAncestorContainer) break
      node = node.parentNode
    }
  }
  // 再扫选区内元素
  const root =
    range.commonAncestorContainer instanceof HTMLElement
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement
  const el = root?.querySelector?.('[data-sentence-index], [data-sentence-start]')
  if (el instanceof HTMLElement) {
    const raw = el.getAttribute('data-sentence-index') || el.getAttribute('data-sentence-start')
    if (raw != null) {
      const index = Number(raw)
      if (Number.isFinite(index) && index >= 0) return index
    }
  }
  return null
}

function readSelectionInContainer(container: HTMLElement): {
  text: string
  rect: SelectionRect
  sentenceIndex: number | null
  range: Range
} | null {
  const nativeSelection = window.getSelection()
  const text = nativeSelection?.toString().trim() || ''
  if (!nativeSelection || nativeSelection.rangeCount === 0 || !isSelectableText(text)) {
    return null
  }
  const range = nativeSelection.getRangeAt(0)
  const ancestor = range.commonAncestorContainer
  const selectedNode = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentNode : ancestor
  if (!selectedNode || !container.contains(selectedNode)) return null
  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return {
    text,
    rect: {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height
    },
    sentenceIndex: findSentenceIndexFromRange(range),
    range
  }
}

interface ToolbarButtonProps {
  label: string
  icon: React.ReactNode
  onClick: () => void
  disabled?: boolean
  primary?: boolean
  title?: string
}

function ToolbarButton({ label, icon, onClick, disabled, primary, title }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title || label}
      onClick={onClick}
      className={cn(
        'flex h-8 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-35',
        primary
          ? 'bg-primary text-white hover:opacity-90'
          : 'text-white/90 hover:bg-surface/12'
      )}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  )
}

export default function SelectionPopup({
  containerRef,
  onCopied,
  onSpeakRaw,
  onPlayFromSentence,
  onSearchInBook,
  onSaveNote
}: SelectionPopupProps) {
  const addQuote = useAiStore((state) => state.addQuote)
  const requestChatFocus = useAiStore((state) => state.requestChatFocus)
  const requestDraft = useAiStore((state) => state.requestDraft)
  const setReaderMode = useBookStore((state) => state.setReaderMode)
  const [quickAskOpen, setQuickAskOpen] = useState(false)
  const popupRef = useRef<HTMLDivElement>(null)
  // 卸载安全的 setTimeout：组件卸载后跳过回调，避免对已卸载组件 setState
  const safeTimeout = useSafeTimeout()
  const [selection, setSelection] = useState<{
    text: string
    rect: SelectionRect
    sentenceIndex: number | null
  } | null>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const [flash, setFlash] = useState<string | null>(null)

  const dismiss = useCallback(() => {
    setSelection(null)
    setFlash(null)
    setQuickAskOpen(false)
  }, [])

  const captureSelection = useCallback(() => {
    const container = containerRef.current
    if (!container) {
      dismiss()
      return
    }
    const next = readSelectionInContainer(container)
    if (!next) {
      dismiss()
      return
    }
    setSelection({
      text: next.text,
      rect: next.rect,
      sentenceIndex: next.sentenceIndex
    })
    setPosition(
      clampSelectionPopupPosition(next.rect, {
        width: window.innerWidth,
        height: window.innerHeight
      })
    )
  }, [containerRef, dismiss])

  // 鼠标松开 / 触控结束：弹出工具栏
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const handleMouseUp = (event: MouseEvent) => {
      if (popupRef.current?.contains(event.target as Node)) return
      // 等浏览器完成选区
      safeTimeout(captureSelection, 0)
    }
    const handleTouchEnd = () => {
      safeTimeout(captureSelection, 50)
    }

    container.addEventListener('mouseup', handleMouseUp)
    container.addEventListener('touchend', handleTouchEnd)
    return () => {
      container.removeEventListener('mouseup', handleMouseUp)
      container.removeEventListener('touchend', handleTouchEnd)
    }
  }, [containerRef, captureSelection, safeTimeout])

  // 键盘选区（Shift+方向键）结束后也更新
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onKeyUp = (event: KeyboardEvent) => {
      if (!event.shiftKey && event.key !== 'Shift') return
      if (!container.contains(document.activeElement) && !container.contains(event.target as Node)) {
        return
      }
      safeTimeout(captureSelection, 0)
    }
    container.addEventListener('keyup', onKeyUp)
    return () => container.removeEventListener('keyup', onKeyUp)
  }, [containerRef, captureSelection, safeTimeout])

  useEffect(() => {
    if (!selection) return
    const updatePosition = () => {
      const popup = popupRef.current?.getBoundingClientRect()
      setPosition(
        clampSelectionPopupPosition(
          selection.rect,
          { width: window.innerWidth, height: window.innerHeight },
          popup ? { width: popup.width, height: popup.height } : DEFAULT_POPUP_SIZE
        )
      )
    }
    updatePosition()
  }, [selection, quickAskOpen])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!popupRef.current?.contains(event.target as Node)) dismiss()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [dismiss])

  // 全局快捷键（选中文本时）：Ctrl+Shift+Q 引用，Ctrl+Shift+A 问 AI，Ctrl+Shift+C 复制
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey) return
      const container = containerRef.current
      if (!container) return
      const live = readSelectionInContainer(container)
      if (!live) return
      const key = event.key.toLowerCase()
      if (key === 'q') {
        event.preventDefault()
        addQuote(live.text)
        setFlash('已引用')
        safeTimeout(() => {
          dismiss()
          window.getSelection()?.removeAllRanges()
        }, 400)
      } else if (key === 'a') {
        event.preventDefault()
        queueSelectionForAi(live.text, { addQuote, setReaderMode, requestChatFocus })
        dismiss()
        window.getSelection()?.removeAllRanges()
      } else if (key === 'c') {
        // 允许系统复制，同时给反馈
        void navigator.clipboard.writeText(live.text).then(() => {
          onCopied?.()
          setFlash('已复制')
          safeTimeout(dismiss, 400)
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [addQuote, containerRef, dismiss, onCopied, requestChatFocus, setReaderMode, safeTimeout])

  if (!selection || typeof document === 'undefined') return null

  const clearSelection = () => {
    dismiss()
    window.getSelection()?.removeAllRanges()
  }

  const charCount = selection.text.length
  const canPlayFrom =
    Boolean(onPlayFromSentence) &&
    selection.sentenceIndex != null &&
    Number.isFinite(selection.sentenceIndex)

  return createPortal(
    <div
      ref={popupRef}
      role="toolbar"
      aria-label="选中文本快捷工具栏"
      data-selection-toolbar="true"
      className="fixed z-[80] flex max-w-[min(96vw,28rem)] items-center gap-0.5 rounded-xl border border-line/10 bg-inverse/95 p-1 text-xs text-inverse-fg shadow-xl backdrop-blur-sm"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {flash ? (
        <span className="px-3 py-1.5 text-[11px] text-emerald-300">{flash}</span>
      ) : (
        <>
          <ToolbarButton
            label="复制"
            title="复制 (Ctrl+Shift+C)"
            icon={<Copy className="h-3.5 w-3.5" />}
            onClick={() => {
              void navigator.clipboard.writeText(selection.text).then(() => {
                onCopied?.()
                setFlash('已复制')
                safeTimeout(clearSelection, 350)
              })
            }}
          />
          {onSaveNote && (
            <ToolbarButton
              label="笔记"
              title="把选中片段存为笔记"
              icon={<Bookmark className="h-3.5 w-3.5" />}
              onClick={() => {
                if (!onSaveNote) return
                void Promise.resolve(
                  onSaveNote({ quote: selection.text, sentenceIndex: selection.sentenceIndex })
                )
                  .then((result) => {
                    setFlash(
                      result === 'duplicate'
                        ? '这条已存过'
                        : result === 'failed'
                          ? '保存失败'
                          : '已存为笔记'
                    )
                    safeTimeout(clearSelection, result === 'added' ? 350 : 800)
                  })
                  .catch(() => {
                    setFlash('保存失败')
                    safeTimeout(clearSelection, 800)
                  })
              }}
            />
          )}
          <ToolbarButton
            label="引用"
            title="加入 AI 引用条 (Ctrl+Shift+Q)"
            icon={<Quote className="h-3.5 w-3.5" />}
            onClick={() => {
              addQuote(selection.text)
              setFlash('已加入引用')
              safeTimeout(clearSelection, 350)
            }}
          />
          <ToolbarButton
            label="问 AI"
            title="引用并打开 AI 对话 (Ctrl+Shift+A)"
            icon={<MessageCircle className="h-3.5 w-3.5" />}
            primary
            onClick={() => {
              queueSelectionForAi(selection.text, { addQuote, setReaderMode, requestChatFocus })
              clearSelection()
            }}
          />
          <div className="relative">
            <ToolbarButton
              label="快捷问"
              title="一键生成解读/翻译/论点/追问问题草稿"
              icon={<Sparkles className="h-3.5 w-3.5" />}
              onClick={() => setQuickAskOpen((open) => !open)}
            />
            {quickAskOpen && (
              <div
                role="menu"
                aria-label="快捷问"
                className="absolute right-0 top-full z-10 mt-1 w-52 rounded-lg border border-line/10 bg-inverse/95 p-1 shadow-xl backdrop-blur-sm"
              >
                {QUICK_ASK_ACTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    title={item.hint}
                    className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left text-[11px] text-inverse-fg transition-colors hover:bg-surface/12"
                    onClick={() => {
                      queueQuickAsk(selection.text, item.id, {
                        addQuote,
                        setReaderMode,
                        requestChatFocus,
                        requestDraft
                      })
                      clearSelection()
                    }}
                  >
                    <span className="font-medium">{item.label}</span>
                    <span className="text-[10px] opacity-60">{item.hint}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="mx-0.5 h-4 w-px flex-shrink-0 bg-surface/15" aria-hidden />
          <ToolbarButton
            label="朗读"
            title="朗读选中文本"
            icon={<Volume2 className="h-3.5 w-3.5" />}
            disabled={!onSpeakRaw}
            onClick={() => {
              void onSpeakRaw?.(selection.text)
              clearSelection()
            }}
          />
          <ToolbarButton
            label="从此播"
            title={
              canPlayFrom
                ? '从选区第一句开始听书'
                : '无法定位句子（请在 AI 阅读正文中选中）'
            }
            icon={<Play className="h-3.5 w-3.5" />}
            disabled={!canPlayFrom}
            onClick={() => {
              if (selection.sentenceIndex == null) return
              onPlayFromSentence?.(selection.sentenceIndex)
              clearSelection()
            }}
          />
          <ToolbarButton
            label="搜索"
            title="在本书中搜索选中文字"
            icon={<Search className="h-3.5 w-3.5" />}
            disabled={!onSearchInBook}
            onClick={() => {
              onSearchInBook?.(selection.text)
              clearSelection()
            }}
          />
          <span
            className="ml-0.5 hidden items-center gap-0.5 rounded-md bg-surface/8 px-1.5 py-1 text-[10px] tabular-nums text-white/50 sm:inline-flex"
            title="选中字数"
          >
            <Highlighter className="h-3 w-3 opacity-70" />
            {charCount}
          </span>
        </>
      )}
    </div>,
    document.body
  )
}
