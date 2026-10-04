# PRD：临时复制文本支持生成本章简述/大纲

## 背景与根因

「快速文本」粘贴、剪贴板全局热键、悬浮球/OCR 朗读都走 `App.tsx#startReadingText`：
在渲染层用随机 uuid 拼一个**纯内存 BookData**（title=剪贴板文本，chapters 单章），
经 `activateReadingBook` → `enterPlayerSession` 进入 AI 阅读页，但**从不写入分片书架**
（`updateBookAndPersist` 的 map 不会新增 books[] 条目）。

AI 阅读默认打开「本章简述」面板，懒触发 `ai:outline:generate` →
`resolveCanonicalOutlineInput`（electron/services/ai/outline-input.ts:25）
用 bookId 去书架库 `loadSingleBook` → 查无此书 → 返回 `book not found`，
面板红条报错，简述/大纲无法生成。`ai:outline:get` 同样失败。

AI 对话不受影响（chapterFullText 由渲染层随请求提供，主进程不查书架），不在本次范围。

## 需求

1. 临时文本（剪贴板/OCR/悬浮球/快速文本面板进入的内存书）在 AI 阅读页可以正常：
   - 读取简述缓存（会话内）；
   - 自动懒生成本章简述；手动「生成简述/重新生成」；手动选字数覆盖。
2. 长文本被伪结构切成多章时，每一章（渲染层展示的章）都能生成简述。
3. 临时文本的「全书大纲」手动入口（单章循环）同样可用。
4. 不改变书架正式书籍的任何行为：主进程对书架书仍只信任库内 canonical 正文，
   渲染层随包带的正文不得覆盖库内文本（保留 outline-input 的防伪造不变量）。
5. 错误仍可见：参数非法 / 库文件损坏 / LLM 失败按现有路径返回 error，禁止静默吞错。

## 方案决策

- **契约扩展（不改原通道）**：`ChapterOutlineGenerateRequest` 增加可选
  `ephemeralText?: { chapterTitle: string; sentences: string[] }`。
  渲染层仅对内存临时书携带该字段。
- **主进程回退顺序**：先 `loadSingleBook`；命中书架 → 完全走现有 canonical 路径
  （忽略 ephemeralText）；库文件损坏 → 仍报 `book data is invalid`（不得用包内文本掩盖损坏）；
  仅在**查无此书**且 ephemeralText 通过严格校验（string[]、非空、长度上限、标题字符串）
  时，构造 canonical input（`ephemeral: true` 标记）。
- **临时简述不入库不落盘**：临时书 id 每次粘贴都是新 uuid，落盘 outlines/<id>.json
  永不复用只会制造孤儿文件。临时产物存主进程**进程内有界 Map**（上限 64 条，FIFO 淘汰），
  get/generate 都查它；应用重启即清空（可接受，临时文本本就一次性）。
- **临时书标记**：BookData 增加可选 `ephemeral?: boolean`，仅 `startReadingText`
  构造的内存书置 true；渲染层据此决定是否携带 ephemeralText（章句子从当前展示章
  sentenceRange 切，与正文/伪结构同源）。

## 验收标准

1. 粘贴/快速文本朗读进入 AI 阅读页，展开本章简述：不再出现 `book not found`，
   能自动生成并渲染 markdown 简述；短章显示「本章较短」。
2. 「重新生成」（force）与字数手动覆盖（100/500/…）对临时文本生效。
3. 长临时文本（伪结构多章）切章后每章可独立生成；切回已生成章不重复调 LLM（内存缓存命中）。
4. 书架正式书回归：篡改渲染层请求带 ephemeralText 不影响结果（仍以库内正文为准）；
   chapterKey 不匹配仍被拒；库 JSON 损坏仍报 book data is invalid。
5. `ai:outline:regenerate-all` 行为不变（只扫书架，不含临时书）。
6. 自动门禁绿：`npm run typecheck` / `npm run lint` / `npm test`（新增 outline-input
   ephemeral 分支与缓存用例）/ `npm run build`。
7. 用户真实环境亲测验收（临时文本 + 正式书各一条路径）。

## 不做项

- 临时文本不入书架、不写 outlines/ 目录、不进 ingest/知识库、不写进度/历史书。
- 不改 AI 对话/RAG 链路（已可用）。
- 不做临时简述跨会话持久化。
- 不改快速文本面板本身的粘贴/清洗交互。

## 影响范围

- `src/global.d.ts`：请求类型 + BookData.ephemeral（契约）
- `electron/services/ai/outline-input.ts`：ephemeral 回退 + 校验
- `electron/services/ai/outline-batch.ts`：有界内存缓存 + ephemeral 生成分支（不落盘）
- `electron/ipc/aiHandlers.ts`：get/generate 两通道接线
- `src/App.tsx`：tempBook 标记 ephemeral
- `src/components/reader/AiReaderView.tsx`：请求携带当前章句子/标题（单章 + 全书手动入口）
- `tests/`：新增/扩展用例
- CONTEXT.md（归档时回写）

## 风险与回滚

- 风险：渲染层包内正文被用于伪造书架书简述 → 由「书架命中优先、忽略包内文本」单点强制消除。
- 风险：IPC 载荷过大 → sentences 数量上限校验（10 万句，实际 LLM 上下文先于该上限失败，错误正常上报）。
- 回滚：单任务提交点清晰，revert 本任务提交即可恢复原行为。
