import { useState, type RefObject } from 'react'
import { Send, Square, Zap } from 'lucide-react'
import QuoteChips from './QuoteChips'

interface ChatInputProps {
  isStreaming: boolean
  isConfigured: boolean
  /** 是否有任何可用能力（书内检索/联网/学术/MCP 任一开启）——「强制」开关的灰掉条件之一 */
  hasAnyCapability?: boolean
  onSend: (text: string, options?: { forceTools?: boolean }) => Promise<boolean>
  onCancel: () => Promise<void>
  quotes?: string[]
  onRemoveQuote?: (index: number) => void
  inputRef?: RefObject<HTMLTextAreaElement>
}

export default function ChatInput({
  isStreaming,
  isConfigured,
  hasAnyCapability = true,
  onSend,
  onCancel,
  quotes = [],
  onRemoveQuote = () => undefined,
  inputRef
}: ChatInputProps) {
  const [text, setText] = useState('')
  const [isComposing, setIsComposing] = useState(false)
  // 「本轮强制」开关：只影响下一条消息，发送成功后自动关。本地 state，不进 Zustand/设置。
  const [forceTools, setForceTools] = useState(false)

  const forceDisabled = !isConfigured || isStreaming || !hasAnyCapability
  const forceTitle = forceDisabled
    ? !isConfigured
      ? '本轮强制工具：未配置 AI'
      : isStreaming
        ? '本轮强制工具：生成中'
        : '本轮强制工具：没有可调的工具'
    : forceTools
      ? '本轮必须先调用工具再回答，发送后自动关闭'
      : '本轮由模型自己决定是否用工具'

  const submit = async () => {
    if (!isConfigured || isStreaming || !text.trim()) return
    // 只在输入框内容仍等于发送快照时才清空：
    // await 期间用户继续打字的新内容不能被无条件清掉
    const snapshot = text
    const sentForce = forceTools
    if (await onSend(snapshot, { forceTools: sentForce })) {
      setText((current) => (current === snapshot ? '' : current))
      // 发送成功后把开关拨回关；失败/被拦则保持当前开关，避免用户白点一次
      if (sentForce) setForceTools(false)
    }
  }

  return (
    <div className="border-t border-gray-200 p-3 dark:border-dark-border">
      <QuoteChips quotes={quotes} onRemove={onRemoveQuote} />
      <div className="flex items-end gap-2 rounded-lg border border-gray-200 bg-gray-50 p-2 focus-within:border-primary dark:border-dark-border dark:bg-dark-muted">
        <textarea
          ref={inputRef}
          id="ai-chat-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          disabled={!isConfigured}
          rows={2}
          placeholder={isConfigured ? '问问这本书…' : '请先配置 AI'}
          className="max-h-32 min-h-12 min-w-0 flex-1 resize-none bg-transparent text-sm leading-6 text-gray-800 outline-none placeholder:text-gray-400 disabled:cursor-not-allowed dark:text-gray-100"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={() => void onCancel()}
            className="icon-btn h-8 w-8 flex-shrink-0 bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-950/30"
            title="停止生成"
            aria-label="停止生成"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setForceTools((v) => !v)}
              disabled={forceDisabled}
              aria-pressed={forceTools}
              title={forceTitle}
              className={
                forceTools
                  ? 'inline-flex h-8 items-center gap-1 rounded-md bg-amber-100 px-2 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/70'
                  : 'inline-flex h-8 items-center gap-1 rounded-md bg-gray-100 px-2 text-[11px] font-medium text-gray-500 transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white/5 dark:text-gray-400 dark:hover:bg-white/10'
              }
            >
              <Zap className="h-3.5 w-3.5" />
              强制
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!isConfigured || !text.trim()}
              className="icon-btn h-8 w-8 flex-shrink-0 bg-primary text-[rgb(var(--on-primary-rgb))] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              title="发送"
              aria-label="发送消息"
            >
              <Send className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
