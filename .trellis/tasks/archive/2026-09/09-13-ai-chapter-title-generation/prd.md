# PRD：AI 根据章节内容生成章节名（阅读页手动触发）

## 背景与现状

章节标题的 5 种产生路径（`chapterBuilder.ts`）：

| # | 路径 | 代码位置 | 标题样式 | 场景 |
|---|---|---|---|---|
| P1 | 原章标题 | TXT 章节标记 / EPUB TOC / MD `#` / `detectHeadingBoundaries`(:700) | 原文自带 | 书有结构 |
| P2 | 纯编号伪分章 | `buildPseudoChapterTitle`(:104) | 「第一部分/第二部分…」 | 无边界机械切（无标记 TXT、merged 硬切） |
| P3 | 硬切后缀 | `buildPartSuffix`(:109) | 「原名（第N部分）」 | 章 >400 句切段，第 2 段起内容偏离原名 |
| P4 | 合并拼接 | `mergeGroup`(:305) | 「首章 · 次章 · …」 | smart 合并 / custom 手动合并 |
| P5 | 占位名 | `:481` 空标题兜底、`txtParser:177` | 「未命名」「全文」 | 兜底 |

P3/P4/P5 是「程序拼出来、经过后期处理的」名字，目录里难用；AI 可按章节内容起有意义的名字。

现有可复用管道：
- `bookStore.ts:260` `renameChapter`：写 `customTitle`（≠originalTitle 时），同步更新 `structure[i].title`；`resetChapterTitle`(:274) 恢复原名
- 显示优先级 `customTitle > title > originalTitle`（`bookData.ts:227`）
- `chapterKey = index:startIndex:sentenceCount`（`bookData.ts:231`）不含标题 → 改名不影响大纲缓存/进度/书签

## 需求

1. **纯手动触发，无任何自动触发**（不做导入自动、不做预选页写库自动、不加设置开关）。
2. 入口在 **AI 阅读页**：
   - 当前章生成（单章）；
   - **一键全书**：对全书所有符合改名范围的章节批量生成。
3. **改名范围**（形态判定）：仅 P3（「原名（第N部分）」结尾）、P4（含「 · 」拼接）、P5（「未命名/全文/正文/全书」）。
   P1 原章与 P2 纯「第N部分」**一律不动**。
4. 生成依据：章节开头若干句（预算约 400 字）+ 书名 + 章节句数，走 **aux 辅助任务引擎**（`resolveEngine(settings,'aux')`，复用现有链路，无新增设置 UI）。
5. 落库：AI 名走 `customTitle` 通道（复用 `renameChapter` 语义），可随时恢复原名；批量时合并为一次落盘。
6. 错误可见：生成失败的章节保留原标题，Toast + logs.json 呈现（禁静默吞错）。

## 方案决策

- **形态分类纯函数** `classifyChapterTitle(title): 'original' | 'pseudo' | 'part-suffix' | 'merged-join' | 'placeholder'`——保守判定：
  - P4 = 含「 · 」分隔且非单章原文样式；P3 = `（第N部分）`结尾；P5 = 全等占位名集合；P2 = 全题 `^第[一二…]+部分$`；其余 = P1。
  - 仅 `part-suffix | merged-join | placeholder` 参与 AI 命名。
- **幂等**：AI 起的名不属于 P3/P4/P5 形态 → 重复触发天然跳过，无需额外标记。
- **IPC 契约**：新增 `ai:chapter-title:generate`（preload ↔ global.d.ts ↔ handler 三方一致）；渲染层随请求携带每章 `{ index, title, sampleText, sentenceCount }`（临时书 ephemeral 不参与）；主进程并发 2–3 调 aux 引擎，返回 `{ index, title? , error? }`。
- **落库**：渲染层 `bookStore` 新增批量改名 action（一次 `updateBookAndPersist`），structure 同步沿用现语义。
- **prompt**：要求 2–16 字、概括内容、禁止编号/书名复述；解析失败或空名 → 该章保留原标题并计入失败。

## 验收标准

1. 阅读页对当前章手动触发：P3/P4/P5 章生成 AI 名并立即显示（customTitle 生效），P1/P2 章不动。
2. 一键全书：批量生成带进度/结果反馈；失败章节保留原标题且失败原因可见（Toast/logs）。
3. 重复触发：已 AI 命名（不在 P3/P4/P5 形态）章节自动跳过，不重复调 LLM。
4. 恢复原名后章节标题回到 originalTitle；再次触发可重新生成。
5. 大纲缓存、播放进度、书签在改名后均不受影响（chapterKey 不含标题）。
6. 临时文本书（ephemeral）不出现该入口。
7. 门禁绿：`npm run typecheck` / `npm run lint` / `npm test`（新增形态分类与批量落库用例）/ `npm run build`。
8. 用户真实环境亲测：至少一本 smart/custom 合并书 + 一本含超长章硬切的书。

## 不做项

- 导入自动触发、预选页写库自动触发、设置开关（纯手动，设置零改动）。
- 书架右键/批量栏入口（本轮不做，后续有需要再提）。
- 听书模式（PlayerView）入口。
- 临时文本（ephemeral）书的章节命名。

## 影响范围

- `src/utils/chapterBuilder.ts`（或新纯函数文件）：`classifyChapterTitle`
- `src/global.d.ts` + `electron/preload.ts`：IPC 契约
- `electron/ipc/aiHandlers.ts`：`ai:chapter-title:generate` handler（aux 引擎、并发控制）
- `src/stores/bookStore.ts`：批量改名 action
- `src/components/reader/AiReaderView.tsx` / `ChapterOutlinePanel.tsx`：触发入口 UI + 进度反馈
- `tests/`：形态分类、批量落库、IPC 校验用例
- CONTEXT.md（归档时回写）

## 风险与回滚

- 形态误判（原章标题恰好含「 · 」或以「（第N部分）」结尾）：影响面仅限「被多起一个可回退的名字」，不碰正文；规则保守化（P4 需 ≥2 个「 · 」分隔段）。
- LLM 起名质量差/超长：prompt 硬约束 2–16 字 + 解析层截断；失败保留原标题。
- 回滚：单任务提交，revert 即恢复原行为（customTitle 本就可清）。
