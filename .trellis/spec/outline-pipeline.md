# 章节大纲流水线（repository v4，纯文本内容简述 schema=3）

> 适用范围：`electron/services/ai/outline-*.ts`、`electron/ipc/aiHandlers.ts`（`ai:outline:*`）、`src/components/reader/ChapterOutlinePanel.tsx`
>
> 最近核对：2026-11-08（自 `CONTEXT.md` 拆出）
> 母文档 `CONTEXT.md`「章节大纲」留指针，细节以本文件为准。

---

| 模块 | 作用 |
|---|---|
| `outline-input.ts` | 从分片库重载当前章，校验 chapterKey，不信任 renderer 正文；`sentences: string[]` |
| `outline-generator.ts` | 纯 LLM 生成（短章策略、整章一次、字数智能路由）；**不落盘**。产出纯文本 `summary` + `summaryLength` |
| `outline-queue.ts` | 进程级 FIFO 单飞行 |
| `outline-batch.ts` | 单章/批量生成编排，`generateChapterOutlineRecord` 写 repository；新写入 `schemaVersion=3` |
| `outline-repository.ts` | `outlines/<bookId>.json`，写入 `OUTLINE_CACHE_VERSION=4`，**可读 v3～当前**；`schemaVersion` 命中标记；`loadBookSummaries(bookId)` 只收 schema>=3 且 status∈{generated,short_chapter} 且有 summary 的记录按 chapterIndex 升序返回（全书模式 prompt 素材） |
| IPC | `ai:outline:get/generate/regenerate-all/cancel-batch`（update/legacy-generate 已随死代码清理删除） |

切章只读缓存，不自动生成。**展开大纲面板时若无缓存则自动触发（懒触发）**。缓存键：`bookId + chapterKey + sentenceContentHash`。

**命中规则**：hash 匹配 + `schemaVersion >= 3` + status∈{generated, short_chapter} → 跳过 LLM。旧 schema（1/2）**有意作废**（形态完全不同）→ 视为 miss，触发重生。日志：`[outline-cache] hit|miss|force|write`。

**产物形态**：schema=3 = markdown 格式内容简述（`summary` + `summaryLength`），一句总起 + 2~4 个加粗小标题段落 + 小结收束，有实质内容。

**生成策略**：整章一次（不分块）；`chooseSummaryLength(charCount, tiers)` 按章字符数智能路由目标字数，路由档位可在设置→AI→大纲编辑（`outlineLengthTiers`，默认：≤2000 不生成 / ≤4000→100 / ≤8000→500 / ≤20000→1000 / ≤50000→2000 / >50000→5000）；阅读器面板也可手动选字数覆盖路由；`maxTokens = 目标字数 × 2.5`（最低 1024）；prompt 含 `{N}` 占位符运行时替换。旧默认 prompt（目录式 + ChapterBrief，含被编辑过的）通过关键词检测自动迁移到新默认。

**UI**：`ChapterOutlinePanel` 单面板，默认收起；展开时若无缓存自动生成。有 summary 用 `ReactMarkdown`（复用 `.ai-markdown` 样式）渲染，无缓存显示「展开时自动生成」+ 手动按钮。