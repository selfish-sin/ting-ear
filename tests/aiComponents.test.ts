import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AiChatMessage } from '../src/global'

async function run(): Promise<void> {
  console.log('\nAI components')
  const { AiChatPanelContent, clampAiPanelWidth, resolveChatFocusRequest } = await import('../src/components/ai/AiChatPanel')

  assert.equal(clampAiPanelWidth(120), 280)
  assert.equal(clampAiPanelWidth(420), 420)
  assert.equal(clampAiPanelWidth(900), 560)
  assert.equal(clampAiPanelWidth(560, 1024), 280)
  assert.equal(clampAiPanelWidth(560, 1280), 536)
  assert.equal(clampAiPanelWidth(560, 1440), 560)
  assert.equal(resolveChatFocusRequest(null, true, false), 'none')
  assert.equal(resolveChatFocusRequest(1, true, false), 'expand')
  assert.equal(resolveChatFocusRequest(1, false, false), 'wait')
  assert.equal(resolveChatFocusRequest(1, false, true), 'focus')

  const notConfigured = renderToStaticMarkup(
    createElement(AiChatPanelContent, {
      messages: [],
      isStreaming: false,
      isConfigured: false,
      onSend: async () => false,
      onCancel: async () => undefined,
      onClear: async () => undefined
    })
  )
  assert.match(notConfigured, /请先在设置中配置 AI/)

  const messages: AiChatMessage[] = [
    {
      id: 'assistant-1',
      role: 'assistant',
      parts: [{ type: 'text', text: '**重点**\n\n- 第一项' }],
      createdAt: '2026-07-26T00:00:00.000Z',
      status: 'complete'
    }
  ]
  const configured = renderToStaticMarkup(
    createElement(AiChatPanelContent, {
      messages,
      isStreaming: false,
      isConfigured: true,
      onSend: async () => true,
      onCancel: async () => undefined,
      onClear: async () => undefined,
      activeChapterTitle: '第二章 测试',
      capability: {
        retrieval: true,
        nmem: false,
        web: true,
        academic: false,
        mcp: false,
        onToggleRetrieval: () => undefined,
        onToggleNmem: () => undefined,
        onToggleWeb: () => undefined,
        onToggleAcademic: () => undefined,
        onToggleMcp: () => undefined
      }
    })
  )
  assert.match(configured, /<strong>重点<\/strong>/)
  assert.match(configured, /第一项/)
  assert.match(configured, /placeholder="问问这本书/)
  assert.match(configured, /aria-label="发送消息"/)

  assert.match(configured, /aria-label="调整 AI 助手宽度"/)
  assert.match(configured, /width:400px/)

  // 输入行：圆钮发送 + 快捷键提示
  // 「强制/学术」按钮已挪进 [+] 能力菜单（默认收起，SSR 不渲染）——不保留旧按钮来迁就旧断言
  assert.match(configured, /Enter 发送/)
  // 「书内 · 联网」已开能力名提示行已移除（58aa5b0），不要再回到输入行
  assert.doesNotMatch(configured, /书内 · 联网/)
  assert.doesNotMatch(configured, /强制/)
  assert.doesNotMatch(configured, /记忆库/)
  // 「思考」开关常驻输入行（默认开=不干预，aria-pressed=false）；能力菜单仍默认收起
  assert.match(configured, /aria-label="关闭思考"/)
  assert.doesNotMatch(configured, /aria-pressed="true"/)

  // 顶栏：当前章名 + 「本章对话」副行；工具收敛为 新建/历史/⋯/收起
  assert.match(configured, /第二章 测试/)
  assert.match(configured, /本章对话/)
  assert.match(configured, /aria-label="更多"/)

  // 历史下拉里不再有「全书问答」按钮文案
  const { default: ConversationHistory } = await import('../src/components/ai/ConversationHistory')
  const history = renderToStaticMarkup(createElement(ConversationHistory, {}))
  assert.doesNotMatch(history, /全书问答/)

  // 「全部 | 本章」分段控件（默认全部）：embedded 列表顶部渲染
  // 注：zustand v5 SSR 用 getServerSnapshot 渲染初始 state，运行时 setState 不可见，
  // 会话行/章节名等 store 驱动内容走下方源级契约断言
  const embeddedAll = renderToStaticMarkup(
    createElement(ConversationHistory, { embedded: true })
  )
  assert.match(embeddedAll, /aria-label="会话范围"/)
  assert.match(embeddedAll, /全部/)
  assert.match(embeddedAll, /本章/)

  // 源级契约（行为锁定）：
  const convHistorySource = await readFile(
    join(process.cwd(), 'src/components/ai/ConversationHistory.tsx'),
    'utf8'
  )
  // 1) 默认视图为「全部」（平铺全书章会话），「本章」才走过滤
  assert.match(convHistorySource, /useState<'all' \| 'chapter'>\('all'\)/)
  // 2) 每行第二行标注所属章节；key 失配（重新分章）显示「章节已变动」
  assert.match(convHistorySource, /章节已变动/)
  // 3) 跳章必须发生在 switchConversation await 之后（反序会被 syncChapter 竞态顶掉）
  assert.match(convHistorySource, /await switchConversation\(conv\.id\)/)
  assert.match(convHistorySource, /onJumpToChapter\(conv\.chapterKey\)/)
  // 4) 逐字段 selector 订阅（流式回答期间不再全量重渲染）
  assert.match(convHistorySource, /useAiStore\(\(state\) => state\.conversations\)/)
  assert.doesNotMatch(convHistorySource, /const \{[^}]*conversations[^}]*\} = useAiStore\(\)/)

  // 5) 「全部 | 本章」必须有可见差异：本章只留当前章会话，全书会话归「全部」
  const { filterConversationsByView } = await import('../src/components/ai/ConversationHistory')
  const sampleConvs = [
    { id: 'book', scope: 'book' as const },
    { id: 'current', scope: 'chapter' as const, chapterKey: '1:0:10' },
    { id: 'other', scope: 'chapter' as const, chapterKey: '2:10:5' }
  ]
  assert.deepEqual(
    filterConversationsByView(sampleConvs, 'all', '1:0:10').map((conv) => conv.id),
    ['book', 'current', 'other']
  )
  assert.deepEqual(
    filterConversationsByView(sampleConvs, 'chapter', '1:0:10').map((conv) => conv.id),
    ['current'],
    '「本章」不再把全书会话/其他章会话混进来'
  )
  assert.deepEqual(
    filterConversationsByView(sampleConvs, 'chapter', null).map((conv) => conv.id),
    ['current', 'other'],
    '章 key 未同步时只隐藏全书会话，不误杀本章会话'
  )

  // 工具卡片：成功且已结束默认收起（无「如何调用」正文）；失败卡有展开内容
  const { default: ToolTraceCard } = await import('../src/components/ai/ToolTraceCard')
  const successCard = renderToStaticMarkup(
    createElement(ToolTraceCard, {
      index: 1,
      trace: {
        name: 'web_search',
        ok: true,
        durationMs: 120,
        summary: '命中 2 条',
        arguments: '{"query":"x"}',
        result: '{"count":2}',
        phase: 'done'
      }
    })
  )
  assert.doesNotMatch(successCard, /如何调用/)
  const failedCard = renderToStaticMarkup(
    createElement(ToolTraceCard, {
      index: 1,
      trace: {
        name: 'web_search',
        ok: false,
        durationMs: 120,
        summary: '失败: 超时',
        arguments: '{"query":"x"}',
        result: '{"error":"超时"}',
        phase: 'done'
      }
    })
  )
  assert.match(failedCard, /如何调用/)

  // Markdown 普通 https 链接的 click handler 调用 window.open（静态标记断言）
  const { default: ChatMessages } = await import('../src/components/ai/ChatMessages')
  const msgWithLink: AiChatMessage[] = [
    {
      id: 'a-link',
      role: 'assistant',
      parts: [{ type: 'text', text: '参见 [示例](https://example.com) 页面' }],
      createdAt: '2026-08-13T00:00:00.000Z',
      status: 'complete'
    }
  ]
  const linkMarkup = renderToStaticMarkup(
    createElement(ChatMessages, { messages: msgWithLink })
  )
  assert.match(linkMarkup, /href="https:\/\/example\.com"/)

  // 推荐跟进问题：芯片渲染在气泡下方（消息行必须 flex-col，横向 flex 会把芯片挤到气泡右侧被裁掉）
  const msgWithSuggestions: AiChatMessage[] = [
    {
      id: 'a-sug',
      role: 'assistant',
      parts: [{ type: 'text', text: '回答内容' }],
      createdAt: '2026-08-23T00:00:00.000Z',
      status: 'complete',
      suggestions: ['这本书主要讲什么', '第1章讲了什么']
    }
  ]
  const sugMarkup = renderToStaticMarkup(
    createElement(ChatMessages, {
      messages: msgWithSuggestions,
      onSuggestion: () => undefined
    })
  )
  assert.match(sugMarkup, /这本书主要讲什么/)
  assert.match(sugMarkup, /第1章讲了什么/)
  assert.match(
    sugMarkup,
    /<div id="ai-msg-a-sug"[^>]*class="[^"]*group\/turn[^"]*flex-col/,
    '消息行必须是纵向 flex，否则追问芯片与气泡同排被挤出可视区'
  )

  console.log('  ok renders configuration guidance, Markdown messages, chat controls, and a resizable sidebar')

  // TurnNav：单问不显示，多问显示「本轮导航」+ Q 徽标；点击行带高亮类
  const { default: TurnNav } = await import('../src/components/ai/TurnNav')
  const singleTurn = renderToStaticMarkup(
    createElement(TurnNav, {
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '唯一问题' }] } as never]
    })
  )
  assert.equal(singleTurn, '', '少于两问不渲染导航')
  const multiTurn = renderToStaticMarkup(
    createElement(TurnNav, {
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: '第一个问题' }] } as never,
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '回答一' }] } as never,
        { id: 'u2', role: 'user', parts: [{ type: 'text', text: '第二个问题' }] } as never,
        { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: '回答二' }] } as never
      ]
    })
  )
  assert.match(multiTurn, /本轮导航 · 2 问/)
  assert.doesNotMatch(multiTurn, /Q1/, '导航默认折叠，Q 列表展开后才渲染')
  console.log('  ok TurnNav hidden below two turns and shows turn count header when multi-turn')

  // 书内面板空态回归：文案与启动芯片保持书内语境
  const bookEmpty = renderToStaticMarkup(
    createElement(ChatMessages, { messages: [], onStarter: () => undefined })
  )
  assert.match(bookEmpty, /开始对话/)
  assert.match(bookEmpty, /这一章在讲什么？/)

  // 全库对话页（standalone 变体）：空态去书化 + 限宽居中列 + 无侧栏拖宽
  const globalEmpty = renderToStaticMarkup(
    createElement(AiChatPanelContent, {
      messages: [],
      isStreaming: false,
      isConfigured: true,
      onSend: async () => true,
      onCancel: async () => undefined,
      onClear: async () => undefined,
      variant: 'global',
      onNewConversation: () => undefined
    })
  )
  assert.match(globalEmpty, /全库问答/)
  assert.match(globalEmpty, /和整座书架聊一聊/, '全库页欢迎区专属标题')
  assert.match(globalEmpty, /跨书比对观点/, '欢迎区说明跨书检索能力')
  assert.match(globalEmpty, /总结一下我全部藏书各自的主题/, '空态提问卡用全库向示例问题')
  assert.doesNotMatch(
    globalEmpty,
    /这一章在讲什么/,
    '全库页不得出现书内示例问题（无书上下文，发出即垃圾问题）'
  )
  assert.doesNotMatch(globalEmpty, /可提问当前章节/)
  assert.doesNotMatch(globalEmpty, /问问这本书/, '全库页输入占位去书化')
  assert.doesNotMatch(
    globalEmpty,
    /aria-label="调整 AI 助手宽度"/,
    '全库页是独立页，不提供侧栏拖宽'
  )
  assert.match(globalEmpty, /max-w-3xl/, '全库页主内容限宽居中')

  // 源级契约（⋯菜单为闭合下拉，SSR 不可见）：
  const panelSource = await readFile(join(process.cwd(), 'src/components/ai/AiChatPanel.tsx'), 'utf8')
  assert.match(
    panelSource,
    /variant !== 'global' && \(\s*<>\s*<div className="flex items-center justify-between gap-2 px-2 py-1">/,
    '书内「知识库」行只在 book 变体渲染（全库页无「当前在读的书」语境）'
  )
  assert.match(
    panelSource,
    /if \(standalone\) chatInputRef\.current\?\.focus\(\)/,
    '全库页挂载即聚焦输入框'
  )

  console.log('  ok global chat page: de-booked empty state, centered column, no book KB row')
  console.log('AI components result: 1 passed')
}

void run()
