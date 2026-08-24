# Wave 3: 阅读 / 听书 / AI 对话

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 听书不再像调试器；AI 输入卡随字数向上长高；顶栏五色灯和「强制」「学术」按搬家表挪走。

**Architecture:** 输入高度、证据芯片是否绘制抽纯函数。`CapabilityMenu` 纯展示，由 `ChatInput`/`AiChatPanel` 注入开关。不改 `aiStore.sendMessage`、IPC、引用协议。

**Tech Stack:** 同总计划。先完成 Wave 1（Switch、EmptyState）。

## Global Constraints

见总计划。`PlayerView` 保持 hidden 挂载。窄屏 AI 用抽屉，不要 `display:none` 整栏消失。不删 `ConversationNav.tsx` 等未挂载文件。

## File Structure

**New:**
- `src/utils/composerHeight.ts`
- `src/utils/evidenceChips.ts`
- `src/components/ai/CapabilityMenu.tsx`
- `tests/composerHeight.test.ts`
- `tests/evidenceChips.test.ts`
- `tests/capabilityMenu.test.ts`

**Modify:**
- `src/components/reader/ReaderHeader.tsx` — `h-11`
- `src/components/reader/ModeSwitch.tsx` — 选中态是实心 `bg-primary` 底，白字已由 Wave 1 Task 4 覆盖，本波仅验证
- `src/components/PlayerView.tsx` — 已读字色调整
- `src/components/ControlBar.tsx` — 音量滑条
- `src/components/ai/ChatInput.tsx`
- `src/components/ai/AiChatPanel.tsx`
- `src/components/ai/ChatMessages.tsx`
- `src/components/ai/EvidencePanel.tsx`
- `src/components/ai/QuoteChips.tsx`
- `src/components/ai/TurnNav.tsx` — 停止挂载
- `src/components/ErrorBoundary.tsx` — 可放到 Wave 4；本波若碰到一并改

---

### Task 1: clampComposerHeight

**Files:**
- Create: `src/utils/composerHeight.ts`
- Test: `tests/composerHeight.test.ts`

**Interfaces:**
```ts
export const COMPOSER_MIN_PX = 72
export const COMPOSER_CAP_PX = 240
export function clampComposerHeight(scrollHeight: number, panelHeight: number): number
```

规则：`maxAllowed = min(COMPOSER_CAP_PX, max(COMPOSER_MIN_PX, floor(panelHeight * 0.4)))`；返回 `min(maxAllowed, max(COMPOSER_MIN_PX, scrollHeight))`。`panelHeight <= 0` 时当 `maxAllowed = COMPOSER_CAP_PX`。

- [ ] **Step 1: Write test**

```ts
import assert from 'node:assert/strict'
import { COMPOSER_MIN_PX, clampComposerHeight } from '../src/utils/composerHeight'

assert.equal(clampComposerHeight(10, 800), COMPOSER_MIN_PX)
assert.equal(clampComposerHeight(120, 800), 120)
assert.equal(clampComposerHeight(400, 800), 240)
assert.equal(clampComposerHeight(400, 200), 80) // 40% of 200
assert.equal(clampComposerHeight(50, 0), COMPOSER_MIN_PX)
console.log('ok composerHeight')
```

- [ ] **Step 2: Fail**

- [ ] **Step 3: Implement**

```ts
export const COMPOSER_MIN_PX = 72
export const COMPOSER_CAP_PX = 240

export function clampComposerHeight(scrollHeight: number, panelHeight: number): number {
  const forty = panelHeight > 0 ? Math.floor(panelHeight * 0.4) : COMPOSER_CAP_PX
  const maxAllowed = Math.min(COMPOSER_CAP_PX, Math.max(COMPOSER_MIN_PX, forty))
  return Math.min(maxAllowed, Math.max(COMPOSER_MIN_PX, scrollHeight))
}
```

- [ ] **Step 4: Pass** `node --import tsx tests/composerHeight.test.ts`

- [ ] **Step 5: Commit** `feat: clamp composer height for AI input`

---

### Task 2: shouldShowEvidenceChips

**Files:**
- Create: `src/utils/evidenceChips.ts`
- Test: `tests/evidenceChips.test.ts`
- Modify: `src/components/ai/EvidencePanel.tsx` chips 分支调用它；闲聊 0 命中不画「书内 0 / 未调用」

**Interfaces:**
```ts
export function shouldShowEvidenceChips(opts: {
  sourceCount: number
  webSourceCount: number
  toolTraceCount: number
  webSearchUsed: boolean
  retrievalStatus?: string | null
}): boolean
```

返回 true 当：有书内/网页/工具，或 `webSearchUsed`，或 status 为 `searching` | `error` | `offline`。

闲聊（全 0、未 searching）→ false。`EvidencePanel` variant=chips 时 false 则 `return null`（比现在更早 return，不要再 push「书内 0」）。

- [ ] **Step 1–5:** 测试 / 实现 / 接入 EvidencePanel / commit `fix: hide zero-hit evidence chips`

---

### Task 3: CapabilityMenu

**Files:**
- Create: `src/components/ai/CapabilityMenu.tsx`
- Test: `tests/capabilityMenu.test.ts`

**Interfaces:**
```ts
export type ForceMode = 'none' | 'any' | 'academic'

export function CapabilityMenu(props: {
  retrieval: boolean
  nmem: boolean
  web: boolean
  academic: boolean
  mcp: boolean
  forceMode: ForceMode
  forceDisabled: boolean
  academicRoundDisabled: boolean
  onToggleRetrieval: () => void
  onToggleNmem: () => void
  onToggleWeb: () => void
  onToggleAcademic: () => void
  onToggleMcp: () => void
  onForceMode: (mode: ForceMode) => void
}): JSX.Element
```

文案（必须用这些，不要写「强制」）：

```
默认能力（改了就记住）
  书内检索
  Nowledge Mem
  联网
  学术检索
  MCP

本轮（只对下一句，发送后关）
  先查资料再答
  先查论文
```

默认能力用 `Switch`。本轮两项是 `aria-pressed` 按钮，互斥；再点已选项 → `'none'`。

- [ ] **Step 1: SSR test** 断言含「先查资料再答」「先查论文」，**不含**「强制」。含「书内检索」。

- [ ] **Step 2–5:** 实现 / 通过 / commit `feat: CapabilityMenu for AI composer`

---

### Task 4: ChatInput 输入卡自动长高 + 按钮搬家

**Files:**
- Modify: `src/components/ai/ChatInput.tsx`
- Modify: `src/components/ai/QuoteChips.tsx` — emerald → primary 浅底
- Modify: `src/components/ai/AiChatPanel.tsx` — 把 settings 开关回调传进 ChatInput；顶栏删 `TopCapabilityPills`

**ChatInput 结构：**

```
div.px-3.pb-3.pt-2
  圆角-2xl 边框 卡片 p-2.5
    QuoteChips
    textarea（无 rows={2}；style.height 由 clampComposerHeight）
    底行 flex： [+]按钮 | 已开能力浅字 flex-1 truncate | 发送圆钮
  12px 提示：Enter 发送 · Shift+Enter 换行
```

`[+]` 打开 `AnchoredDropdown` 或绝对定位面板，内嵌 `CapabilityMenu`。

textarea：
- `min-h-[72px] resize-none overflow-y-auto leading-6`
- `onInput`/`onChange` 后：`el.style.height = 'auto'`；`el.style.height = clampComposerHeight(el.scrollHeight, panelEl.clientHeight) + 'px'`
- 面板高度：用面板容器 ref 的 `clientHeight` 传入（不要 `closest('aside')`，容器不是 aside）
- 发送成功把 height 重设为 `COMPOSER_MIN_PX`
- 保留 `isComposing`；Enter 发送、Shift+Enter 换行
- **删除**输入行里的「强制」「学术」按钮

发送：右下 `h-8 w-8 rounded-full bg-primary text-white`；无字 disabled。`isStreaming` 时该位置变成停止。

已开能力字：根据 props 拼 `书内 · 联网` 这种，全关则不渲染。

AiChatPanel 顶栏：Sparkles 改主色；标题主行当前章名（从现有 `activeChapterTitle` 传入 Chat 外壳），副行「本章对话」。只留 新建、历史、`⋯`（知识库 + 删除当前）、收起。删除 `TopCapabilityPills` 整函数。`TurnNav` 不再渲染。

默认宽度：`useState(400)` 替换 `360`。

横幅同时只显示优先级最高一条：未配置 AI > 同步失败 > 离线。进行中的知识库进度条仍要显示（不能藏）。

窄屏：去掉 `hidden md:flex`。改为始终 `flex`。宽度不够时（已有 clamp）允许压到 280。若父级是三栏挤爆，保持可拖；不要 `display:none`。若必须在极窄时收起，收起轨要可见（已有 collapsed `w-11`），让用户能点开——极窄默认 collapsed 可以，但不能把组件卸载。

- [ ] **Step 1:** 改 ChatInput / Panel

- [ ] **Step 2:** `node --import tsx tests/capabilityMenu.test.ts` 以及现有 `tests/aiComponents.test.ts`（更新若断言了「强制」或 pill 文案）

若 `aiComponents.test.ts` 断言旧 markup，按新文案改断言，不要为了过测试保留「强制」按钮。

- [ ] **Step 3: typecheck**

- [ ] **Step 4: Commit** `feat: AI composer grows up and tools move into menu`

---

### Task 5: ChatMessages 去头像、浅色用户泡、hover 图标

**Files:**
- Modify: `src/components/ai/ChatMessages.tsx`

- 去掉左右头像圆。用户 `ml-auto`，助手 `mr-auto`。气泡 `max-w-[92%]`。
- 用户：`bg-primary/10 text-gray-800 dark:text-gray-100`，不要 `bg-primary text-white`。
- 助手：去掉 `border-l-2 border-emerald-300`；`bg-black/[0.03] dark:bg-white/5`。
- `ActionButton` 去掉 `<span>{label}</span>`，只留 icon + `aria-label`。包一层 `opacity-0 group-hover/turn:opacity-100`（流式中不显示）。
- 删除用户气泡右上角第二颗垃圾桶（`absolute -top-1 right-0` 那块）。
- 空状态：`EmptyState` + 三个按钮芯片，文案：
  1. 这一章在讲什么？
  2. 有哪些关键概念或人物？
  3. 用更简单的话解释这一章
- 芯片 `onClick` 需要 `onSend`。给 `ChatMessages` 增加可选 `onStarter?: (text: string) => void`，由 panel 传入 `sendMessage`。
- 流式光标：`h-1.5 w-1.5 rounded-full bg-primary animate-pulse`，不用 emerald 竖条。
- 离底超过一屏：右下「回到最新」按钮，`scroller.scrollTop = scrollHeight`。

- [ ] **Step 1: Implement**

- [ ] **Step 2: 更新 `tests/aiComponents.test.ts` / `tests/selectionQuoteComponents.test.ts` 若挂**

- [ ] **Step 3: Commit** `feat: quieter AI transcripts and starter prompts`

---

### Task 6: 阅读顶栏 + 听书字色 + 音量滑条

**Files:**
- Modify: `src/components/reader/ReaderHeader.tsx` — `h-9` → `h-11`，`px-3`
- Modify: `src/components/reader/ModeSwitch.tsx` — 仅验证（实心底白字已在 Wave 1 Task 4 改）
- Modify: `src/components/reader/AiPlaybackCapsule.tsx` — 预览 `text-xs`（≥12px），播放钮 `text-white`
- Modify: `src/components/PlayerView.tsx` `SentenceRow` — 已读不要 `text-gray-400` 死灰，用 `text-gray-500/80`（现状没有句号按钮控件，不要新造）
- Modify: `src/components/ControlBar.tsx` — 音量组：静音按钮 + `<input type="range" min={0} max={VOLUME_MAX} step={0.05} value={displayVolume} onChange=...>` 宽 `w-20 sm:w-24`；去掉音量 +/-（保留静音）。倍速点击数字用 AnchoredDropdown 列出 0.8/1.0/1.2/1.5/2.0，+/- 可留在下拉里或旁边
- 在线/离线按钮 title 改为「系统语音」/「在线语音」

- [ ] **Step 1: Implement**（控制条改动小心现有 `tests` 若有 ControlBar）

- [ ] **Step 2: `node --import tsx tests/readerComponents.test.ts` 若存在则跑**

- [ ] **Step 3: Commit** `feat: taller reader chrome and listening polish`

---

### Task 7: 知识库入口进 ⋯

**Files:**
- Modify: `src/components/ai/AiChatPanel.tsx`

顶栏顺序：章名 | 新建 | 历史 | 溢出 `MoreHorizontal` | 收起。

溢出菜单（可用 ContextMenu 或 AnchoredDropdown）：知识库（仍渲染 `KnowledgeBaseButton` 的动作，或点这项打开同一套菜单）、删除当前对话。

不要把 DB 图标留在主顶栏。

- [ ] **Step 1: Implement**

- [ ] **Step 2: typecheck**

- [ ] **Step 3: Commit** `feat: move knowledge-base control into overflow menu`

---

Wave 3 完成标准：打字输入卡变高；顶栏无五色 pill；发送旁无「强制」「学术」；空会话 3 个问题；闲聊无「书内 0」。
