# 实施清单：知识库手动同步与管理中心

> 进度核对：2026-08-08。代码侧（步骤 1-5）已落地：typecheck ✓、`npm test` 52/52 ✓、lint 未引入新问题（11 errors/25 warnings 均为预存技术债，master 基线为 13 errors/26 warnings，本任务反而修掉 2 个）。步骤 6 的 GUI 冒烟与步骤 7 文档收尾为最后剩余项。

按序执行；每步后跑对应验证。回滚点：步骤 1-3（主进程）与 4-6（渲染层）可分别回滚。

## 1. Scheduler 瘦身 + fingerprint

- [x] `ingest-service.ts`：`BookSyncState` 加 `fingerprint?: string`
- [x] `ingest-scheduler.ts`：删 `start/stop/catchUp/timer/probing/getPendingBooks/fingerprintCache`；`saveStatus` 投影与 `normalizeBookState` 透传 `fingerprint`；`doSyncBook` 返回前写 `fingerprint = this.fingerprintOf(book)`
- [x] `fileHandlers.ts`：删 `ingestScheduler.start()` 分支与导入线 `tryIngest` 分支
- [x] 适配 `tests/ingestWholeBook.test.ts`
- 验证：`tests/ingestWholeBook.test.ts` ok；`npm run typecheck` ✓

## 2. 对账模型 + 向量元数据

- [x] 新 `electron/services/ai/kb-reconcile.ts`（`KbBookRow`/`KbReconcileResult`/`buildReconcileModel`）
- [x] `vector-store.ts`：`readVectorMeta`（mtime 缓存）
- [x] scheduler：`reconcile()` / `removeFromRemote()` / `deleteSourcesById()` / `syncBooksById()`
- [x] 新 `tests/kbReconcile.test.ts`；`tests/vectorStore.test.ts` 补损坏文件用例
- 验证：`tests/kbReconcile.test.ts` ok 且 `tests/vectorStore.test.ts` ok

## 3. IPC 面

- [x] `aiHandlers.ts`：`localIngestRunning` 改模块级导出
- [x] 新 `electron/ipc/kbHandlers.ts`（5 通道，`isBookId` 校验，`isDestroyed` 守卫）；`main.ts` 注册
- [x] `preload.ts` + `src/global.d.ts`：`kbReconcile/kbSyncBooks/kbRemoveBook/kbDeleteSources/kbVecIngest/onKbSyncProgress`；类型导出
- 验证：`npm run typecheck` ✓；`tests/ipcValidate.test.ts` ok

## 4. 设置「知识库」tab

- [x] 新 `src/components/settings/KbSettingsPanel.tsx`（状态行/书列表/孤儿区/离线横幅/批量进度）
- [x] `SettingsModal.tsx`：Tab `'kb'` + tabs 数组 + 渲染分支（第 6 个 tab）
- [x] `AiSettingsPanel.tsx`：删 `autoIngest` 开关、删「去重」按钮及配套 state/handler（迁至 KbSettingsPanel）
- 验证：`npm run typecheck` ✓；`npm run lint` 未引入新问题

## 5. 书架入口

- [x] `BookShelf.tsx` bookMenuGroups：「同步到知识库」（await + 结果 toast）
- [x] `BatchActionBar.tsx`：「同步知识库」按钮 + `同步中 i/N` 进度（订阅 `onKbSyncProgress`，完成 toast `已同步 x/y 本` + exitSelection）
- 验证：`npm run typecheck` ✓；`tests/contextMenuComponents.test.ts` ok

## 6. 全量验证

- [x] `npm run typecheck` ✓ / `npm test` 52/52 ✓ / `npm run lint` 未引入新问题（预存 11 errors 为技术债，非本任务范围）
- [ ] 手动冒烟（dev，需 Electron GUI）：导入新书不自动同步；右键同步单本；批量同步进度；tab 对账（远程删源→远程缺失；nmem 关断→远程未知；孤儿源删除；向量建/删）
- 验证：PRD 验收标准 1-8

## 7. 收尾

- [x] CONTEXT.md 按 design.md「同步点」更新；AGENTS.md 设置 tabs 行改 6 个
- [ ] Phase 3.3 spec 复盘 → Phase 3.4 提交计划（三段式，先询问确认）
