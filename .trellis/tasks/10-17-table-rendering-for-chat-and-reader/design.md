# Design

## 数据模型

`BlockType` 增加 `'table'`。表格数据不进 `Block` 新字段，复用 `meta: Record<string,string>`：

```jsonc
{ "type": "table", "text": "名称 | 数值\n甲 | 1", // 扁平文本：RAG/复制/降级
  "meta": { "table": "{\"rows\":[[\"名称\",\"数值\"],[\"甲\",\"1\"]],\"header\":true}" },
  "ttsSkip": true, "sentenceRange": [start, end) }
```

单点定义在 `src/utils/tableBlock.ts`：`normalizeTableRows` / `toTableBlockFields` / `readTableBlock`（限额：300 行 × 16 列 × 500 字，防超宽表拖崩渲染与 JSON 体积）。

### 扩展字段（2026-10-18）

```jsonc
{ "rows": [["参数",""],["A","1"],["","2"]], "header": true,
  "merges": [{ "row": 0, "col": 0, "rowSpan": 1, "colSpan": 2 }],
  "caption": "表 2-1 参数", "truncated": true }
```

- `colspan/rowspan` 在归一化层展开成矩形网格：锚点保留文字并记 `merges`，被覆盖格子写空串；读回时 `keepEmptyRows/keepEmptyCells` 保住占位，避免错位。
- `caption` 同时进 `block.text` 首行（句子索引/检索/降级都能看到），`meta.table` 只负责渲染说明。
- `truncated` 是解析时算出的持久标记（读回时重算不出来），渲染层据此显示提示。
- 表宽取「各行 colspan 之和」最大值，畸形 `colspan=99` 不会凭空撑出 16 列。

## 句子与章节切分

- 表格块仍由 `deriveSentences` 按 `block.text` 拆句 → 句子索引连续，`isValidStructure` 的「块=章内连续分区」不变。
- 章节切分仍是纯句数驱动（`buildChaptersByMode`），本改动不碰算法；表格只是把原先散落的段落行合并成一个块，句数略减。
- `ttsSkip=true`：听书跳过（`isSentenceTtsSkipped` 按块范围判定），正文不显示「朗读本段」。
- 校对导入重建伪结构后表格退化为文本（`a | b` 行），内容不丢。

## 解析

- mdParser：索引循环中检测「表头行 + 分隔行」，向下吃掉连续含 `|` 行；单元格支持 `\|` 转义；空表降级为段落。
- epubParser：`<table>` 分支收集 `tr/td/th`（`thead` 或全 `th` 首行为表头），生成一个 table 块；解析不到行时回退原容器递归。
- 不新增 HTML/TXT/DOCX/PDF 表格支持（这些书源无 structure）。

## 渲染

- `src/components/ui/MarkdownTable.tsx`：`ReactMarkdown.components.table`，外层 `overflow-x-auto` 包裹，供 `ChatMessages` 与 `ChapterOutlinePanel` 共用。
- `ContentCard`：`type==='table'` 渲染 `readTableBlock(block)` 的表格；meta 损坏/缺失回退 `block.text` 预格式文本（`|` 保留，不吞内容）。
- `globals.css`：正文表格浅/深色边框、表头底色；AI 表格补 `overflow-wrap:anywhere`。

## 实现顺序（= 提交切分）

1. 数据模型 + 共享工具 + `STRUCTURED_BLOCK_TYPES`（含 normalize 用例）。
2. MD 解析表格（含用例）。
3. EPUB 解析表格（含用例）。
4. 正文渲染 + 对话/大纲表格滚动（含渲染用例）。
