# 章节标题形态契约（chapter-title kinds）

> 来源任务：09-13-ai-chapter-title-generation（2026-09-13 归档）

## 唯一判定出口

`src/utils/chapterBuilder.ts` 的 `classifyChapterTitle(title)` 是章节标题形态的
**单点判定**。任何需要「按标题形态分流」的新功能（AI 章节名、批量统计、目录美化……）
必须复用它，禁止各处自写正则（防不变量 A 处校验 B 处放宽）。

## 五形态

| kind | 样式 | 产生点 | AI 章节名是否处理 |
|---|---|---|---|
| `original` | 原文自带（第一章 XXX） | TXT 标记/EPUB TOC/MD `#`/`detectHeadingBoundaries` | **否** |
| `pseudo` | 纯编号「第N部分」 | `buildPseudoChapterTitle`（无边界伪分章/merged 硬切） | **否**（用户裁定保留编号风格） |
| `part-suffix` | 「原名（第N部分）」 | `buildPartSuffix`（超长章 >400 切段） | 是 |
| `merged-join` | 「A · B · C」 | `mergeGroup`（smart 合并/custom 手动合并，分隔符=空格+U+00B7+空格） | 是 |
| `placeholder` | 未命名/全文/正文/全书 | 空标题兜底/txtParser 单章 fallback | 是 |

## 不变量

1. **AI 名必须 parse 回 `original` 形态才可落库**（`chapter-title.ts`
   `parseChapterTitleOutput` 双防护：整体形态前置检查 + 净标题二次检查）。
   这同时是幂等保证：AI 名不属于目标形态 → 重复触发天然跳过，无需额外标记。
2. `merged-join` 判定用 `split(' · ')`（带空格间隔号）；原文人名/书名间隔号
   （U+00B7 两侧无空格）不误判。
3. AI 名走 `customTitle` 字段（显示优先级 `customTitle > title > originalTitle`），
   `title/originalTitle` 不动 → 可恢复、可追溯；`chapterKey=index:startIndex:sentenceCount`
   不含标题 → 改名不影响大纲缓存/进度/书签。
4. 落库必须走 `bookStore.renameChaptersBatch`（一次 `updateBookAndPersist`），
   禁止循环调用单章 `renameChapter`（N 次落盘）。
