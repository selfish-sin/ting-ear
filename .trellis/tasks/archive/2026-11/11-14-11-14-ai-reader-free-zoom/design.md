# 设计

## 等级与流程

M1（跨模块、方案清晰、无需切片）。用户本轮明确「自动打包到做完」→ 跳过逐阶段确认，一次做完并发布日常版；不 push（PUSH-GATE）。

## 架构

```text
readerZoom.ts（纯函数单点：常量 / clamp / step / fontPx / format / localStorage 读写）
  ↑
useReaderZoom.ts（state + 持久化 + wheel/keydown 接线 + 作用域可见性判断）
  ↑
AiReaderContent → .reader-stage（style.fontSize = 17 × zoom px；ref = 缩放作用域）
  ├─ ReaderHeader right：− / 100% / +（点击重置）
  └─ ContentCards(zoom) → zoom 变化时重新测量块高、重算垫片
       └─ ContentCard：text-[17px] → text-[1em]（继承舞台字号）
```

## 关键技术判断（已查证，非推测）

- **不用 CSS `zoom` / `transform:scale`**：`ContentCards` 是 JS 虚拟列表（`offsetHeight` 测块高、`scrollTop` 定位、`scrollIntoView`+`getBoundingClientRect` 句级跟随）。`zoom` 会让布局像素与视觉像素分裂 → 垫片 / 滚动定位错位。改 font-size 保持单一坐标系。证据：`src/components/reader/ContentCards.tsx` 的测量与自动跟随实现。
- `headingSizes` 用 `em`、`.reader-paragraph` 缩进 `2em`、`leading-[1.9]` 无单位行高 → 自动跟随；`max-w-[38rem]` 是 rem 列宽，固定不变（阅读器调字号的正确行为）。
- 表格 `text-sm`(rem) → `text-[0.85em]` 跟随父级。
- **隐藏仍挂载**：`App.tsx:1265-1290` 在 `readerMode !== 'ai-reading'` / `currentView !== 'player'` 时用 `hidden` 包裹 `AiReaderView`，DOM 仍在 → keydown 用 `getClientRects().length` 判断舞台可见性，避免听书页误触发。
- Electron 未注册 zoom 快捷键 / visual zoom（`electron/` 全库 0 命中）→ 渲染层 `preventDefault` 足够，不改主进程。
- 持久化走 localStorage（按 userData 隔离 → 两版天然各存各的，符合 `two-editions.md` 红线）。
- `cn` = `twMerge`：`text-[1em]` 会被脚注 / 代码分支的 `text-sm` 正常覆盖。
- `settings.fontSize.body` 只被 `PlayerView` 消费（全库检索确认），AI 阅读页无重复实现可复用。

## 数据模型

无新增。localStorage 单键 `ting-ear.ai-reader.zoom`，值 = 0.5~2 的数字字符串，读入钳制；损坏 / 禁用存储回默认 100%。

## 实现顺序（= commit 切分）

1. 纯函数 + hook + 组件接线 + 单测 → `feat(reader): AI 阅读页自由缩放`
2. CONTEXT.md / 任务归档 → `docs(context): 记录 AI 阅读页自由缩放`
3. 门禁全绿 → `npm run package:daily`（用户本轮明确要求）→ 产物路径 + 需重启说明。

## 回滚

revert feat commit 即可；无迁移、无 IPC、无 schema。
