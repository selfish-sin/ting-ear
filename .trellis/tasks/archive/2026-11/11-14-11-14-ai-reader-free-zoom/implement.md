# 实现记录

## 2026-11-14

- 会话启动：工作树干净、无 active task；读 `CONTEXT.md`、`two-editions.md`、`ui-tokens.md`；CodeGraph 确认 `AiReaderContent → ContentCards → ContentCard` 调用链、无重复缩放实现。
- 根因：`ContentCard.tsx:311` 正文硬编码 `text-[17px]`；`settings.fontSize.body` 仅 `PlayerView` 消费。
- 切片 1：`readerZoom.ts` 纯函数单点 + `useReaderZoom.ts`（含隐藏页可见性防误触发）。
- 切片 2：`AiReaderView` 顶栏控件 + 舞台 `fontSize` 注入；`ContentCards` zoom 变化重测块高；`ContentCard` 继承字号；`APP_SHORTCUTS` 登记。
- 切片 3：`tests/readerZoom.test.ts` + `tests/readerComponents.test.ts` 源级/SSR 断言。
- 验证：`npm run typecheck` / `lint` / `test` / `build`，随后 `npm run package:daily`。
- 提交纪律：一个逻辑单元一次 commit；归档 commit 只含知识回写；不 push。

## 验证结果（2026-11-14）

- `npm run typecheck` ✅（双 tsconfig，无错误）
- `npm run lint` ✅（eslint + UI token 检查通过：无硬编码色阶）
- `npm test` ✅ 94 个测试文件全绿（含新增 `tests/readerZoom.test.ts`；`readerComponents.test.ts` 新增 SSR / 源级断言）
- `npm run build` ✅（electron-vite 三段构建 + Tailwind 编译）
- IDE 诊断：6 个改动文件 0 问题
- 知识回写：`CONTEXT.md` 文件索引 + 当前状态；新增 `.trellis/spec/reader-zoom.md` 长期约束
- 发布：按用户本轮明确要求执行 `npm run package:daily` → `D:/TingEar/app/win-unpacked/`，需重启日常版生效；不代用户启动 / 关闭进程，不 push。
