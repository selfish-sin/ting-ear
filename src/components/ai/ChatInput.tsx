import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, Brain, Plus, Send, Square, X } from 'lucide-react'
import QuoteChips from './QuoteChips'
import { CapabilityMenu } from './CapabilityMenu'
import AnchoredDropdown, { type DropdownAnchor } from '../ui/AnchoredDropdown'
import { clampComposerHeight, COMPOSER_MIN_PX } from '../../utils/composerHeight'
import { FORCE_CAP_LABELS, useAiStore, type ForceCallMode } from '../../stores/aiStore'
import { cn } from '../../utils/cn'

/** [+] 能力菜单的默认能力开关（持久设置，由上层 AiChatPanel 注入真实 settings 读写） */
export interface ChatCapability {
  retrieval: boolean
  web: boolean
  academic: boolean
  mcp: boolean
  onToggleRetrieval: () => void
  onToggleWeb: () => void
  onToggleAcademic: () => void
  onToggleMcp: () => void
}

interface ChatInputProps {
  isStreaming: boolean
  isConfigured: boolean
  /** 强制调用 pill 禁用条件（未配置或正在生成） */
  forceDisabled?: boolean
  /** 「强制论文」额外禁用条件（没有任何学术检索配置） */
  academicForceDisabled?: boolean
  onSend: (text: string, options?: { forceTools?: boolean; forceToolName?: string }) => Promise<boolean>
  onCancel: () => Promise<void>
  quotes?: string[]
  onRemoveQuote?: (index: number) => void
  inputRef?: RefObject<HTMLTextAreaElement>
  /** [+] 能力菜单：默认能力开关回调由上层注入 */
  capability?: ChatCapability
  /** 能力菜单行名变体（global=全库检索） */
  capabilityVariant?: 'book' | 'global'
  /** 被「强制调用」的能力集合（会话级持久，直到手动解除；可多开） */
  forceMode?: ForceCallMode[]
  onToggleForceCall?: (mode: ForceCallMode) => void
  onClearForceCall?: () => void
  /** 关闭模型思考（会话级持久，默认 false=不干预，保持模型自身默认） */
  thinkingOff?: boolean
  onToggleThinking?: () => void
  /** 输入框卡片顶部插槽（全库页：已指定的书 chips） */
  composerTop?: ReactNode
  /** 工具条左侧插槽（全库页：「指定书」入口） */
  toolbarStart?: ReactNode
}

export default function ChatInput({
  isStreaming,
  isConfigured,
  forceDisabled = false,
  academicForceDisabled = false,
  onSend,
  onCancel,
  quotes = [],
  onRemoveQuote = () => undefined,
  inputRef,
  capability,
  capabilityVariant = 'book',
  forceMode = [],
  onToggleForceCall = () => undefined,
  onClearForceCall = () => undefined,
  thinkingOff = false,
  onToggleThinking = () => undefined,
  composerTop,
  toolbarStart
}: ChatInputProps) {
  const [text, setText] = useState('')
  const [isComposing, setIsComposing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<DropdownAnchor | null>(null)
  const plusButtonRef = useRef<HTMLButtonElement>(null)
  const fallbackInputRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = inputRef ?? fallbackInputRef
  const pendingDraftRevision = useAiStore((state) => state.pendingDraftRevision)

  useEffect(() => {
    if (pendingDraftRevision === 0) return
    const draft = useAiStore.getState().pendingDraft
    if (!draft) return
    setText(draft)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [pendingDraftRevision, textareaRef])

  const inputDisabled = !isConfigured || isStreaming

  const resizeComposer = (el: HTMLTextAreaElement) => {
    // 先清掉行内高度让 scrollHeight 反映真实内容，再按面板 40% / 240px 上限收窄
    el.style.height = 'auto'
    const panelHeight = el.closest('aside')?.clientHeight ?? 0
    el.style.height = `${clampComposerHeight(el.scrollHeight, panelHeight)}px`
  }

  const submit = async () => {
    if (inputDisabled || !text.trim()) return
    // 只在输入框内容仍等于发送快照时才清空：
    // await 期间用户继续打字的新内容不能被无条件清掉
    const snapshot = text
    // 强制调用模式在 store 里会话级持久，这里不传 options，由 sendMessage 读取
    if (await onSend(snapshot)) {
      setText((current) => (current === snapshot ? '' : current))
      // 发送成功后把输入框高度收回最小
      const el = textareaRef.current
      if (el) el.style.height = `${COMPOSER_MIN_PX}px`
    }
  }

  const toggleCapabilityMenu = () => {
    if (menuOpen) {
      setMenuOpen(false)
      setMenuAnchor(null)
      return
    }
    const rect = plusButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    // direction="up"：面板从按钮上沿向上展开（输入区在面板底部，向下会出屏）
    setMenuAnchor({ top: rect.top, left: rect.left, width: rect.width })
    setMenuOpen(true)
  }

  const closeCapabilityMenu = () => {
    setMenuOpen(false)
    setMenuAnchor(null)
  }

  return (
    <div
      className={
        capabilityVariant === 'global'
          ? 'px-0 pb-2 pt-1'
          : 'border-t border-line px-3 pb-3 pt-2'
      }
    >
      <div
        className={cn(
          'rounded-2xl border border-line transition-all',
          capabilityVariant === 'global'
            ? 'bg-surface p-3 shadow-card focus-within:border-primary/60 focus-within:ring-4 focus-within:ring-primary/10'
            : 'p-2.5 focus-within:border-primary'
        )}
      >
        {composerTop}
        <QuoteChips quotes={quotes} onRemove={onRemoveQuote} />
        <textarea
          ref={textareaRef}
          id="ai-chat-input"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            resizeComposer(event.currentTarget)
          }}
          onInput={(event) => resizeComposer(event.currentTarget)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          disabled={!isConfigured}
          placeholder={
            isConfigured
              ? capabilityVariant === 'global'
                ? '问问全部藏书…'
                : '问问这本书…'
              : '请先配置 AI'
          }
          style={{ height: COMPOSER_MIN_PX }}
          className={cn('min-h-[56px] w-full resize-none overflow-y-auto bg-transparent leading-6 text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed', capabilityVariant === 'global' ? 'text-[15px]' : 'text-sm')}
        />
        <div className="mt-1.5 flex items-center gap-2">
          <button
            ref={plusButtonRef}
            type="button"
            onClick={toggleCapabilityMenu}
            aria-expanded={menuOpen}
            title="能力设置"
            aria-label="能力设置"
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border border-line text-fg-muted transition-colors hover:border-primary hover:text-primary "
          >
            <Plus className="h-4 w-4" />
          </button>
          {toolbarStart}
          <button
            type="button"
            onClick={onToggleThinking}
            disabled={inputDisabled}
            aria-pressed={thinkingOff}
            title={
              thinkingOff
                ? '思考：已关（本轮起下发关闭参数，模型不再输出思考链；再点一下打开）'
                : '思考：开（跟随模型自身默认，思考档会输出思考链）；点一下关闭'
            }
            aria-label={thinkingOff ? '开启思考' : '关闭思考'}
            className={cn(
              'flex h-7 flex-shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              capabilityVariant !== 'global' && 'ml-auto',
              thinkingOff
                ? 'border-primary/40 bg-primary/5 text-primary hover:bg-primary/10 dark:text-primary-300'
                : 'border-line text-fg-muted hover:border-primary hover:text-primary'
            )}
          >
            <Brain className="h-3 w-3" />
            思考{thinkingOff ? ' 关' : ''}
          </button>
          {forceMode.length > 0 && (
            <button
              type="button"
              onClick={onClearForceCall}
              disabled={inputDisabled}
              className="flex h-6 flex-shrink-0 items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2 text-[11px] text-primary transition-colors hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-40 dark:text-primary-300"
              title={`强制调用：${forceMode.map((m) => FORCE_CAP_LABELS[m]).join('、')}（每轮强制，点 ✕ 全部解除）`}
              aria-label="解除强制调用"
            >
              强制 {forceMode.map((m) => FORCE_CAP_LABELS[m]).join('、')}
              <X className="h-3 w-3" />
            </button>
          )}
          {capabilityVariant === 'global' && <span className="ml-auto" />}
          {isStreaming ? (
            <button
              type="button"
              onClick={() => void onCancel()}
              className={cn(
                'flex flex-shrink-0 items-center justify-center bg-red-500 text-white transition-colors hover:bg-red-600',
                capabilityVariant === 'global' ? 'h-9 w-9 rounded-xl' : 'h-8 w-8 rounded-full'
              )}
              title="停止生成"
              aria-label="停止生成"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!isConfigured || !text.trim()}
              className={cn(
                'flex flex-shrink-0 items-center justify-center bg-primary text-white transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40',
                capabilityVariant === 'global' ? 'h-9 w-9 rounded-xl' : 'h-8 w-8 rounded-full'
              )}
              title="发送"
              aria-label="发送消息"
            >
              {capabilityVariant === 'global' ? (
                <ArrowUp className="h-4 w-4" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          )}
        </div>
      </div>
      {capabilityVariant !== 'global' && (
        <p className="mt-1 px-1 text-xs text-fg-subtle">
          Enter 发送 · Shift+Enter 换行
        </p>
      )}
      <AnchoredDropdown
        open={menuOpen}
        anchor={menuAnchor}
        onClose={closeCapabilityMenu}
        minWidth={224}
        align="left"
        direction="up"
      >
        <div className="px-3 py-2">
          <CapabilityMenu
            retrieval={capability?.retrieval ?? false}
            web={capability?.web ?? false}
            academic={capability?.academic ?? false}
            mcp={capability?.mcp ?? false}
            forced={forceMode}
            forceDisabled={inputDisabled || forceDisabled}
            academicForceDisabled={inputDisabled || academicForceDisabled}
            onToggleRetrieval={capability?.onToggleRetrieval ?? (() => undefined)}
            onToggleWeb={capability?.onToggleWeb ?? (() => undefined)}
            onToggleAcademic={capability?.onToggleAcademic ?? (() => undefined)}
            onToggleMcp={capability?.onToggleMcp ?? (() => undefined)}
            onToggleForce={onToggleForceCall}
            variant={capabilityVariant}
          />
        </div>
      </AnchoredDropdown>
    </div>
  )
}
