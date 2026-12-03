import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ForceCallMode } from '../src/stores/aiStore'

async function run(): Promise<void> {
  console.log('\nCapabilityMenu')
  const { CapabilityMenu } = await import('../src/components/ai/CapabilityMenu')

  const base = {
    retrieval: true,
    web: false,
    academic: false,
    mcp: false,
    forced: [] as ForceCallMode[],
    forceDisabled: false,
    academicForceDisabled: false,
    onToggleRetrieval: () => undefined,
    onToggleWeb: () => undefined,
    onToggleAcademic: () => undefined,
    onToggleMcp: () => undefined,
    onToggleForce: () => undefined
  }

  const markup = renderToStaticMarkup(createElement(CapabilityMenu, base))

  // 单列表：4 个能力行（远程 nmem 已停用，无该入口）
  assert.match(markup, /书内检索/)
  assert.match(markup, /始终开启/)
  assert.doesNotMatch(markup, /知识库（NMEM）/)
  assert.match(markup, /联网/)
  assert.match(markup, /学术检索/)
  assert.match(markup, /MCP/)
  assert.match(markup, /自动可用/)

  // 全库变体：第一行换「全库检索」且不含书内检索
  const globalMarkup = renderToStaticMarkup(createElement(CapabilityMenu, { ...base, variant: 'global' }))
  assert.match(globalMarkup, /全库检索/)
  assert.doesNotMatch(globalMarkup, /书内检索/)
  assert.equal((globalMarkup.match(/aria-pressed="false"/g) ?? []).length, 3, 'global variant keeps 3 force buttons')

  // 说明行：默认自动调用 + 强制
  assert.match(markup, /默认自动调用/)
  assert.match(markup, /强制/)

  // 3 个强制按钮（书内/联网/学术；MCP 无按钮），初始全部未按下
  assert.equal((markup.match(/aria-pressed="false"/g) ?? []).length, 3)
  assert.equal((markup.match(/aria-pressed="true"/g) ?? []).length, 0)

  // forced 集合：web → 只有联网按下；多开 → 对应个数按下（同一列表互不排斥）
  const webForced = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forced: ['web'] })
  )
  assert.equal((webForced.match(/aria-pressed="true"/g) ?? []).length, 1)
  const multiForced = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forced: ['web', 'academic', 'book'] })
  )
  assert.equal((multiForced.match(/aria-pressed="true"/g) ?? []).length, 3)

  // 禁用态：forceDisabled 全禁用；academicForceDisabled 额外禁用学术
  const disabled = renderToStaticMarkup(
    createElement(CapabilityMenu, { ...base, forceDisabled: true, academicForceDisabled: true })
  )
  assert.match(disabled, /disabled/)

  console.log('  ok single list, 3 force buttons aria-pressed, disabled props')
  console.log('CapabilityMenu result: 1 passed')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
