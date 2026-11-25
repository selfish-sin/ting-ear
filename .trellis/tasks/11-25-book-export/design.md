# Design · 书籍正文导出

## 分层

```
渲染层
  BookShelf 右键子菜单 / BatchActionBar 更多
    └─ useShelfBookOps.handleExportBook / useShelfBatchOps.handleBatchExportBooks
         └─ window.api.exportBook / exportBooks
IPC
  electron/ipc/bookExportHandlers.ts
    ├─ BookTaskService.load(bookId)   // worker 读整本，避免主线程同步读
    ├─ book-export.buildBookContent() // 纯函数
    └─ dialog.showSaveDialog / showOpenDialog + writeFileSync
纯函数
  electron/services/book-export.ts
    ├─ resolveExportFormat(sourceFormat, choice)
    ├─ collectExportChapters(book)    // structure blocks 优先，句子分块回退
    └─ renderMarkdown / renderTxt / renderHtml / buildEpubBuffer
```

## 契约

```ts
type BookExportFormatChoice = 'auto' | 'markdown' | 'txt'
type BookExportFormat = 'markdown' | 'txt' | 'html' | 'epub'

exportBook(bookId: string, format?: BookExportFormatChoice): Promise<{
  success: boolean; filePath?: string; format?: BookExportFormat
  canceled?: boolean; error?: string
}>

exportBooks(bookIds: string[], format?: BookExportFormatChoice): Promise<{
  success: boolean; canceled?: boolean; exported: number; failed: number
  results: Array<{ bookId: string; title: string; ok: boolean; filePath?: string; error?: string }>
  error?: string
}>
```

## 正文收集

- 章 = `book.chapters`；标题 = `customTitle || title || 第 N 章`。
- `book.structure[i].blocks` 非空时逐块转换：
  - `heading`：本章第一个 heading 视为章标题，跳过；其余转子标题（level clamp 2–6）。
  - `paragraph/quote/footnote/endnote → 段落`；`list → 条目`；`code → 代码块`；`table → readTableBlock` 生成表格；`page_break/toc_entry` 跳过。
- 无 block（骨架巨书）：`sentences.slice(start, start+count)` 每 5 句成段。

## 各格式

- **Markdown**：`# 书名` + 作者行 + 每章 `## 标题`；段落空行分隔；引用 `>`；列表 `-`；代码围栏；表格 GFM。
- **TXT**：书名/作者 + 章标题 + 段落空行；列表 `•`；表格制表符对齐。
- **HTML**：单文件、UTF-8、内联基础样式；段落 `<p>`、标题 `<h1..h6>`、引用 `<blockquote>`、列表 `<ul>`、代码 `<pre>`、表格 `<table>`。
- **EPUB**：`adm-zip` 打包 `mimetype`（首条、method=0）、`META-INF/container.xml`、`OEBPS/content.opf`、`nav.xhtml`、`style.css`、逐章 xhtml。

## 文件命名与冲突

- 单本：`showSaveDialog`，默认 `下载目录/<安全书名>.<ext>`。
- 批量：`showOpenDialog({properties:['openDirectory','createDirectory']})`，逐本写 `<安全书名>.<ext>`；`existsSync` 命中时追加 ` (2)`、` (3)`…
- 安全文件名：替换 `[\\/:*?"<>|]` 与控制符，trim，截断 80 字符；空回退 `book`。

## 实现顺序（commit 切分）

1. `book-export.ts` + 单元测试（格式解析/三种文本/EPUB）。
2. IPC `bookExportHandlers.ts` + 注册 + preload + `global.d.ts`。
3. 渲染层单本右键 + 批量入口与 toast。
4. CONTEXT.md 回写。

## 回滚

删除 IPC 注册与入口即可恢复原状；无数据迁移、无设置变更。

## 验证结果（2026-11-25，真实书 + Calibre）

- 样本：《尼采》海德格尔，`epub` 源，15921 句 / 52 章；生成 `export-auto.epub` ≈898 KB。
- `ebook-meta`：Title=尼采、Author=海德格尔、Language=zho。
- `ebook-convert EPUB→TXT`：转换成功，检测到章节；开头为「尼采 / 作者：海德格尔 / 第一部分」。
- `ebook-viewer`（Calibre 第三方阅读器）：书名页居中、中文正文/缩进/分页正常，目录面板可用。
- 发现并修复：EPUB 初版只有章节、没有书名页 → 新增 `OEBPS/titlepage.xhtml` 并排在 `spine` 首位。
- 未执行：官方 `epubcheck`（GitHub 发布包不可达，Maven 分发包缺运行时依赖）。

