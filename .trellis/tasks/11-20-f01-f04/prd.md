# PRD · 数据安全四项修复（F01–F04）

来源：`.trellis/tasks/11-20-quality-ux-completeness-review/review.md` 整改次序第 1 组「先保护已有数据」。

## 范围

| 编号 | 问题 | 本轮目标 |
|---|---|---|
| F01 | `toggleBookmark` / `addBookmark` 只按句定位，同一句的笔记会被当书签删除或阻塞新增书签 | 记录类型显式化：只有 `kind !== 'note'` 的记录参与书签切换与去重 |
| F02 | 笔记写盘失败仍提示成功；设置保存失败无感知 | IPC 返回可检查结果；前端只有拿到成功才提示成功，失败回滚并可见 |
| F03 | 数据迁移覆盖目标已有文件，且不拒绝目标是源子目录 | 迁移前做包含关系与全量冲突预检；先落暂存目录再整体切换 |
| F04 | 「删除全部」遗漏 `transcripts/`、`memory/`、`vectors/`、`atlas/` 等 | 单一数据类别清单，按清单删除并回传实际删除/失败项；界面文案与实际范围一致 |

## 验收标准

1. 同一句有多条笔记时，连续 `toggleBookmark`：笔记的 id / quote / note 全部不变；书签按次增删。
2. `bookmark:save` 写盘失败时 IPC 返回 `{success:false}`；`addNote` 返回 `failed` 并回滚乐观插入；`addBookmark` 抛出、界面提示失败而不是「已添加」。
3. `saveSettings` 在 handler 返回失败时向前端返回 `{success:false,error}`；清洗规则保存失败提示错误并保留草稿（dirty 仍为 true）。
4. 迁移到非空目录时返回失败并列出冲突文件；目标位于源目录内时直接拒绝。
5. `clearCache('all')` 后 `transcripts/`、`memory/`、`vectors/`、`atlas/`、`wiki-sync.json`、`ingest-status.json` 等均不存在；`backgrounds/` 与配置目录 `settings.json` 保留并在界面说明。
6. `npm run typecheck` / `npm run lint` / `npm test` 全绿，新增测试覆盖上述失败场景。

## 不做项

- F05–F11（Wiki 账本、知识库状态、对话预算等）留待第 2 组。
- UI 布局项（阅读小窗口、欢迎区、书架导入按钮、固定保存栏、导航改名）留待第 3 组。
- 不做数据自动备份/恢复功能，不引入新依赖，不改日常版打包。

## 影响范围

- `src/stores/bookmarkStore.ts`、`src/stores/settingsStore.ts`、`src/global.d.ts`
- `electron/ipc/bookmarkHandlers.ts`、`electron/ipc/fileHandlers.ts`
- 新增 `src/dataScope.ts`、`electron/services/data-maintenance.ts`
- `src/components/CleanRulesSettings.tsx`、`src/components/settings/SystemSettingsPage.tsx`
- 新增 `tests/bookmarkKind.test.ts`、`tests/persistContract.test.ts`、`tests/dataMigration.test.ts`、`tests/dataMaintenance.test.ts`

## 风险与回滚

- 迁移改为「非空目标即拒绝」会让原先能覆盖的用法变严格；界面提示需给出可操作建议（换空目录/先手动整理）。回滚 = 还原 fileHandlers 该分支。
- `clearCache('all')` 删除范围扩大不可撤销；确认弹窗必须写明新增范围。回滚 = 还原数据类别清单。
