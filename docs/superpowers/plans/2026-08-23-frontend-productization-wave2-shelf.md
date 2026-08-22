# Wave 2: 书架

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 点封面打开书；工具条一行；空态三分支；卡片默认安静；继续阅读最多 3 本；右键一级 ≤6 项。

**Architecture:** 文案/空态判断抽纯函数，避免 1650 行 `BookShelf.tsx` 里塞一堆 if。封面点击只改 handler，不改导入。

**Tech Stack:** 同总计划。必须先完成 Wave 1（EmptyState / AppSelect / SegmentedControl / ContextMenu submenu）。

## Global Constraints

见总计划。不改 albumStore / bookStore 语义。不重写虚拟列表，只改卡片点击和估高无关的 UI。

## File Structure

**New:**
- `src/utils/shelfCopy.ts`
- `tests/shelfCopy.test.ts`

**Modify:**
- `src/components/bookshelf/BookGridCard.tsx`
- `src/components/bookshelf/BookListRow.tsx`
- `src/components/bookshelf/ContinueReadingCard.tsx` 或 BookShelf 内横滑容器
- `src/components/bookshelf/BatchActionBar.tsx`
- `src/components/BookShelf.tsx`

---

### Task 1: shelfCopy 纯函数

**Files:**
- Create: `src/utils/shelfCopy.ts`
- Test: `tests/shelfCopy.test.ts`

**Interfaces:**
```ts
export type ShelfEmptyKind = 'library' | 'album' | 'search'

export function resolveShelfEmptyKind(opts: {
  displayCount: number
  searchKeyword: string
  activeAlbumId: string | null
}): ShelfEmptyKind | null

export function formatBookProgress(chapterTitle: string | undefined, percent: number): string
```

规则：
- `displayCount > 0` → `null`
- `searchKeyword.trim()` 非空 → `'search'`
- `activeAlbumId` 非空 → `'album'`
- 否则 `'library'`
- 进度：有章名 → `${chapterTitle} · ${Math.round(percent)}%`；否则 `已读 ${Math.round(percent)}%`
- **禁止**出现「句」

- [ ] **Step 1: Write `tests/shelfCopy.test.ts`**

```ts
import assert from 'node:assert/strict'
import { formatBookProgress, resolveShelfEmptyKind } from '../src/utils/shelfCopy'

assert.equal(resolveShelfEmptyKind({ displayCount: 3, searchKeyword: '', activeAlbumId: null }), null)
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: 'xyz', activeAlbumId: null }), 'search')
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: '', activeAlbumId: 'alb-1' }), 'album')
assert.equal(resolveShelfEmptyKind({ displayCount: 0, searchKeyword: '', activeAlbumId: null }), 'library')
assert.equal(formatBookProgress('第十二章', 12.4), '第十二章 · 12%')
assert.equal(formatBookProgress(undefined, 0), '已读 0%')
assert.equal(formatBookProgress('', 100).includes('句'), false)
console.log('ok shelfCopy')
```

- [ ] **Step 2: Fail** — module missing

- [ ] **Step 3: Implement `shelfCopy.ts`**

- [ ] **Step 4: Pass** `node --import tsx tests/shelfCopy.test.ts`

- [ ] **Step 5: Commit** `feat: shelf empty-kind and progress copy helpers`

---

### Task 2: 封面点击打开书

**Files:**
- Modify: `src/components/bookshelf/BookGridCard.tsx`
- Modify: `src/components/bookshelf/BookListRow.tsx`

封面容器 `onClick`：若 `multiSelectMode` 不在这里处理（外层已处理）；否则 `onOpen(book)`。`stopPropagation` 保留以免冒泡异常，但不要再调 `onUploadCover`。

删除封面 hover「更换封面」遮罩整块。

「更换封面」只留在右键/更多菜单（BookShelf 里已有 `onUploadCover` 菜单项，不要删菜单）。

进度行改用 `formatBookProgress`。去掉「N句」。

勾选 / 更多 / 星标：`opacity-0 group-hover:opacity-100`（多选或 selected 时勾选常驻）。更多按钮不要 `opacity-70` 常驻。

格式徽章：从封面 `absolute top-2 right-2` 挪到标题行右侧小字，或删除。不要盖住封面。

选中态：卡片 `ring-2 ring-primary/30` 一条即可；删掉封面 inset ring 叠加。

- [ ] **Step 1:** 在 `tests/shelfCopy.test.ts` 不必测 JSX。改完后 `npm run typecheck`

- [ ] **Step 2: Implement card click + hover chrome**

- [ ] **Step 3: typecheck**

- [ ] **Step 4: Commit** `fix: opening a book from cover click`

---

### Task 3: 空态三分支 + 工具条一行

**Files:**
- Modify: `src/components/BookShelf.tsx`

空态：`resolveShelfEmptyKind` 之后用 `EmptyState`：

| kind | title | description | action |
|---|---|---|---|
| library | 书架还是空的 | 拖入 EPUB / TXT / PDF / DOCX / MD / HTML / MOBI | `btn-primary` 导入书籍 |
| album | 这个专辑还是空的 | 从「全部书籍」加入，或导入新书 | 按钮「返回全部书籍」→ `openAlbum(null)` |
| search | 没有匹配「{kw}」的书 | （可空） | 按钮「清除搜索」→ `setSearchKeyword('')` |

工具条一行，顺序：

```
[搜索 field-input 弹性] [AppSelect 排序] [SegmentedControl 网格/列表] [缩放仅网格] [icon-btn + 菜单：导入/建专辑] [N 本]
```

去掉工具条上永远实心的「导入书籍」（空态 library 才出现）。

排序不要原生 `<select>`，用 Wave 1 的 `AppSelect`。

专辑 chips：选中 `bg-primary/10 text-primary`，不要 `chip-active` 实心白字。删除 X 仅 `group-hover`。

- [ ] **Step 1: Implement**

- [ ] **Step 2: typecheck + `node --import tsx tests/shelfCopy.test.ts`**

- [ ] **Step 3: Commit** `feat: shelf toolbar and three empty states`

---

### Task 4: 继续阅读最多 3 本

**Files:**
- Modify: `src/components/BookShelf.tsx`（`lastReadBook` 改成列表）
- Modify: `src/components/bookshelf/ContinueReadingCard.tsx` 可保持单卡，外层横排

取 `progressPercent > 0 && progressPercent < 100` 的书，按 `lastReadAt` 或现有「最近阅读」同一排序，最多 3 本。

「全部书籍」和当前专辑都显示（专辑内过滤 `displayBooks`）。

横排：`flex gap-3 overflow-x-auto pb-1`，每张卡 `min-w-[220px] flex-1`。点整卡 `onOpen`。

- [ ] **Step 1: Implement**

- [ ] **Step 2: typecheck**

- [ ] **Step 3: Commit** `feat: continue-reading row up to 3 books`

---

### Task 5: 右键砍短 + 批量主次 + 桌面多选

**Files:**
- Modify: `src/components/BookShelf.tsx` `bookMenuGroups`
- Modify: `src/components/bookshelf/BatchActionBar.tsx`
- Modify: `src/hooks/useShelfMultiSelect.ts` 或 BookShelf 键盘

一级 groups：

1. 打开
2. 选择章节（若有 `onSelectChapters`）
3. 收藏 / 取消收藏
4. 加入专辑 / 从专辑移出
5. 更换封面
6. 删除（danger）

`更多` 一项带 `submenu`：重命名、导出书签、导出音频、同步知识库、切除空格、清洗格式、重新生成封面。没有的入口就不要造。

批量条主按钮：加入专辑、删除。同步 / 切空格 / 导出进「更多」下拉（可用 AppSelect 或 AnchoredDropdown）。删除走 Wave 1 ConfirmDialog。

多选：卡片 `onClick` 在非多选模式不要吞掉打开。`ctrlKey/metaKey` 点击 → `onToggleSelect`。`shiftKey` 范围选（已有刷选 id 列表则可复用）。`Enter` 在聚焦卡片上 `onOpen`。`Delete` 多选时打开批量删除确认。长按刷选保留。

- [ ] **Step 1: Implement menus + modifiers**

- [ ] **Step 2: `node --import tsx tests/contextMenuComponents.test.ts` + typecheck**

- [ ] **Step 3: Commit** `feat: shorter book menu and desktop multi-select`

---

### Task 6: 去掉书架私有解析 spinner

**Files:**
- Modify: `src/components/BookShelf.tsx` — 删除 `fixed z-40` 那层「正在解析」小卡片（若仍在）
- 导入/解析继续走 App 的 `LoadingOverlay`（`isLoading`）

- [ ] **Step 1: 搜 BookShelf 里 `animate-spin` / `正在解析`，删私有 overlay**

- [ ] **Step 2: Commit** `fix: drop duplicate shelf parse spinner`

---

Wave 2 完成标准：点封面进阅读；搜无结果不显示「书架还是空的」；右键一级不超过 6 项（不含「更多」展开后）。
