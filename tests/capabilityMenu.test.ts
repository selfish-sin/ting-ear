import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

async function run(): Promise<void> {
  console.log('\nCapabilityMenu')
  const { CapabilityMenu } = await import('../src/components/ai/CapabilityMenu')

  const base = {
    retrieval: false,
    nmem: false,
    web: false,
    academic: false,
    mcp: false,
    forceMode: 'none',
    forceDisabled: false,
    academicRoundDisabled: false,
    onToggleRetrieval: () => undefined,
    onToggleNmem: () => undefined,
    onToggleWeb: () => undefined,
    onToggleAcademic: () => undefined,
    onToggleMcp: () => undefined,
    onForceMode: () => undefined
  } as const

  const markup = renderToStaticMarkup(createElement(CapabilityMenu, base))

  // 本轮两项按钮 + 分组标题
  assert.match(markup, /先查资料再答/)
  assert.match(markup, /先查论文/)
  // 禁止出现「强制」
  assert.doesNotMatch(markup, /强制/)
  // 默认能力首项
  assert.match(markup, /书内检索/)

  // 两个组标题
  assert.match(markup, /默认能力/)
  assert.match(markup, /本轮/)

  // 默认能力五项都在
  assert.match(markup, /记忆库/)
  assert.match(markup, /联网/)
  assert.match(markup, /学术检索/)
  assert.match(markup, /MCP/)

  // 本轮两个按钮都是 aria-pressed，初始 none 时都为 false
  assert.match(markup, /aria-pressed="false"/)
  assert.equal((markup.match(/aria-pressed="false"/g) ?? []).length, 2)

  // forceMode: any → 先查资料再答 pressed
  const anyMode = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forceMode: 'any' })
  )
  assert.match(anyMode, /aria-pressed="true"/)
  // academic → 先查论文 pressed（同一时刻只有一项）
  const academicMode = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forceMode: 'academic' })
  )
  assert.match(academicMode, /aria-pressed="true"/)

  // 禁用态：forceDisabled 只禁用先查资料再答，academicRoundDisabled 只禁用先查论文
  const disabled = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forceDisabled: true, academicRoundDisabled: true })
  )
  assert.match(disabled, /disabled/)

  // 默认能力用 role="switch"（Switch 组件）
  assert.match(markup, /role="switch"/)
  assert.equal((markup.match(/role="switch"/g) ?? []).length, 5)

  console.log('  ok copy, force-mode aria-pressed, disabled props, 5 switches')
  console.log('CapabilityMenu result: 1 passed')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
