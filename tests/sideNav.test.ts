import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SideNavView } from '../src/components/SideNavView'

interface RenderProps {
  expanded?: boolean
  toolsOpen?: boolean
  currentView?: string
  currentBookTitle?: string | null
  settingsActive?: boolean
}

/** SSR 渲染纯展示 SideNavView（不依赖 store / localStorage / window） */
function render(props: RenderProps): string {
  return renderToStaticMarkup(
    React.createElement(SideNavView, {
      expanded: props.expanded ?? true,
      toolsOpen: props.toolsOpen ?? false,
      currentView: props.currentView ?? 'shelf',
      currentBookTitle: props.currentBookTitle ?? null,
      settingsActive: props.settingsActive ?? false,
      onViewChange: () => undefined,
      onOpenSettings: () => undefined,
      onToggleExpanded: () => undefined,
      onToggleTools: () => undefined
    })
  )
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function run(): void {
  // 没有当前书 → 不渲染「正在读」按钮（不 disabled，而是干脆不出现）
  const noBook = render({ currentBookTitle: null })
  assert.equal(noBook.includes('正在读'), false)

  // 有当前书 → 渲染「正在读」（label 展开时用书名截断）
  const withBook = render({ currentBookTitle: '红楼梦', currentView: 'player' })
  assert.match(withBook, /正在读|红楼梦/)
  assert.equal(withBook.includes('disabled'), false)

  // 工具折叠（默认 toolsOpen=false，currentView=shelf）→ 不含工具项
  const toolsClosed = render({ toolsOpen: false, currentView: 'shelf' })
  assert.equal(toolsClosed.includes('快速文本'), false)

  // 工具展开 → 含「快速文本」「日志」（「清洗格式」页已删除）
  const toolsOpen = render({ toolsOpen: true, currentView: 'logs' })
  assert.match(toolsOpen, /快速文本/)
  assert.match(toolsOpen, /日志/)
  assert.equal(toolsOpen.includes('清洗格式'), false)

  // settingsActive → 设置按钮带 nav-item-active（书架当前页也会 active，数量应多一个）
  const settingsOff = render({ settingsActive: false, currentView: 'shelf' })
  const settingsOn = render({ settingsActive: true, currentView: 'shelf' })
  assert.ok(settingsOn.includes('nav-item-active'))
  assert.ok(
    count(settingsOn, 'nav-item-active') > count(settingsOff, 'nav-item-active'),
    'settingsActive 应让设置按钮额外多一个 nav-item-active'
  )

  // 宽度：展开 w-52 / 收起 w-14
  assert.match(render({ expanded: true }), /w-52/)
  assert.match(render({ expanded: false }), /w-14/)

  console.log('ok sideNav')
}

run()
