# 表格显示（对话排版 + 正文表格）

## 需求

1. **AI 对话 / 章节大纲**：Markdown 表格在窄侧栏内可读——列多时可横向滚动，长英文串不撑破容器。
2. **正文阅读**：结构化书源（MD、EPUB/XHTML）里的表格解析成独立 `table` 块并渲染为真表格（表头、边框、横向滚动）。
3. **章节切分零破坏**：表格不能造成句子索引错位、章节范围空洞、块分区断裂。

## 验收标准

- [ ] `$ npm test` 中新增表格用例通过，且原有 parser / 结构与 TTS 用例不回归。
- [ ] MD 表（`| a | b |` + 分隔行）解析为 `type='table'`：`meta.table` 存行列 JSON，`text` 存 `a | b` 扁平文本（供 RAG/复制/降级），`ttsSkip=true`。
- [ ] EPUB `<table><tr><td>` 解析为单个 `table` 块，不再拆成一串段落；`thead`/全 `th` 行识别为表头。
- [ ] `normalizeBookData` 接受 `table` 块（不因未知类型把整本 structure 判废重建）。
- [ ] 表格块 `sentenceRange` 与前后块连续、章节范围仍是 `[0, sentences.length)` 的连续分区（`isValidStructure` 契约成立）。
- [ ] 正文渲染出 `<table>`，宽表横向滚动，`ttsSkip` 使其不朗读（听书列表灰显、播放自动跳过）。
- [ ] 对话与大屏 Markdown 表格列多时横向滚动、不撑破容器。

## 非目标

- PDF / TXT / HTML / DOCX 不产表格结构（这些书源本就没有 structure，走伪分块）。
- 不做 `colspan` / `rowspan` 合并（读取时忽略跨度，按出现顺序排版）。
- 不引入 KaTeX / 数学公式（另一话题）。
- 不改章节切分算法（`buildChaptersByMode` 保持纯句数驱动）。

## 影响范围

`src/global.d.ts`（BlockType）、`src/utils/tableBlock.ts`（新）、`src/utils/bookData.ts`（白名单）、`electron/services/parsers/mdParser.ts`、`electron/services/parsers/epubParser.ts`、`src/components/reader/ContentCard.tsx`、`src/components/ui/MarkdownTable.tsx`（新）、`src/components/ai/ChatMessages.tsx`、`src/components/reader/ChapterOutlinePanel.tsx`、`src/styles/globals.css`、`tests/*`。

## 风险与回滚

- 风险：旧书 structure 校验白名单漏加 `table` → 结构被判废。已纳入验收用例。
- 风险：表格文本进入 `sentences` 会改变新导入书的分章边界（机制不变、句数变了）；旧书不受影响。
- 回滚：改动独立于数据迁移，还原提交即可；已入库的 `table` 块在旧代码下会被判为非法结构并重建伪结构（内容不丢，表格退化为文本）。
