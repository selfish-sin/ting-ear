import { Layers, Repeat, Scale, Sparkles } from 'lucide-react'

/** 全库对话页的启动提问：不带「这一章」类书内指代，直接发送也能得到有意义的全库检索回答 */
export const GLOBAL_STARTER_PROMPTS = [
  '总结一下我全部藏书各自的主题',
  '我的书里有哪些互相冲突的观点？',
  '在所有书里找一找反复出现的概念或母题'
]

const STARTER_ICONS = [Layers, Scale, Repeat]

/**
 * 空态上半：品牌标 + 标题 + 说明。
 * 输入框不在本组件里——页面层把它放在 hero 与示例卡之间，保证首条消息发出后输入框不重挂、不丢焦点。
 */
export function GlobalChatHero() {
  return (
    <div className="flex w-full max-w-xl flex-col items-center px-2 text-center">
      <div className="relative mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-white shadow-soft">
        <div className="breath-glow pointer-events-none absolute -inset-4 rounded-full bg-primary/20 blur-2xl" />
        <Sparkles className="relative h-6 w-6" />
      </div>
      <h2 className="text-2xl font-semibold tracking-tight text-fg">和整座书架聊一聊</h2>
      <p className="mt-2 max-w-md text-[13px] leading-6 text-fg-muted">
        一次提问检索全部藏书，跨书比对观点；回答里的引用可以点开，直接跳回原书位置。
      </p>
    </div>
  )
}

/** 空态下半：示例问题卡，点击直接发送（未配置 AI 时由页面层改跳设置） */
export function GlobalChatStarters({ onStarter }: { onStarter?: (text: string) => void }) {
  return (
    <div className="w-full max-w-xl px-2">
      <p className="mb-2 px-1 text-[11px] font-medium text-fg-subtle">试试这样问</p>
      <div className="grid gap-2 sm:grid-cols-3">
        {GLOBAL_STARTER_PROMPTS.map((text, index) => {
          const Icon = STARTER_ICONS[index] ?? Sparkles
          return (
            <button
              key={text}
              type="button"
              onClick={() => onStarter?.(text)}
              className="group flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              <Icon className="h-4 w-4 text-primary transition-transform group-hover:scale-105" />
              <span className="text-[13px] leading-5 text-fg-muted transition-colors group-hover:text-fg">
                {text}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
