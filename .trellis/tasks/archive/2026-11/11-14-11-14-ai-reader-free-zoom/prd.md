# AI 阅读页自由缩放

## Goal

AI 阅读页正文基准字号写死 17px（`ContentCard.tsx`），设置 → 外观 →「正文字号」只作用于听书 `PlayerView`，AI 阅读页完全无法调大小。给 AI 阅读页做一个连续、页面内即时可调的「自由缩放」。

## Requirements

- 顶栏缩放控件：− / 百分比 / +；点击百分比回到 100%。
- `Ctrl/⌘ + 滚轮` 在正文舞台连续缩放（5%/格）；`Ctrl/⌘ + = / - / 0` 放大 / 缩小 / 重置（10%/步）。
- 倍率 50%–200%，边界不越界；显示的百分比与实际字号一致。
- 倍率持久化，重开保留；日常版 / 开发版各自独立（localStorage 按 userData 隔离）。
- 只作用于 AI 阅读正文舞台；听书页、书架、设置、侧栏导航、顶栏不受影响。
- 页面隐藏（听书模式 / 非 player 视图，DOM 仍挂载）时快捷键不误触发。
- 缩放后虚拟列表不跳滚、句级自动跟随不错位。
- 快捷键帮助面板登记新键位。

## Acceptance Criteria

- [x] 顶栏 − / 百分比 / + 三控件可用，禁用态正确，点击百分比重置。
- [x] Ctrl+滚轮 / Ctrl+= / Ctrl+- / Ctrl+0 生效且 `preventDefault`。
- [x] `readerZoom.ts` 纯函数：钳制 / 步进 / 字号 / 格式化 / 持久化读写，有单测。
- [x] `ContentCards` 在 zoom 变化时重新测量块高，垫片重算。
- [x] `ContentCard` 正文继承舞台字号，标题 `em` / 缩进 `em` / 行高自动跟随。
- [x] `APP_SHORTCUTS` 新增缩放条目。
- [x] `npm run typecheck` / `lint` / `test` / `build` 全绿。
- [x] 按用户本轮要求执行 `npm run package:daily` 发布到日常版。

## 不做项

- 不用 CSS `zoom` / `transform: scale`（与 JS 虚拟化坐标系冲突，见 `design.md`）。
- 不改设置页「正文字号」（听书语义不变）；不新增 IPC / 数据模型 / schema。
- 不缩放大纲面板、AI 侧栏、顶栏、侧栏导航（辅助 UI 保持固定字号）。
- 不做三栏宽度拖拽、不做整窗口 zoom、不做真机 / 日常版人工亲测（用户本轮要求自动完成，日常版只发布不代启动）。

## 影响范围

新增 `src/utils/readerZoom.ts`、`src/hooks/useReaderZoom.ts`、`tests/readerZoom.test.ts`；
改 `AiReaderView.tsx`、`ContentCards.tsx`、`ContentCard.tsx`、`shortcuts.ts`、`tests/readerComponents.test.ts`、`CONTEXT.md`。

## 风险与回滚

- 字号变化 → 虚拟列表垫片高度失配：zoom 变化触发重新测量（已设计）。
- Electron 默认缩放叠加：`electron/` 下 zoom 注册 0 命中，渲染层 `preventDefault` 足够。
- 回滚：无数据迁移 / IPC / schema，revert 单个 feat commit 即回到 17px 固定字号。
