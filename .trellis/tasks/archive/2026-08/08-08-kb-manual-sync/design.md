# 技术设计：知识库手动同步与管理中心

## 架构总览

```text
书架右键/批量栏                设置「知识库」tab (KbSettingsPanel)
      │                                │
      ▼                                ▼
kb:sync-books(ids)            kb:reconcile() / kb:remove-book / kb:delete-sources / kb:vec-ingest
      │                                │
      ▼                                ▼
kbHandlers.ts (新 IPC) ──────► IngestScheduler（复用 syncBook/updateBookStatus/deleteSiblingSources）
      │                                │        ▲ 新增：reconcile 封装 / removeFromRemote / deleteSourcesById / syncBooksById
      ▼                                │        │
LibraryStorage 全量加载                │   buildReconcileModel（新纯函数，kb-reconcile.ts）
      │                                │        │ 输入：listSources + ingest-status + loadBookIndex 指纹 + readVectorMeta
      ▼                                ▼        ▼
   nmem (ingestContent/listSources/deleteSource)      vectors/{bookId}.json
```

## 主进程改动

### 1. 摘除自动同步（`electron/ipc/fileHandlers.ts`）

- 删除 `if (autoIngest) ingestScheduler.start()`（约 L319-321）
- 删除导入完成后的 `if (!autoIngest) return; void ingestScheduler.tryIngest(book)...`（约 L324-331）
- `ingestSchedulerInstance` 照常创建（手动同步仍走它）

### 2. `IngestScheduler` 瘦身 + 扩展（`electron/services/ai/ingest-scheduler.ts`）

**删除（随探针成为死代码）**：`start()` / `stop()` / `catchUp()` / `timer` / `probing` / `getPendingBooks()` / `fingerprintCache`。保留 `tryIngest`（AI 面板「同步本书」仍用）、`syncBook`、`syncAll`、`updateBookStatus`、`deleteSiblingSources`、`dedupeSources`、`getBookIngestStatus`、`fingerprintOf`。

**`BookSyncState` 增字段**（`ingest-service.ts`）：`fingerprint?: string`。写入点：`doSyncBook` 返回前 `state.fingerprint = this.fingerprintOf(book)`（信任本地分支也补写——其前提就是 contentHash 匹配即内容未变，写当前指纹正确）。`saveStatus` 的 clean 投影加 `fingerprint`。`normalizeBookState` 读取时透传（无则 undefined）。

**新增方法**：
- `async reconcile(): Promise<KbReconcileResult>` —— 薄封装：`checkHealth` → online 则 `listSources()`；收集 `loadBookIndex()`、`loadStatus()`、每书 `readVectorMeta()`；委托纯函数 `buildReconcileModel`。
- `async removeFromRemote(bookId): Promise<{ removed: number; error?: string }>` —— `listSources` 过滤 `[bookId=]` 全删；串行写队列内删除账本条目。**任一步失败不清账本**（保留现场供重试）。
- `async deleteSourcesById(sourceIds: string[]): Promise<{ removed: number; failed: number }>` —— 孤儿/选中源删除，不动账本。
- `async syncBooksById(bookIds, onProgress): Promise<KbSyncSummary>` —— `getBooks()` 取全量书，按 id 过滤，**串行** `syncBook` + `updateBookStatus`；每本完成回调 `onProgress(done, total, book)`；单本失败记 result 不阻断。

### 3. 对账纯函数（新文件 `electron/services/ai/kb-reconcile.ts`）

```ts
export interface KbVectorMeta { exists: boolean; model?: string; dimension?: number; chunkCount?: number; createdAt?: string }
export interface KbBookRow {
  bookId: string; title: string
  remoteStatus: 'ready' | 'indexing' | 'failed' | 'missing' | 'unknown' // unknown=nmem 离线
  remoteVersion?: number; remoteError?: string
  duplicateCount: number            // 同 bookId 远程源数 - 1
  local: BookSyncState | null       // 本地账本（离线时的参考）
  contentChanged: boolean           // 双边都有 fingerprint 才判断；否则 false
  vector: KbVectorMeta
}
export interface KbReconcileResult {
  online: boolean; checkedAt: string; error?: string
  rows: KbBookRow[]                 // 仅书架现存书
  orphans: NmemSourceInfo[]         // 远程有 [bookId=] 但书架无此书
}
export function buildReconcileModel(input: {
  online: boolean; sources: NmemSourceInfo[]; status: SyncStatusV2
  bookIndex: Array<{ id: string; fingerprint: string; title?: string }>
  bookTitles: Map<string, string>; vectors: Map<string, KbVectorMeta>
}): KbReconcileResult
```

规则：
- 远程源按 `parseBookIdFromSourceName` 分组；书架无此 id → orphans
- 每书主源 = `pickPreferredSource(sources, local.sourceId)`；`ready→'ready'`、`processing/pending→'indexing'`、`failed→'failed'`（带 error）；online 且无源 → `'missing'`；offline → `'unknown'`
- `contentChanged`：`local?.fingerprint` 与 index 指纹均存在且不等 → true
- online 时对账修正：本地账本有 sourceId 但远程无任何源 → 不自动改账本（只展示「远程缺失」，由用户点同步重建；syncBook 非 force 时 contentHash 匹配会信任本地——**因此 UI 对「远程缺失」行的同步操作走 `force=true`**，确认真重传）

### 4. 向量元数据（`electron/services/ai/vector-store.ts`）

新增 `readVectorMeta(getDataDir, bookId): Promise<KbVectorMeta | null>`：读文件 + JSON.parse，仅取 `model/dimension/createdAt/chunks.length`；带 `{mtimeMs, meta}` 进程内缓存（与 `getCachedVectors` 同样 mtime 失效口径）。文件缺失/损坏 → null。

### 5. 新 IPC（新文件 `electron/ipc/kbHandlers.ts`，`main.ts` 注册）

| 通道 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `kb:reconcile` | — | `KbReconcileResult` | scheduler 未就绪返回 `{ online:false, rows:[], orphans:[], error }` |
| `kb:sync-books` | `{ bookIds: string[], force?: boolean }` | `{ synced, failed, skipped, results }` | 逐本进度 `event.sender.send('kb:sync-progress', { done, total, bookId, title, ok })`；bookId 走 `isBookId` 校验 |
| `kb:remove-book` | `bookId` | `{ success, removed, error? }` | confirm 在渲染层 |
| `kb:delete-sources` | `sourceIds: string[]` | `{ removed, failed }` | 孤儿清理 |
| `kb:vec-ingest` | `{ bookIds: string[] }` | `{ success, results }` | 主进程加载全文 → `ingestBookLocal`；复用 `ai:vec:progress` 事件与 `localIngestRunning` 锁（从 aiHandlers 导出共享 Map 或抽到 kbHandlers 持有——见实现注） |

实现注：`localIngestRunning` 目前私有于 `aiHandlers.ts`。方案：把该 Map 移到模块级导出（`aiHandlers.ts` 顶部 `export const localIngestRunning`），kbHandlers import 复用，保证「建中」状态两面板一致、`ai:vec:cancel` 仍能取消面板发起的任务。

### 6. preload + `src/global.d.ts`

`kbReconcile / kbSyncBooks(payload) / kbRemoveBook(bookId) / kbDeleteSources(ids) / kbVecIngest(payload) / onKbSyncProgress(cb) → unsub`。`BookSyncState` 类型加 `fingerprint?`。新增 `KbReconcileResult` 等类型导出。

## 渲染层改动

### 7. `SettingsModal.tsx`

`Tab` 加 `'kb'`，tabs 数组 AI 后插 `{ key: 'kb', label: '知识库' }`，body 加 `{activeTab === 'kb' && <KbSettingsPanel showToast={showToast} />}`。

### 8. 新组件 `src/components/settings/KbSettingsPanel.tsx`

结构（自上而下）：
1. **状态行**：nmem 圆点（绿在线/灰离线）+ 地址 + `checkedAt` + 「重新对账」按钮（转圈）+「全部去重」按钮（`aiNmemDedupe`，结果显示 toast）
2. **书列表**（滚动区，每行）：
   - 书名（truncate）
   - nmem 徽章：`已同步 vN`(绿) / `索引中`(蓝) / `远程失败`(红,title=原因) / `远程缺失`(黄) / `未同步`(灰) / `远程未知`(灰描边,离线) + 可选 `重复×N`(黄) + `内容已变更`(橙)
   - 向量徽章：`向量·{model}·{n}块`(绿) / `模型已变更`(橙,与当前 embedding 设置比对) / `未建`(灰) / `建立中`(蓝转圈,来自 `ai:vec:progress`/`aiVecStatus.running`)
   - 操作（小图标按钮）：同步/重传（`远程缺失`或`内容已变更`时 force）、移除远程(confirm)、建/重建向量（embedding 未配置则禁用+title 提示）、删向量(confirm)
3. **孤儿源区**（仅 online 且有 orphan 时显示）：每行名称+状态+版本+删除按钮；顶部「全部清理」
4. 离线横幅：「nmem 离线——远程状态未知，以下为本地账本记录」

数据流：挂载时 `kbReconcile()`；每次行内操作完成后重新 `kbReconcile()`（单一数据源，不做本地乐观拼接）。订阅 `onKbSyncProgress` 显示批量进度条（复用 reprocessProgress 模式）。

### 9. `AiSettingsPanel.tsx`

- 删除 `autoIngest` 开关行（约 L1295-1302）
- 删除「去重」按钮及 `dedupeState`/`handleDedupe`（约 L356-373、L1291）——迁至 KbSettingsPanel
- 保留 nmem enabled/baseUrl 配置（连接配置属 AI）

### 10. `BookShelf.tsx`（bookMenuGroups 约 L873）

第一组（或书籍操作组）追加：
```ts
{ id: 'kb-sync', label: '同步到知识库', icon: <Database …/>, onSelect: async () => { … window.api.kbSyncBooks({ bookIds: [book.id] }) … } }
```
结果 toast：成功「《title》已提交知识库同步」；`results[0].error` 给出原因。订阅进度非必需（单本快），直接 await 返回。

### 11. `BatchActionBar.tsx`

加「同步知识库」按钮（Database 图标）：`kbSyncBooks({ bookIds: [...selectedIds] })`，用面板级 progress state（仿 `reprocessProgress`：`同步 i/N`）——进度来自 `onKbSyncProgress` 事件；完成 toast `已同步 x/y 本` + `exitSelection()`。

## 兼容与边界

- 旧 `ingest-status.json` 无 `fingerprint` → `contentChanged=false`（不误报）；下次同步后自动带上
- `autoIngest` 字段保留在 `AiNmemSettings` 声明（标 deprecated 注释），merge 不炸；UI 与主进程均不再读取
- `ai:nmem:ingest`（AI 面板「同步本书」）与 `ai:nmem:sync-all` 保留——都是手动语义，不冲突
- `ai:nmem:book-status`（AI 对话「本书未同步」提示）不受影响
- 批量同步 vs AI 面板「同步本书」并发：`syncBook` in-flight 锁天然去重
- 同步中关闭设置弹窗：主进程任务继续，进度事件发向已销毁 webContents 需 `!event.sender.isDestroyed()` 守卫（照 `ai:vec:ingest` 模式）

## 测试

- 新 `tests/kbReconcile.test.ts`：`buildReconcileModel` 纯函数——分组/孤儿/重复计数/pickPreferredSource 主源/内容变更（双边有指纹才 true）/离线降级/向量元数据合并
- `tests/ingestWholeBook.test.ts`：适配 scheduler 瘦身（删 catchUp/getPendingBooks 相关用例），补 `fingerprint` 写入用例
- `readVectorMeta`：损坏文件返回 null 用例（可并入 `tests/vectorStore.test.ts`）

## CONTEXT.md 同步点（归档前）

- 文件索引：+`kbHandlers.ts`、`kb-reconcile.ts`、`KbSettingsPanel.tsx`；SettingsModal 改 6 tabs
- 「AI 对话/RAG」段：ingest 条目改为「纯手动同步」语义，删探针/catchUp 描述，加对账模型说明
- 「当前状态」：知识库条目更新；AGENTS.md 设置 tabs 行改 6 个
