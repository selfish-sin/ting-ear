# 伴读记忆层（转写台）

适用范围：`electron/services/ai/memory-*`、`consolidation.ts`、`electron/ipc/transcriptMemoryHandlers.ts`、
`src/components/reader/TranscriptMemoryPanel.tsx`、`AiReaderView.tsx` 的记忆相关接线。

## 运行开关

- `settings.transcript.memoryEnabled`，**默认 false**。每次停录会多一次 aux 调用，属付费行为。
- 关闭时：已保存记忆仍可读、可编辑；不再注入、不再整合；`retry` 返回可见失败而不是静默成功。
- 开关读取走 `isMemoryEnabled` 依赖（主进程每次实时读 settings），不要在服务构造时缓存布尔值。

## 分析入口四态

`transcriptRunAnalysis(bookId, sessionId, { memoryConsolidation, expectedMemoryInputFingerprint })`

| 模式 | 主分析 | 记忆整合 | 说明 |
|---|---|---|---|
| `auto`（省略默认） | 跑 | 跑（幂等） | 停录自动分析用 |
| `skip` | 跑 | 不跑 | 手动重分析，不重复花 aux |
| `force` | 跑 | 强制重跑两侧 | 用户显式要求重来 |
| `retry` | 不跑 | 只补记忆 | 需已完成分析；带指纹校验 |

- 幂等键 = `sessionId + computeConsolidationFingerprint(session)`；两侧文件各自记 receipt。
- 只有两侧 receipt 都存在才跳过；单侧缺失会补该侧。
- `retry` 的 `expectedMemoryInputFingerprint` 与实际不一致时拒绝（防止对旧分析补记忆）。

## 事件与状态

- 记忆结果走**独立事件** `transcript:memoryResult`，不得塞进 `transcript:analysisProgress`，也不改
  `session.analysis.status`——主分析成功与记忆失败必须解耦。
- 主分析先落盘并 emit done，再整合；整合失败只影响记忆，不回滚小结。

## 数据与写入

- `memory/<bookId>.json`（书级）与 `memory/global.json`（全局），`bookId=null` 是全局的唯一入口；
  `global` / `__global__` 及路径分隔符一律 `invalid_request`。
- 所有写入走 `MemoryStore.mutate`：同一文件串行、原子写 + `.bak`、损坏隔离为 `corrupt-<epoch>-<uuid>.bak`。
- 未来版本（`schemaVersion > 当前`）只读报错，不隔离、不写空文件。
- 整合遍**永不物理删除**；只有用户面板删除会物理删，且后继 `predecessor` 重接到被删条目的前驱。
- 删书成功后 best-effort 删书级记忆，失败只 warning；全局文件不动。数据目录迁移前用
  `checkMemoryMigrationConflicts` 预检，同名即拒绝迁移，避免覆盖目标已有认知。
- 书已被删除时，迟到的整合结果直接丢弃（`bookExists` 检查），不要在已删书上重建文件。

## 注入约定

- 只取 `active` / `needs_review`；本章 > 未分章 > 文本相关 > 其它；每章 ≤4 条、总 ≤12 条、≤5000 字。
- 同话题（同 kind、同章键、文本重合 ≥0.6）合并，正文用首条，其余作「另一次记录」。
- 失效证据不阻断注入，按条标「证据可能已过期」；`needs_review` 标出。
- 只有本书没有强相关条目时，才补最多 3 条跨书条目。
- 注入块必须明确「可能过时、仅作对照、不要当成本轮发言」。

## 证据与 UI

- 发现保留**双出处**：`oralSource`（sessionId + segmentIds + 时间范围）与 `textSource`
  （bookId + contentHash + chapterKey/sentenceIndex/quote）。旧数据缺字段时按 `anchor` 兼容。
- `textSource.sentenceIndex` 缺失表示只能到章：面板不得假装定位到原句，跳转失败要退到章首并提示。
- 口述证据打开历史会话只读视图（`openViewSession`），不得覆盖活动录音会话；录音/分析中禁止证据跳转。
- 面板状态分组：理解缺口（active confusion/question）→ 当前认知 → 待复核 → 已退役（折叠）。
- 用户编辑后 `userEdited=true` 且文本冻结；后续整合只能改状态/由 CASCADE 标 `needs_review`，不得改写文本。

## 测试基线

`tests/memoryStore.test.ts`、`tests/consolidation.test.ts`、`tests/memoryInjection.test.ts`、
`tests/memoryIpc.test.ts`、`tests/transcriptMemoryIntegration.test.ts`。
改记忆链路必须跑 `npm test`（当前 110 类全绿）与 `npm run typecheck`。
