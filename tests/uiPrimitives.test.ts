import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EmptyState } from '../src/components/ui/EmptyState'
import { Switch } from '../src/components/ui/Switch'
import { ConfirmDialog } from '../src/components/ui/ConfirmDialog'
import { SegmentedControl } from '../src/components/ui/SegmentedControl'
import { AppSelect } from '../src/components/ui/AppSelect'
import { PageToolbar } from '../src/components/ui/PageToolbar'

function run(): void {
  const empty = renderToStaticMarkup(
    React.createElement(EmptyState, {
      title: '书架还是空的',
      description: '拖入电子书',
      action: React.createElement('button', { type: 'button' }, '导入书籍')
    })
  )
  assert.match(empty, /书架还是空的/)
  assert.match(empty, /拖入电子书/)
  assert.match(empty, /导入书籍/)

  const sw = renderToStaticMarkup(
    React.createElement(Switch, { on: true, onChange: () => undefined, label: '书内检索' })
  )
  assert.match(sw, /role="switch"/)
  assert.match(sw, /aria-checked="true"/)

  const closed = renderToStaticMarkup(
    React.createElement(ConfirmDialog, {
      open: false,
      title: '删除书籍',
      onConfirm: () => undefined,
      onCancel: () => undefined
    })
  )
  assert.equal(closed, '')

  const open = renderToStaticMarkup(
    React.createElement(ConfirmDialog, {
      open: true,
      title: '删除《示例》',
      description: '进度和书签将一并清除。',
      danger: true,
      checkboxLabel: '同时删除远程知识库源',
      checkboxChecked: false,
      confirmLabel: '删除',
      onConfirm: () => undefined,
      onCancel: () => undefined,
      onCheckboxChange: () => undefined
    })
  )
  assert.match(open, /删除《示例》/)
  assert.match(open, /同时删除远程知识库源/)
  assert.match(open, /role="dialog"/)
  assert.match(open, /tabindex="-1"/)

  const seg = renderToStaticMarkup(
    React.createElement(SegmentedControl, {
      value: 'grid',
      onChange: () => undefined,
      options: [
        { value: 'grid', label: '网格' },
        { value: 'list', label: '列表' }
      ]
    })
  )
  assert.match(seg, /网格/)
  assert.match(seg, /列表/)
  // 选中项与 ModeSwitch 一致：实心主色白字，避免白底白字
  assert.match(seg, /bg-primary/)
  assert.match(seg, /text-white/)

  const selectMarkup = renderToStaticMarkup(
    React.createElement(AppSelect, {
      value: 'recent',
      onChange: () => undefined,
      options: [
        { value: 'recent', label: '最近阅读' },
        { value: 'title', label: '书名' }
      ]
    })
  )
  assert.match(selectMarkup, /最近阅读/)
  assert.doesNotMatch(selectMarkup, /<select/)
  assert.match(selectMarkup, /aria-haspopup="listbox"/)

  const bar = renderToStaticMarkup(
    React.createElement(PageToolbar, {
      left: React.createElement('span', null, '书签'),
      right: React.createElement('button', { type: 'button' }, '清空')
    })
  )
  assert.match(bar, /书签/)
  assert.match(bar, /清空/)
  console.log('ok uiPrimitives')
}

run()
