# Wave 4: 次级页 + 设置对齐

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 书签/历史/日志/快文本/清洗共用 PageToolbar + EmptyState；设置点遮罩可关、知识库行压缩、剩余 confirm 换掉。

**Architecture:** 只改渲染层。设置外壳不推翻。`AiSettingsPanel` 不拆文件，只把私有 Switch/class 接到 primitives。

**Tech Stack:** 同总计划。依赖 Wave 1 零件。

## Global Constraints

见总计划。日志保持等宽终端气质。不改清洗规则执行后端。

## File Structure

**Modify:**
- `src/components/BookmarksView.tsx`
- `src/components/HistoryView.tsx`
- `src/components/LogsView.tsx`
- `src/components/QuickTextPanel.tsx`
- `src/components/TextCleanerView.tsx`
- `src/components/SettingsModal.tsx`
- `src/components/settings/catalog.ts`（若要导航图标，在 NAV 项加 icon 字段）
- `src/components/settings/KbSettingsPanel.tsx`
- `src/components/settings/ToolsSettingsPage.tsx`
- `src/components/settings/AiSettingsPanel.tsx`
- `src/components/CleanRulesSettings.tsx`
- `src/components/ErrorBoundary.tsx`
- `CONTEXT.md`

---

### Task 1: 书签 / 历史 / 日志 换零件

**Files:** 三个 view + 可能的时间格式函数

书签：
- 顶栏改 `PageToolbar`
- 搜索用 `field-input`；排序/筛选用 `AppSelect`，书籍筛选项只包含「有书签的 bookId」
- 空状态 `EmptyState` title「还没有书签」，action 按钮「去阅读」→ `setCurrentView('shelf')` 或 player 若有书
- 跳转图标不要 `Play`，用 `ArrowRight` / `Locate`
- 去掉 📝
- 删除走 `ConfirmDialog`

历史：
- 顶栏统计可留，筛选用 `SegmentedControl`（全部/今天/7天/30天）
- 时间：不要时分秒三节；用「HH:mm · N 分钟」（本地 24h 即可，不要「下午」若不好做 i18n——规格写了「下午 3:12」，Windows 可用 `toLocaleTimeString('zh-CN', { hour: 'numeric', minute: '2-digit' })`）
- 左侧封面 32×40（`coverProtocolUrl`）
- 可删单条：每条垃圾桶 → ConfirmDialog
- 清空已在 Wave 1 接过 ConfirmDialog

日志：
- 自动滚：`Switch` 替 checkbox
- 空状态 `EmptyState`「暂无日志」
- 保持等宽、LIVE、自底向上
- 级别筛选用 `SegmentedControl`

- [ ] **Step 1: Implement**

- [ ] **Step 2: typecheck**

- [ ] **Step 3: Commit** `feat: secondary pages share toolbar and empty states`

---

### Task 2: 快文本 + 清洗

**Files:**
- `QuickTextPanel.tsx`：按钮改 `btn-primary` / `btn-secondary`，不要 `rounded` 4px。字数旁「约 N 分钟」，`N = max(1, Math.round(charCount / 400))` 当 charCount>0，否则不显示。「工整」按钮文案改「清洗格式」。
- `TextCleanerView.tsx`：「返回」图标 `ArrowLeft`，不要 `Check`。主 CTA「规则清洗」用 `btn-primary`。未处理时右侧 `EmptyState`「还没有清洗结果」+ 按钮「规则清洗」。
- `RangeSelector.tsx`：主按钮改 `btn-primary`（白字），不要新流程。

- [ ] **Step 1: Implement**

- [ ] **Step 2: Commit** `feat: tidy quick-text and cleaner chrome`

---

### Task 3: 设置外壳 — 遮罩关闭、导航图标、搜索命中

**Files:**
- `SettingsModal.tsx`
- `settings/catalog.ts`

点遮罩：`absolute inset-0` 加 `onClick={onClose}`。清洗页若有未保存（`CleanRulesSettings` 需暴露 `dirty` 或回调）：先 `ConfirmDialog`「放弃未保存的规则？」再关。若接 dirty 成本高，本任务先让非清洗页点遮罩关；清洗页 dirty 时 Confirm——`CleanRulesSettings` 加 `onDirtyChange?: (d: boolean) => void`。

导航项加 lucide 图标（Appearance 用 Palette、Models 用 Cpu 等），`w-4 h-4`。

搜索：`filterSettingsNav` 已有。结果区除了滤导航，点一项 `goTo`。在左侧列表下方若 `query` 非空，再列 `item.label · 匹配锚点名`（用现有 `firstMatchingAnchor`）。不必新索引。

- [ ] **Step 1:** 若有 `tests/settingsCatalog.test.ts` 先跑红/绿再改

- [ ] **Step 2: Implement**

- [ ] **Step 3: `node --import tsx tests/settingsCatalog.test.ts`**

- [ ] **Step 4: Commit** `feat: settings overlay close, nav icons, search hits`

---

### Task 4: 知识库行压缩 + 工具页去重 + 开关对齐

**Files:**
- `KbSettingsPanel.tsx`：每行显示书名、远程点、本地向量点、一个主按钮「同步」或 disabled「已是最新」。账本 hash / 强制重传 / 孤儿进「详情」`<details>`。产品名称保持「Nowledge Mem」，不要改成「云端知识库」。
- `ToolsSettingsPage.tsx`：去掉顶上四枚重复状态条。每工具一张：标题 + `Switch` + 折叠配置。
- `AiSettingsPanel.tsx`：私有 `Switch`/`inputClass`/`btnClass` 改用 primitives / `field-input` / `btn-primary`（白字）。不拆文件。
- `CleanRulesSettings.tsx`：试跑区默认 `<details>` 折叠；开关改 `Switch`；去掉与页头重复的大标题。

- [ ] **Step 1: Implement**（Kb 行别改 reconcile IPC）

- [ ] **Step 2: `node --import tsx tests/kbReconcile.test.ts` 必须仍过**

- [ ] **Step 3: Commit** `feat: compress KB rows and unify settings controls`

---

### Task 5: ErrorBoundary + 剩余 confirm + CONTEXT

**Files:**
- `ErrorBoundary.tsx`：对人隐藏 componentStack（放在 `<details>技术详情</details>`）。主按钮「重新加载」→ `window.location.reload()`。次按钮「复制详情」写 clipboard。不要红 `h1` 吓人，用 `text-lg font-semibold`。
- 剩下的 `confirm(` / `window.confirm`：系统设置危险区（迁移/导入覆盖/清书架/清历史/清语音缓存/清日志/删全部数据）、KB 删源与孤儿、书签删除、KnowledgeBaseButton 删库、ConversationHistory 清空对话历史、LogsView 清空日志、AiReader 大纲确认等，全部换 `ConfirmDialog`。数据迁移那种需要「是否搬迁数据」的，用带说明的 ConfirmDialog，不要静默。
- `CONTEXT.md`：更新侧栏 IA、通顶布局、AI 输入卡、零件清单。

- [ ] **Step 1:** 全 `src` 搜 `confirm(` 只允许注释

- [ ] **Step 2: Implement**

- [ ] **Step 3: `npm run typecheck` 与 `npm test`**

- [ ] **Step 4: Commit** `feat: productization wave 4 settings and error chrome`

---

Wave 4 完成标准：规格第 7、8、9、13 节对应项可勾。全量 `npm test` 绿。
