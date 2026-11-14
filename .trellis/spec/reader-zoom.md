# AI 阅读页自由缩放（长期约束）

> 建立：2026-11-14，任务 `11-14-ai-reader-free-zoom`。适用于 `src/components/reader/**` 与阅读排版。

## 1. 单点定义

| 层 | 位置 | 职责 |
|---|---|---|
| 倍率纯函数 | `src/utils/readerZoom.ts` | 常量、`clampReaderZoom`、`stepReaderZoom`、`readerFontPx`、`formatReaderZoom`、localStorage 读写 |
| 状态与输入 | `src/hooks/useReaderZoom.ts` | state + 持久化 + `Ctrl/⌘+滚轮` / `Ctrl+=,-,0` 接线 + 作用域可见性 |
| 唯一缩放入口 | `AiReaderContent` 的 `.reader-stage`：`style.fontSize = readerFontPx(zoom)px` | 只改 font-size |
| 消费 | `ContentCard` 正文 `text-[1em]`；标题 `headingSizes` 用 em；`.reader-paragraph` 缩进 `2em`；表格 `text-[0.85em]` | 自动跟随 |
| 共享控件 | `src/components/ui/ScaleSlider.tsx` | 书架网格密度与 AI 阅读正文缩放共用同一套「− / 滑条 / +」素材（`icon-btn-sm` + `accent-primary` 滑条 + 胶囊底）；AI 阅读页另挂百分比重置按钮 |

基准字号 17px（原 `ContentCard` 硬编码），范围 50%–200%，按钮/键盘 10%/步、滚轮 5%/格，持久化键 `ting-ear.ai-reader.zoom`。

## 2. 硬约束（违反会回归）

1. **禁止 CSS `zoom` / `transform: scale` 做阅读正文缩放**。`ContentCards` 是 JS 虚拟列表：`offsetHeight` 测块高、`scrollTop` 定位、`scrollIntoView` + `getBoundingClientRect` 句级自动跟随。`zoom` 让布局像素与视觉像素分裂 → 垫片高度与滚动定位错位。改 font-size 保持单一坐标系。
2. **`ContentCards` 的测量 `useEffect` 依赖必须含 `zoom`**（`[visibleBlocks, chapter?.title, zoom]`）。字号变了块高就变，不重测会让垫片用旧高度 → 跳滚。
3. **正文基准字号只能来自舞台 `fontSize`**。不要再把 `text-[17px]` 写回 `ContentCard`，也不要接 `settings.fontSize.body`（它只作用于听书 `PlayerView`，语义不同）。
4. **列宽 `max-w-[38rem]` 用 rem，固定不变**。阅读器调字号不调列宽，缩放后每行字数自然变化。
5. **缩放范围只到正文舞台**（`.reader-stage`）。大纲面板、AI 侧栏、顶栏、侧栏导航保持固定字号，不跟着放大。
6. **隐藏页防误触发**：`App.tsx:1265-1290` 在 `readerMode !== 'ai-reading'` / `currentView !== 'player'` 时用 `hidden` 包裹 `AiReaderView`，DOM 仍挂载。任何 window 级键鼠监听都要用 `getClientRects().length > 0` 判断舞台是否可见，否则听书页 / 书架会误触发。
7. **不改主进程**：`electron/` 没有注册 zoom 快捷键或 visual zoom，渲染层 `preventDefault()` 足够；不要引入 `webFrame.setZoomFactor`（会缩放整个窗口，与页面级缩放叠加）。
8. **持久化走 localStorage**：按 userData 隔离，日常版 / 开发版天然各存各的，符合 `two-editions.md` 两版不互通红线。
9. **控件位置 = 正文底部导航条，不进顶栏**：`ReaderHeader` 右侧已有播放胶囊 / 书名 / 全书大纲 / AI 章节名 / 版本 / 重选范围 / 搜索 / AI 对话共 8 个元素，再塞一组三按钮会挤成一团。缩放是「正文的事」，放正文底部条（`flex-1` 之后、字数统计之前），沉浸时随底条隐藏，快捷键 / 滚轮仍可用。
10. **必须复用 `ui/ScaleSlider`**：书架网格密度与 AI 阅读正文缩放共用同一个共享零件，禁止任一页面再写一套 `− / 滑条 / +`。`BookShelf` 只在 `viewMode === 'grid'` 挂载（`step=1`、`valueLabel` 用 `3/5` 档位）；AI 阅读页 `step=0.05`（滑条精度）、`buttonStep=0.1`（按钮 / 快捷键步进）、`trailing` 挂百分比重置按钮。

## 3. 快捷键（帮助面板唯一数据源 `APP_SHORTCUTS`）

`Ctrl/⌘ + 滚轮`（正文舞台内）、`Ctrl/⌘ + =/+` 放大、`Ctrl/⌘ + -` 缩小、`Ctrl/⌘ + 0` 重置；正文底部条的 `− / 滑条（5%/格）/ +`，右侧百分比小字点击恢复 100%。可编辑元素内不抢键；带 Alt/Shift 不响应（避开全局 `CommandOrControl+Alt+0` 等加速器）。

## 4. 验证

`npm run typecheck` / `lint` / `test`（`tests/readerZoom.test.ts` + `tests/readerComponents.test.ts` 的 SSR / 源级断言）/ `build`。UI 改动需开发版真实路径亲测；发布日常版用 `npm run package:daily`（需用户本轮明确要求）。
