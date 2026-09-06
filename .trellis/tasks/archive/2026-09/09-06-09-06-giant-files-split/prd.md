# 巨文件拆分 + bundle 懒加载（结构优化批次）

来源：2026-09-06 整体评估，用户「做吧」确认按建议顺序执行。M1 级（多模块、方案清晰、纯结构移动）。

## 范围与验收

四个独立切片，每片一个 commit，行为零变化（纯结构移动）：

1. **ai-service.ts 拆分**（1992 行）：纯函数区（L1-590 prompt 组装/分类/force caps）→ `chat-prompt.ts`；工具痕迹工具（L1892-1992）→ `tool-trace-utils.ts`；ai-service.ts 保留类本体并 re-export 兼容旧导入。验收：typecheck/lint/相关测试绿。
2. **BookShelf.tsx 抽 hooks**（1740 行）：~45 个 handler 按簇抽自定义 hooks（批量/专辑/封面/拖拽/刷选等）到 `bookshelf/` 下，组件本体只留状态编排+JSX。验收：typecheck/lint/readerComponents 等测试绿。
3. **aiStore.ts / fileHandlers.ts 域拆分**：aiStore 历史映射+seqBuffer → 独立模块；fileHandlers 校对稿通道 → `proofreadHandlers.ts`。验收：typecheck/lint/aiStore 测试绿。
4. **bundle 懒加载**：SettingsModal / ScreenshotOverlay 等 React.lazy，验证首屏 chunk 缩小。验收：build 成功 + 产物尺寸对比 + 亲测打开。

## 不做项

- 不改任何行为/契约/IPC；不更新依赖；不动 App.tsx/AiReaderView/PlayerView（收益递减）。
- 每个切片失败留 [WIP-FAIL] 痕迹。

## 风险与回滚

纯移动风险低；每片独立 commit，单片可 `git revert` 回滚。
