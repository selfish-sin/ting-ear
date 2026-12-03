import { useEffect, useMemo, useState } from 'react'
import { Check, History, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react'
import { useAiStore } from '../../stores/aiStore'
import { useBookStore } from '../../stores/bookStore'
import { chapterKey } from '../../utils/bookData'
import { cn } from '../../utils/cn'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { SegmentedControl } from '../ui/SegmentedControl'
import NewConversationScopeDialog from './NewConversationScopeDialog'

/**
 * 对话历史：
 * - 默认：顶栏图标 + 下拉
 * - embedded：嵌入侧栏浮层，只渲染列表（由父级控制开关）
 * 「新对话」弹全书/本章范围确认框；全书会话与章会话并列展示（带「全书」小标识）。
 * 「全部」= 全书会话 + 所有章会话（每行标注所属章节，点击其他章会话先跳章再切换）；
 * 「本章」= 只列当前章会话（全书会话回到「全部」看），两档必须有可见差异。
 * 跳章回调由宿主（阅读器）注入，仅阅读场景可用。
 */

interface ConversationSummaryLike {
  scope?: 'chapter' | 'book' | 'global'
  chapterKey?: string
}

/**
 * 「全部 | 本章」过滤单点：本章只看当前章会话；全书/全库会话不是本章的，归「全部」。
 * 拆成纯函数是为了让视图切换有可测行为（组件内 SSR 看不到 store 数据）。
 */
export function filterConversationsByView<T extends ConversationSummaryLike>(
  conversations: T[],
  viewMode: 'all' | 'chapter',
  currentChapterKey: string | null
): T[] {
  if (viewMode === 'all') return conversations
  return conversations.filter((conv) => {
    if (conv.scope !== 'chapter') return false
    // 章 key 尚未同步（刚进入阅读器）时不误杀本章会话
    return !currentChapterKey || conv.chapterKey === currentChapterKey
  })
}
export default function ConversationHistory({
  embedded = false,
  onPicked,
  onJumpToChapter,
  variant = 'book',
  triggerLabel
}: {
  embedded?: boolean
  onPicked?: () => void
  /** 跳转到指定章（阅读器实现：seek 到该章首句，不触发朗读） */
  onJumpToChapter?: (chapterKey: string) => void
  /** global：全库对话页（无章概念，历史即全库会话列表） */
  variant?: 'book' | 'global'
  /** 触发按钮带文字（全库页顶栏用「历史」）；缺省只显示图标 */
  triggerLabel?: string
} = {}) {
  const [open, setOpen] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [scopeDialogOpen, setScopeDialogOpen] = useState(false)
  // 逐字段 selector 订阅：AI 流式回答时消息高频变更，整库订阅会让本组件每个 chunk 重渲染
  const conversations = useAiStore((state) => state.conversations)
  const activeConvId = useAiStore((state) => state.activeConvId)
  const currentChapterKey = useAiStore((state) => state.currentChapterKey)
  const loadConversations = useAiStore((state) => state.loadConversations)
  const newConversation = useAiStore((state) => state.newConversation)
  const switchConversation = useAiStore((state) => state.switchConversation)
  const deleteConversation = useAiStore((state) => state.deleteConversation)
  const renameConversation = useAiStore((state) => state.renameConversation)
  const clearHistory = useAiStore((state) => state.clearHistory)

  // 「全部 | 本章」视图切换（组件内 state，不落盘）
  const [viewMode, setViewMode] = useState<'all' | 'chapter'>('all')

  // 章节 key → 标题：会话的 chapterKey 与 AiChatPanel 同源（bookStore.chapters 逐章 chapterKey()），
  // 查不到 = 分章结构已变（重新分章后 key 失配）
  const chapters = useBookStore((state) => state.chapters)
  const chapterTitleByKey = useMemo(() => {
    const map = new Map<string, string>()
    chapters.forEach((ch, index) => map.set(chapterKey(ch, index), ch.title))
    return map
  }, [chapters])

  const visible = filterConversationsByView(conversations, viewMode, currentChapterKey)

  const displayTitle = (conv: (typeof conversations)[number]) =>
    conv.title ||
    (conv.scope === 'chapter' ? '新对话' : conv.scope === 'global' ? '全库问答' : '全书问答')

  useEffect(() => {
    if (embedded) {
      setRenamingId(null)
      void loadConversations()
    }
  }, [embedded, loadConversations])

  const handleOpen = () => {
    setOpen(true)
    setRenamingId(null)
    void loadConversations()
  }

  const startRename = (id: string, title: string) => {
    setRenamingId(id)
    setRenameDraft(title)
  }

  const submitRename = async (id: string) => {
    const ok = await renameConversation(id, renameDraft)
    if (ok) {
      setRenamingId(null)
      setRenameDraft('')
    }
  }

  const close = () => {
    setOpen(false)
    onPicked?.()
  }

  /** 点击会话：先切会话（await 完成）再跳章——跳章触发的 syncChapter 经 aiConvEnsure 幂等落回同一会话，反序会竞态顶掉切换 */
  const pickConversation = async (conv: (typeof conversations)[number]) => {
    await switchConversation(conv.id)
    if (
      conv.scope === 'chapter' &&
      conv.chapterKey &&
      conv.chapterKey !== currentChapterKey &&
      chapterTitleByKey.has(conv.chapterKey) &&
      onJumpToChapter
    ) {
      onJumpToChapter(conv.chapterKey)
    }
    close()
  }

  const list = (
    <>
      {variant === 'global' ? (
        <div className="px-3 pb-1 pt-2 text-[11px] text-fg-subtle">全库对话（跨书检索）</div>
      ) : (
        <div className="flex justify-center px-3 py-1.5">
          <SegmentedControl
            value={viewMode}
            onChange={setViewMode}
            ariaLabel="会话范围"
            options={[
              { value: 'all', label: '全部' },
              { value: 'chapter', label: '本章' }
            ]}
          />
        </div>
      )}

      <button
        type="button"
        onClick={() =>
          variant === 'global' ? newConversation('global') : setScopeDialogOpen(true)
        }
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-primary transition-colors hover:bg-primary/5"
      >
        <MessageSquarePlus className="h-3.5 w-3.5" />
        新建对话
      </button>

      <div className="my-1 border-t border-line" />

      {visible.length === 0 ? (
        <p className="px-3 py-3 text-center text-[11px] text-fg-subtle">
          {viewMode === 'chapter' && variant !== 'global' ? '本章暂无对话' : '暂无对话记录'}
        </p>
      ) : (
        <div className={embedded ? '' : 'max-h-72 overflow-y-auto'}>
          {visible.map((conv) => (
            <div
              key={conv.id}
              className={cn(
                'group flex items-center gap-1 px-2 py-1.5 transition-colors hover:bg-surface-muted dark:hover:bg-surface/5',
                conv.id === activeConvId && 'bg-primary/5'
              )}
            >
              {renamingId === conv.id ? (
                <div className="flex min-w-0 flex-1 items-center gap-1 px-1">
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submitRename(conv.id)
                      if (e.key === 'Escape') setRenamingId(null)
                    }}
                    className="min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg focus:border-primary focus:outline-none "
                  />
                  <button
                    type="button"
                    onClick={() => void submitRename(conv.id)}
                    className="flex h-5 w-5 items-center justify-center rounded text-primary hover:bg-primary/10"
                    title="确认"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingId(null)}
                    className="flex h-5 w-5 items-center justify-center rounded text-fg-subtle hover:bg-surface-muted dark:hover:bg-surface/5"
                    title="取消"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void pickConversation(conv)}
                    className="min-w-0 flex-1 px-1 text-left"
                    title={`${displayTitle(conv)}\n${new Date(conv.createdAt).toLocaleString()} · ${conv.messageCount} 条消息`}
                  >
                    <span
                      className={cn(
                        'flex min-w-0 items-center gap-1 text-[11px] leading-tight',
                        conv.id === activeConvId
                          ? 'font-medium text-primary'
                          : 'text-fg'
                      )}
                    >
                      <span className="truncate">{displayTitle(conv)}</span>
                      {conv.scope === 'global' && (
                        <span className="flex-shrink-0 rounded bg-primary/10 px-1 py-px text-[8px] font-medium leading-tight text-primary dark:bg-primary/15 dark:text-primary-300">
                          全库
                        </span>
                      )}
                      {(conv.scope === 'book' || (!conv.scope && variant !== 'global')) && (
                        <span className="flex-shrink-0 rounded bg-primary/10 px-1 py-px text-[8px] font-medium leading-tight text-primary dark:bg-primary/15 dark:text-primary-300">
                          全书
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[10px] text-fg-subtle">
                      {conv.scope === 'chapter' && (
                        <>
                          <span className="mr-1">
                            {chapterTitleByKey.get(conv.chapterKey || '') ?? '章节已变动'}
                          </span>
                          ·
                        </>
                      )}{' '}
                      {new Date(conv.createdAt).toLocaleDateString()} · {conv.messageCount} 条
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startRename(conv.id, conv.title)}
                    className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 transition-all hover:text-primary group-hover:opacity-100"
                    title="重命名"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteConversation(conv.id)}
                    className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 transition-all hover:text-red-500 group-hover:opacity-100"
                    title="删除对话"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {visible.length > 0 && (
        <>
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            onClick={() => setClearConfirmOpen(true)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-red-500 transition-colors hover:bg-red-50 dark:hover:bg-red-950/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            清空全部对话
          </button>
        </>
      )}
    </>
  )

  const clearConfirmDialog = (
    <ConfirmDialog
      open={clearConfirmOpen}
      title="清空全部对话"
      description="确定清空本书全部对话历史？此操作不可撤销。"
      danger
      confirmLabel="清空"
      onConfirm={() => {
        setClearConfirmOpen(false)
        void clearHistory().then(() => close())
      }}
      onCancel={() => setClearConfirmOpen(false)}
    />
  )

  const scopeDialog = (
    <NewConversationScopeDialog
      open={scopeDialogOpen}
      onCancel={() => setScopeDialogOpen(false)}
      onConfirm={(scope) => {
        setScopeDialogOpen(false)
        void newConversation(scope)
        close()
      }}
    />
  )

  if (embedded) {
    return (
      <div className="py-1">
        {list}
        {clearConfirmDialog}
        {scopeDialog}
      </div>
    )
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleOpen}
        className={cn(
          'flex h-7 items-center justify-center rounded-md transition-colors',
          triggerLabel ? 'gap-1.5 px-2 text-xs' : 'w-7',
          open
            ? 'bg-primary/10 text-primary'
            : 'text-fg-subtle hover:bg-surface-muted hover:text-fg-muted dark:hover:bg-surface/5 dark:hover:text-fg-subtle'
        )}
        title="对话历史"
      >
        <History className="h-3.5 w-3.5" />
        {triggerLabel ? <span>{triggerLabel}</span> : null}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-50 mt-1 w-72 rounded-lg border border-line bg-surface py-1 shadow-lg">
            {list}
          </div>
        </>
      )}
      {clearConfirmDialog}
      {scopeDialog}
    </div>
  )
}
