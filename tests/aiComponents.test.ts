import assert from 'node:assert/strict'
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

  // 输入行：圆钮发送 + 已开能力一行 + 快捷键提示
  // 「强制/学术」按钮已挪进 [+] 能力菜单（默认收起，SSR 不渲染）——不保留旧按钮来迁就旧断言
  assert.match(configured, /Enter 发送/)
  assert.match(configured, /书内 · 联网/)
  assert.doesNotMatch(configured, /强制/)
  assert.doesNotMatch(configured, /记忆库/)
  assert.doesNotMatch(configured, /aria-pressed="false"/)

  // 顶栏：当前章名 + 「本章对话」副行；工具收敛为 新建/历史/⋯/收起
  assert.match(configured, /第二章 测试/)
  assert.match(configured, /本章对话/)
  assert.match(configured, /aria-label="更多"/)

  // 历史下拉里不再有「全书问答」按钮文案
  const history = renderToStaticMarkup(
    createElement((await import('../src/components/ai/ConversationHistory')).default, {})
  )
  assert.doesNotMatch(history, /全书问答/)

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

  console.log('  ok renders configuration guidance, Markdown messages, chat controls, and a resizable sidebar')
  console.log('AI components result: 1 passed')
}

void run()
