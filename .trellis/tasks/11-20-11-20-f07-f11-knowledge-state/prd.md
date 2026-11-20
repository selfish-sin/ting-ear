# 11-20-f07-f11-knowledge-state

整改次序第 2 组「让知识状态可信」：评审 F07 / F08 / F10 / F11 / F09。
F05 / F06 涉及用户尚未提交的 Wiki 重写（9 个文件、+873 行），本轮不动。

## Goal

本地知识库的「已建立」必须可信：配置就绪、覆盖率、正文指纹三者缺一不可；
对话 prompt 的 60000 字符必须是硬上限；清洗规则切页不丢草稿。

## Requirements

- F07 配置就绪判定单点化：本地 GGUF 只要求模型文件路径，远程要求地址 + 模型名；
  AI 助手按钮、`ai:vec:ingest`、`kb:vec-ingest`、RAG 检索共用一份判定。
- F08 建库落盘覆盖率（`totalChunks` / `skippedChunks` / `chunkVersion`），
  按钮与横幅显示「部分完成（缺 N 块）」，不再一律显示已建立。
- F11 建库落盘正文指纹（`sourceFingerprint` = 书架 `contentFingerprint`），
  正文改动或模型变更 → 状态标「需重建」，检索时写可见日志证据。
- F10 `enforcePromptBudget` 硬上限：保留系统消息与当前提问，历史从近到远装，
  放不下整条省略或头尾压缩，并留 system 说明省略量；`toolHint` 拼接后再压一次。
- F09 清洗规则草稿存模块级单例（快照不一致自动作废），切页回来接着改；
  底部保存栏常驻并显示「未保存 / 已保存」，导航加未保存圆点，放弃才清草稿。

## Acceptance Criteria

- [x] 评审复现脚本 `reproduce.mts`：`localEmbeddingButtonDisabled` = false、`promptChars` ≤ 60000。
- [x] `tests/vectorStatus.test.ts`：就绪矩阵、覆盖率、状态优先级（正文 > 模型 > 部分 > 就绪）。
- [x] `tests/localIngest.test.ts`：部分失败时 `totalChunks/skippedChunks/sourceFingerprint` 落盘，done 事件带 skipped。
- [x] `tests/promptBudget.test.ts`：长历史、超长提问都不超过上限，当前提问完整保留。
- [x] `tests/cleanDraft.test.ts`：切页保留草稿、旧快照作废、放弃清空。
- [x] typecheck / lint / build / `npm test`（127 文件）全绿。
- [x] F05/F06：`resolveStatus` 核对文件存在性；账本写失败标 partial 且释放导出锁（`wikiExport`/`wikiExportService` 测试覆盖）。
- [ ] 真实模型 + 真实校对稿走一遍「正文改了 → 重建」的全链路（需用户环境与 Key）。
- [ ] 界面手动验收：部分完成横幅、琥珀色按钮、常驻保存栏、窄窗口「更多」菜单、范围徽标（需开发版实机点一遍）。

## Notes

- 回答里「披露证据覆盖范围」只做到日志与按钮态，对话正文尚未拼接覆盖率说明，留给后续统一做。
- 第 3 组 UI（阅读页窄窗口收拢、范围显示、空态、书架导入按钮、笔记命名、提示精简与重试）已并入本轮实现，全部为渲染层改动，无新增测试。
- Wiki 整本导出重写先作为基线提交（`feat(wiki): 整本按章边界打包导出（基线）`），F05/F06 修复叠在其后单独提交。
