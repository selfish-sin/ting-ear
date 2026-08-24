# Wave 1: 地基 — 零件库 + 窗框 + IA

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地共用 UI 零件，侧栏通顶并改信息架构，实心按钮白字，删除书/清历史改用应用内确认框。

**Architecture:** 纯函数（nav flag、空状态以后会用）放 `src/utils/`。可视零件放 `src/components/ui/`。`App.tsx` 改成 `flex-row`：侧栏通顶，TitleBar 只盖主区。

**Tech Stack:** 同总计划。测试：`node --import tsx tests/<file>.test.ts`

## Global Constraints

见 `docs/superpowers/plans/2026-08-23-frontend-productization.md`。本波不改书架封面点击、不改 AI 输入卡。

## File Structure

**New:**
- `src/utils/navChrome.ts`
- `src/components/ui/Switch.tsx`
- `src/components/ui/EmptyState.tsx`
- `src/components/ui/ConfirmDialog.tsx`
- `src/components/ui/SegmentedControl.tsx`
- `src/components/ui/AppSelect.tsx`
- `src/components/ui/PageToolbar.tsx`
- `tests/navChrome.test.ts`
- `tests/uiPrimitives.test.ts`

**Modify:**
- `src/components/settings/primitives.tsx` — `SettingsSwitch` 转调 `Switch`
- `src/components/ui/ContextMenu.tsx` — `submenu?: ContextMenuItem[]`
- `src/components/SideNav.tsx`
- `src/App.tsx` — 布局
- `src/components/TitleBar.tsx` — 窗控 `w-11`
- `src/components/Toast.tsx` — `z-toast`
- `src/components/BookShelf.tsx` — 删除书 ConfirmDialog
- `src/components/HistoryView.tsx` — 清历史 ConfirmDialog
- `src/components/ai/AiChatPanel.tsx` — 删对话 ConfirmDialog（只换壳，不改对话布局）
- 全 `src/`：`bg-primary text-[rgb(var(--on-primary-rgb))]` → `bg-primary text-white`（实心按钮）

---

### Task 1: navChrome 纯函数

**Files:**
- Create: `src/utils/navChrome.ts`
- Test: `tests/navChrome.test.ts`

**Interfaces:**
- Produces:
  - `NAV_EXPANDED_KEY = 'ting-ear-nav-expanded'`
  - `NAV_TOOLS_OPEN_KEY = 'ting-ear-nav-tools-open'`
  - `readBoolFlag(key: string, fallback: boolean, storage?: Pick<Storage, 'getItem'> | null): boolean`
  - `writeBoolFlag(key: string, value: boolean, storage?: Pick<Storage, 'setItem'> | null): void`
  - `isToolView(view: string): boolean` — `quicktext | textclean | logs`
  - `TOOL_VIEWS` 常量

- [ ] **Step 1: Write the failing test**

Create `tests/navChrome.test.ts`:

```ts
import assert from 'node:assert/strict'
import {
  NAV_EXPANDED_KEY,
  NAV_TOOLS_OPEN_KEY,
  isToolView,
  readBoolFlag,
  writeBoolFlag
} from '../src/utils/navChrome'

const mem = new Map<string, string>()
const storage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => {
    mem.set(k, v)
  }
}

function run(): void {
  assert.equal(NAV_EXPANDED_KEY, 'ting-ear-nav-expanded')
  assert.equal(NAV_TOOLS_OPEN_KEY, 'ting-ear-nav-tools-open')
  assert.equal(isToolView('logs'), true)
  assert.equal(isToolView('quicktext'), true)
  assert.equal(isToolView('textclean'), true)
  assert.equal(isToolView('shelf'), false)
  assert.equal(isToolView('player'), false)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, false, storage), false)
  writeBoolFlag(NAV_EXPANDED_KEY, true, storage)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, false, storage), true)
  writeBoolFlag(NAV_EXPANDED_KEY, false, storage)
  assert.equal(readBoolFlag(NAV_EXPANDED_KEY, true, storage), false)
  assert.equal(readBoolFlag('missing', true, storage), true)
  assert.equal(readBoolFlag('x', false, null), false)
  console.log('ok navChrome')
}

run()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx tests/navChrome.test.ts`

Expected: FAIL — `Cannot find module '../src/utils/navChrome'`

- [ ] **Step 3: Write minimal implementation**

Create `src/utils/navChrome.ts`:

```ts
export const NAV_EXPANDED_KEY = 'ting-ear-nav-expanded'
export const NAV_TOOLS_OPEN_KEY = 'ting-ear-nav-tools-open'

export const TOOL_VIEWS = ['quicktext', 'textclean', 'logs'] as const

export function isToolView(view: string): boolean {
  return (TOOL_VIEWS as readonly string[]).includes(view)
}

type Reader = Pick<Storage, 'getItem'>
type Writer = Pick<Storage, 'setItem'>

export function readBoolFlag(
  key: string,
  fallback: boolean,
  storage: Reader | null = typeof localStorage === 'undefined' ? null : localStorage
): boolean {
  if (!storage) return fallback
  try {
    const raw = storage.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
    return fallback
  } catch {
    return fallback
  }
}

export function writeBoolFlag(
  key: string,
  value: boolean,
  storage: Writer | null = typeof localStorage === 'undefined' ? null : localStorage
): void {
  if (!storage) return
  try {
    storage.setItem(key, value ? 'true' : 'false')
  } catch {
    /* ignore quota / private mode */
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx tests/navChrome.test.ts`

Expected: `ok navChrome`

- [ ] **Step 5: Commit**

```bash
git add src/utils/navChrome.ts tests/navChrome.test.ts
git commit -m "feat: navChrome localStorage helpers for sidebar IA"
```

---

### Task 2: Switch / EmptyState / ConfirmDialog / SegmentedControl

**Files:**
- Create: `src/components/ui/Switch.tsx`
- Create: `src/components/ui/EmptyState.tsx`
- Create: `src/components/ui/ConfirmDialog.tsx`
- Create: `src/components/ui/SegmentedControl.tsx`
- Test: `tests/uiPrimitives.test.ts`
- Modify: `src/components/settings/primitives.tsx` — `SettingsSwitch` 改为从 `Switch` 再导出

**Interfaces:**
- Produces:
```ts
export function Switch(props: {
  on: boolean
  onChange: (v: boolean) => void
  label?: string
}): JSX.Element

export function EmptyState(props: {
  icon?: React.ReactNode
  title: string
  description?: string
  action?: React.ReactNode
}): JSX.Element

export function ConfirmDialog(props: {
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  checkboxLabel?: string
  checkboxChecked?: boolean
  onCheckboxChange?: (v: boolean) => void
  onConfirm: () => void
  onCancel: () => void
}): JSX.Element | null

export function SegmentedControl<T extends string>(props: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: string }>
  ariaLabel?: string
}): JSX.Element
```

- [ ] **Step 1: Write the failing test**

Create `tests/uiPrimitives.test.ts`:

```ts
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EmptyState } from '../src/components/ui/EmptyState'
import { Switch } from '../src/components/ui/Switch'
import { ConfirmDialog } from '../src/components/ui/ConfirmDialog'
import { SegmentedControl } from '../src/components/ui/SegmentedControl'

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
  console.log('ok uiPrimitives')
}

run()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx tests/uiPrimitives.test.ts`

Expected: FAIL — modules not found

- [ ] **Step 3: Write the four components**

`Switch.tsx`：从 `settings/primitives.tsx` 的 `SettingsSwitch` 原样搬过来（`h-5 w-9`、开=bg-primary），export `Switch`。

`EmptyState.tsx`：居中 flex col；图标容器 `h-12 w-12 rounded-2xl bg-primary/10`；`title` 用 `text-base font-semibold`；`description` 用 `text-sm text-gray-400`；`action` 可选。

`ConfirmDialog.tsx`：`open===false` 返回 `null`。否则 `fixed inset-0 z-modal` 遮罩 `bg-black/50` 点遮罩调用 `onCancel`。面板 `panel-surface rounded-2xl max-w-md p-5`。Esc 关闭（`useEffect` keydown）。确认按钮：`danger` 时红底白字，否则 `btn-primary`（白字）。有 `checkboxLabel` 时用 `Switch` 或原生 checkbox 一行。取消按钮 `btn-secondary`。

`SegmentedControl.tsx`：灰底 `rounded-xl p-0.5 bg-black/5 dark:bg-white/5`；选中项白底 `shadow-soft`。`role="group"`。

然后改 `primitives.tsx`：删除本地 `SettingsSwitch` 实现，改为：

```ts
export { Switch as SettingsSwitch } from '../ui/Switch'
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx tests/uiPrimitives.test.ts`

Expected: `ok uiPrimitives`

再跑：`node --import tsx tests/settingsCatalog.test.ts`（若存在）确认 settings 未坏。

- [ ] **Step 5: Commit**

```bash
git add src/components/ui/Switch.tsx src/components/ui/EmptyState.tsx src/components/ui/ConfirmDialog.tsx src/components/ui/SegmentedControl.tsx src/components/settings/primitives.tsx tests/uiPrimitives.test.ts
git commit -m "feat: shared Switch EmptyState ConfirmDialog SegmentedControl"
```

---

### Task 3: AppSelect + PageToolbar + ContextMenu submenu

**Files:**
- Create: `src/components/ui/AppSelect.tsx`
- Create: `src/components/ui/PageToolbar.tsx`
- Modify: `src/components/ui/ContextMenu.tsx`
- Test: `tests/contextMenuComponents.test.ts`（扩展）+ `tests/uiPrimitives.test.ts`（追加 AppSelect / PageToolbar 断言）

**Interfaces:**
- Produces:
```ts
export function AppSelect<T extends string>(props: {
  value: T
  onChange: (v: T) => void
  options: Array<{ value: T; label: string }>
  ariaLabel?: string
  className?: string
}): JSX.Element

export function PageToolbar(props: {
  left?: React.ReactNode
  right?: React.ReactNode
}): JSX.Element

export interface ContextMenuItem {
  id: string
  label: string
  icon?: ReactNode
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  submenu?: ContextMenuItem[]
  onSelect: () => void | Promise<void>
}
```

无 submenu 时渲染与现在完全一致（现有测试必须仍过）。

有 `submenu` 的项：`role="menuitem"` + `aria-haspopup="menu"`，右侧 `ChevronRight`。点击/悬停不立刻 `onRequestClose`；在右侧 portal 再画一层 `ContextMenuSurface`（或同文件内 `Submenu`）。子项点击才 close + `onSelect`。

SSR 测 submenu：markup 含父项 label「更多」和 `aria-haspopup`。子菜单默认未展开时可以不出现子项 label。

AppSelect 关闭态：按钮显示当前 option 的 label，不要用原生 `<select>`。

PageToolbar：`panel-chrome flex items-center gap-3 px-4 py-2.5 border-b ...`；左 `flex-1 min-w-0`，右 `flex items-center gap-2`。

- [ ] **Step 1: Extend tests**

在 `tests/uiPrimitives.test.ts` 追加：

```ts
import { AppSelect } from '../src/components/ui/AppSelect'
import { PageToolbar } from '../src/components/ui/PageToolbar'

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

const bar = renderToStaticMarkup(
  React.createElement(PageToolbar, {
    left: React.createElement('span', null, '书签'),
    right: React.createElement('button', { type: 'button' }, '清空')
  })
)
assert.match(bar, /书签/)
assert.match(bar, /清空/)
```

在 `tests/contextMenuComponents.test.ts` 追加一组带 `submenu` 的 groups，断言 markup 含 `aria-haspopup` 和「更多」。

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import tsx tests/uiPrimitives.test.ts`

Expected: FAIL — AppSelect / PageToolbar missing

- [ ] **Step 3: Implement**

AppSelect 用按钮 + `AnchoredDropdown`（`src/components/ui/AnchoredDropdown.tsx`）。记录 `getBoundingClientRect` 到 `anchor`。面板项 `onClick` → `onChange` + close。

ContextMenu：`ContextMenuItem` 加可选 `submenu`。`ContextMenuSurface` 里若 `item.submenu?.length`，渲染带子菜单的项；否则保持原按钮逻辑。子菜单定位：父项 `getBoundingClientRect` 右侧，失败则左侧。`onSelect` 空函数可给父项（点父项只展开）。

- [ ] **Step 4: Run tests**

```
node --import tsx tests/uiPrimitives.test.ts
node --import tsx tests/contextMenuComponents.test.ts
```

Expected: both ok

- [ ] **Step 5: Commit**

```bash
git add src/components/ui/AppSelect.tsx src/components/ui/PageToolbar.tsx src/components/ui/ContextMenu.tsx tests/uiPrimitives.test.ts tests/contextMenuComponents.test.ts
git commit -m "feat: AppSelect PageToolbar and context submenu"
```

---

### Task 4: 实心按钮白字

**Files:**
- Modify: every `src/**/*.tsx` that uses `bg-primary text-[rgb(var(--on-primary-rgb))]` on a **button** → `bg-primary text-white`
- 勾选框（BookGridCard 选中勾）也改白字，对比度才够
- ModeSwitch / AiPlaybackCapsule 播放圆钮同样白字
- 不要改 CSS 变量 `--on-primary-rgb` 本身（深色图标场景仍可用）
- `.btn-primary` 已是 `text-white`，不要动反

- [ ] **Step 1: Write a grep-style test**

在 `tests/uiPrimitives.test.ts` 末尾不必强依赖全仓库。改完后手工：

Run: 在 `src` 下搜索 `bg-primary text-[rgb(var(--on-primary-rgb))]`

Expected: 0 处（或仅注释）

- [ ] **Step 2: Replace**

把上述 class 换成 `bg-primary text-white`。发送钮、主 CTA、选中 ModeSwitch、播放圆钮都换。

- [ ] **Step 3: Run**

`node --import tsx tests/uiPrimitives.test.ts`

- [ ] **Step 4: Commit**

```bash
git add src
git commit -m "fix: solid primary buttons use white foreground"
```

---

### Task 5: SideNav IA

**Files:**
- Modify: `src/components/SideNav.tsx`
- Modify: `src/App.tsx` — 传入 `settingsOpen?: boolean` 以便设置项高亮（或 SideNav 自己不需要，App 加 prop `settingsActive`）
- Test: `tests/sideNav.test.ts`

**Interfaces:**
- SideNav props 增加：`settingsActive?: boolean`、`currentBookTitle?: string`
- 有 `currentBookId` 才渲染「正在读」（label 展开时用 `currentBookTitle` 截断，否则「正在读」）
- 没书不渲染该按钮（不要 disabled）
- 「我的」：书签、历史（分组小标题仅 expanded）
- 「工具」折叠：`readBoolFlag(NAV_TOOLS_OPEN_KEY, false)`；若 `isToolView(currentView)` 则视为打开
- 展开宽度 `w-52`，收起 `w-14`；`writeBoolFlag(NAV_EXPANDED_KEY, next)`
- Logo 行：收起居中，展开左对齐 + 「听伴」文字。不要 inline style 覆盖 justify

- [ ] **Step 1: Write `tests/sideNav.test.ts`**

用 `renderToStaticMarkup` 渲染 `SideNav`：

```ts
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import SideNav from '../src/components/SideNav'
```

注意 SideNav 读 `useBookStore`。不要在测试里硬连真实 store。若 store 在 import 时就要 window，测试会炸。

**若 SideNav 无法 SSR：** 不要为测 UI 去 mock 整个 zustand。改为把纯展示抽成 `SideNavView`：

```ts
export function SideNavView(props: {
  expanded: boolean
  toolsOpen: boolean
  currentView: string
  currentBookTitle: string | null
  settingsActive: boolean
  onViewChange: (v: string) => void
  onOpenSettings: () => void
  onToggleExpanded: () => void
  onToggleTools: () => void
}): JSX.Element
```

`SideNav` 包一层读 store + localStorage，把 props 传给 `SideNavView`。测试只测 `SideNavView`。

断言：
- `currentBookTitle===null` 的 markup **不含**「正在读」
- `currentBookTitle==='红楼梦'` 含「正在读」或「红楼梦」
- 默认 `toolsOpen=false` 且 currentView=shelf：不含「清洗格式」文字（折叠）
- `toolsOpen=true`：含「快速文本」「清洗格式」「日志」
- `settingsActive`：设置按钮带 `nav-item-active`

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement SideNavView + SideNav**

导航文案：书架 / 正在读 / 书签 / 历史 / 快速文本 / 清洗格式 / 日志 / 设置 / 收起|展开。工具分组标题「工具」，我的分组标题「我的」（仅 expanded 显示 `text-[11px] text-gray-400 px-3`）。

- [ ] **Step 4: Pass tests**

- [ ] **Step 5: Commit**

```bash
git add src/components/SideNav.tsx tests/sideNav.test.ts
git commit -m "feat: sidebar IA with reading + folded tools"
```

---

### Task 6: App 通顶布局 + TitleBar + Toast z-index

**Files:**
- Modify: `src/App.tsx` 根布局
- Modify: `src/components/TitleBar.tsx`
- Modify: `src/components/Toast.tsx` — `z-50` → `z-toast`
- Modify: `CONTEXT.md` 播放器 UI 约定那一段（侧栏通顶）

**布局目标：**

```tsx
<div className="h-screen w-screen flex overflow-hidden bg-transparent relative isolate">
  <AppBackground />
  <div className={immersive ? 'w-0 ...' : 'contents or flex'}>
    <SideNav settingsActive={settingsOpen} currentBookTitle={currentBook?.title ?? null} ... />
  </div>
  <div className="flex-1 flex flex-col min-w-0 min-h-0">
    <TitleBar ... />
    <div className="flex-1 flex flex-col overflow-hidden min-h-0">
      {/* 现有视图 */}
    </div>
  </div>
  ...
</div>
```

现在是 `flex-col` + TitleBar 全宽再 `flex-1 flex` 侧栏。改成 **外层 flex-row**。

TitleBar：非沉浸 `h-8`；三个窗控都 `w-11`；关闭 `w-11`（现在关闭是 `w-12`）。还原图标只用一套 `Copy` + `scaleX(-1)`。

沉浸逻辑保持：侧栏 `w-0`，TitleBar 透明窗控。

- [ ] **Step 1: 实现布局**（没有好测的纯函数，手工对照）

- [ ] **Step 2: typecheck**

Run: `npm run typecheck`

Expected: 通过

- [ ] **Step 3: Commit**

```bash
git add src/App.tsx src/components/TitleBar.tsx src/components/Toast.tsx CONTEXT.md
git commit -m "feat: sidebar full-height chrome and toast z-index"
```

---

### Task 7: ConfirmDialog 接入删除书 / 删专辑 / 清历史 / 删对话

**Files:**
- Modify: `src/components/BookShelf.tsx` `handleDeleteBook`
- Modify: `src/components/HistoryView.tsx` `handleClear`
- Modify: `src/components/ai/AiChatPanel.tsx` 里 `window.confirm('确定删除当前这次对话？')`

**删除书：** 一个 `ConfirmDialog`
- title: `删除《${book.title}》`
- description: `进度和书签将一并清除。`
- checkboxLabel: `同时删除远程知识库源`
- danger
- 确认后保持现有顺序：若勾选先 `window.api.kbRemoveBook`（失败仅 warn 不阻断，与现状一致），再 `window.api.deleteBook`，最后 store 的 `removeBook(book.id)`。注意：`kbRemoveBook`/`deleteBook` 是 IPC 不是 store 函数；`removeBook` 内部会再调一次 `deleteBook`，外部不要重复调
- 取消则关对话框，不删

批量删除同样改成一个对话框 + checkbox，不要 `confirm` 两次。

清历史：title `清空收听历史`，description `此操作不可撤销。`，danger，无 checkbox。

删专辑：title `删除专辑「${title}」`，description `专辑内的书籍不会被删除，只是移出该专辑。`，无 checkbox。

删对话：title `删除当前对话`，description `只删这一次，不影响其它会话。`

本波不要改封面点击。

- [ ] **Step 1: 确认 `src` 里这几处（删书/批量删/删专辑/清历史/删对话）不再调用 `confirm(` / `window.confirm`**

- [ ] **Step 2: 实现 state**（`deleteTarget: BookData | null` 等）+ 渲染 `ConfirmDialog`

- [ ] **Step 3: typecheck**

- [ ] **Step 4: Commit**

```bash
git add src/components/BookShelf.tsx src/components/HistoryView.tsx src/components/ai/AiChatPanel.tsx
git commit -m "feat: in-app confirm for delete book, history, conversation"
```

---

Wave 1 完成标准：`npm test` 全绿（至少新测试 + contextMenu + settingsCatalog）；`npm run typecheck` 过；打开 App 侧栏通顶、工具默认收起、有书才见「正在读」。
