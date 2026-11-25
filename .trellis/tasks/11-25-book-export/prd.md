# 书籍正文导出

## Goal

为书架增加「导出书籍」能力：把一本书的当前正文（清洗/校对后的 canonical 文本）导出为可离线阅读/二次编辑的文件。

## Requirements

| 编号 | 需求 |
|---|---|
| R1 | 单本入口：书架右键菜单「导出书籍」子菜单，含「跟随原格式」「Markdown」「TXT」三项 |
| R2 | 批量入口：批量操作栏「更多」中提供同样三种格式，按选中书逐本导出 |
| R3 | 「跟随原格式」映射：`txt→.txt`、`md→.md`、`html/htm→.html`、`epub→.epub`；`pdf/docx/mobi/azw/azw3/prc` 与其他未知格式回退 `.md` |
| R4 | 导出内容 = 当前正文（`book.sentences` / `book.structure` 的 canonical 文本），含书名、作者、章节标题；不导出书签、笔记、AI 大纲 |
| R5 | 章节与段落：优先使用 `book.structure` 的 block（标题层级/引用/列表/代码/表格）；无 block 的巨书按章内句子每 5 句成段回退 |
| R6 | 单本走保存对话框（默认目录=下载目录，默认文件名=安全化的书名+扩展名）；批量走目录选择框，目录内逐本写 `<书名>.<ext>`，重名追加 ` (2)` |
| R7 | 失败可见：无正文、写盘失败、取消分别返回明确结果；批量返回成功/失败计数与逐本错误 |
| R8 | IPC 契约三方一致：`preload.ts` ↔ `src/global.d.ts` ↔ handler；渲染层禁止自行拼正文 |
| R9 | 新增纯函数导出模块可单测：格式解析、Markdown/TXT/HTML 生成、EPUB（zip）结构 |

## Acceptance Criteria

1. 书架右键「导出书籍 → Markdown」对任一 TXT/EPUB/DOCX 书生成 `.md`，包含 `# 书名`、作者行与各章标题；正文为当前清洗后文本。
2. 「跟随原格式」对 TXT 书生成 `.txt`、MD 书生成 `.md`、HTML 书生成 `.html`、EPUB 书生成可被解压校验的 `.epub`；DOCX/PDF/MOBI 回退 `.md`。
3. 导出的 EPUB 含 `mimetype`（首个条目、未压缩）、`META-INF/container.xml`、`OEBPS/content.opf`、`OEBPS/nav.xhtml` 与逐章 xhtml。
4. 批量选择 3 本不同格式的书执行「跟随原格式」，目标目录出现 3 个对应扩展名文件；同名文件自动加 ` (2)` 不覆盖。
5. 取消保存/取消目录选择不写任何文件，且 UI 不报错误。
6. 无正文书返回「该书无正文内容」；写盘失败返回具体错误。
7. `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全绿；新增 `tests/bookExport.test.ts`。
8. 开发版真实路径亲测：单本三种格式各导一次 + 批量一次。

## 不做项

- 不导出书签/笔记/大纲/音频；不生成 PDF/DOCX/MOBI（避免重排失真）。
- 不改 Wiki 导出、校对稿导出、音频导出行为。
- 不新增第三方依赖（EPUB 用已有 `adm-zip`）。
- 不改日常版打包与数据目录。

## 影响范围

- 新增：`electron/services/book-export.ts`、`electron/ipc/bookExportHandlers.ts`、`tests/bookExport.test.ts`
- 修改：`electron/ipc/fileHandlers.ts`（注册 handler）、`electron/preload.ts`、`src/global.d.ts`、`src/components/bookshelf/useShelfBookOps.ts`、`useShelfBatchOps.ts`、`src/components/BookShelf.tsx`、`src/components/bookshelf/BatchActionBar.tsx`
- 文档：`CONTEXT.md` 文件索引与当前状态

## 风险与回滚

- **格式失真**：仅做文本级导出；EPUB 重新排版，读器兼容性以 zip 结构测试兜底。
- **大书阻塞**：正文加载走 `BookTaskService.load`（worker），字符串拼装在主进程一次性完成；批量逐本串行。
- **覆盖风险**：批量写文件前检查同名并追加序号；单本由系统保存框确认。
- **回滚**：删除新模块与入口即可；不影响既有数据与导出通道。
