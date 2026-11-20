# PRD：转写台伴读记忆系统（v3，2026-11-20 终审合入）

> 2026-11-20 Build 前补充独立评审结论。实施以 [设计](design.md) 和 [执行计划](implement.md) 为准。

> 2026-11-20 用户确认停录只保存可编辑转写，整理与提问由用户发起。人工编辑、主动问答、结果管理和录音可靠性需求见 [交互修订与交接](interaction-revision.md)，该补充优先于下文的停录自动分析描述。当前完成需求提炼，待其它 Agent 实施。

## 背景与定位

朗读伴读转写台已能积累"用户 × 书 × 章节 × 原文"的结构化评论资产（sessions/<sessionId>.json，含段、intent、章节锚点、章节视图、分析产物），但每次停录分析都是零上下文——模型不记得你上次说过什么。用户读《纯粹理性批判》时表达过对先验演绎的困惑，三周后读到相关章节，系统应当记得那个困惑、知道它是否已被解答。

本系统为转写台建立**带状态机的认知记忆**：把用户认知提炼为原子主张（claim），每次停录分析后由模型对记忆做整合（expound/revise/conclude/resolve/duplicate），让下一次分析能基于既有认知连续推进。

系统三层边界（与既有系统不重叠）：

- **nmem**（书的内容层）：检索用的原文索引，记"书里写了什么"。nmem 走可逆停用观察，角色变化不影响本系统数据。
- **atlas**（书的结构层）：实体/共现/指代，记"书里有哪些实体、在哪章出现"。
- **LLM Wiki**（可读知识层，外部独立应用）：书内容知识页、概念页、作者背景，选型与联动路线见 `.trellis/spec/wiki-layer.md`。本任务不实现 Wiki 集成，只保证 claim id/章节锚点可被外部 Markdown 引用。
- **本系统**（认知层）：记"用户怎么理解、哪里卡住、立场如何演变"，跨书可追溯；非学科特化。

用户故事：读《纯粹理性批判》先验演绎章时说"我觉得康德这里就是在循环论证"→ 记为 stance 主张，锚定该章。几周后读"客观演绎"节时说"这里他把先验统觉作为前提而非结论，我之前的判断不对"→ 旧主张被 revise（superseded），新主张指向旧主张形成演进链。下次再读此书，小结 Agent 得到旧记忆注入，产出"你之前修正过对先验演绎循环论证的判断"式的连续认知。另一例：某困惑被后续章节解答 → 旧 confusion 被 resolve，演进链完整保留。

## 功能性需求

### FR-1 认知条目模型（claim）

每条 claim 字段：`id` / `bookId`（书级或 null=全局）/ `chapterKey?` / `kind`（understanding | confusion | stance | question）/ `text`（模型 1～200 字，用户编辑 1～500 字）/ `status`（active | superseded | resolved | retracted | needs_review）/ `origin`（user_stated | model_inferred）/ `confidence`（0-1）/ `evidence[]`（`{sessionId, segmentIds[], chapterKey?, chapterTitle?, quote?, quoteSource?, note?}`）/ `premises[]`（依赖的其他 claim id，可为空）/ `predecessor?`（演进指向前一条 claim id）/ `createdAt` / `updatedAt` / `userEdited`。evidence 另由程序填写 `bookId/bookContentHash/possiblyStale`，模型输出不接受这些字段。

- **origin 程序校验**：`origin=user_stated` 必须带 `evidence.quote`，且 quote 须能在该 evidence 自己的 `segmentIds` 对应的 `intent=comment/question` 段中精确包含匹配（复用 normalizeQuote 思路）。多段必须按 session 原顺序连续相邻后拼接，不允许任意挑段；匹配不上由程序强制降级为 `model_inferred`，不得只靠模型自觉标注。仅命中 correctedText 时记 `quoteSource='corrected'`，UI 不得展示成逐字原话。
- `confidence` 由程序按独立证据数/证据类型的确定规则推导（具体规则 design 定），模型不得直接填写；重复表述不是独立证据。
- `premises` 在 EXP/REV 时由模型声明，仅当逻辑上明确依赖才填、宁缺毋滥；执行端校验目标 id 存在且状态合法。
- **userEdited 是文本冻结，不是整条冻结**：模型不得改写 userEdited 的 `text`；但 REV/CON/RES/DUP 可以改状态或刷新时间，CASCADE 也可以标 `needs_review`。用户编辑模型条目后仍不迁移 origin（user_stated 必须有 session quote）。

### FR-2 双层记忆

- **书级**：`memory/<bookId>.json`，该书全部 claim。
- **全局**：`memory/global.json`，跨书/与具体书无关的用户认知画像。
- 每条 claim 创建时判定归属：锚定书内容 → 书级；跨书或纯用户倾向 → 全局。归属由整合模型建议、程序校验 bookId 合法性。
- 书内容 contentHash 变化不删记忆，只标记证据可能漂移；删书成功后 best-effort 删除书级记忆（二次确认），清理失败不回滚书删除、只返回 warning；全局记忆保留。

### FR-3 记忆注入（分析时）

- 停录分析的 summary/发现提示词在**有旧记忆时**注入相关旧 claim（本书优先 + 全局补充，基于本次已完成的段分析结果按章节/相关性筛选，预算封顶，具体条数与字符预算 design 定）。
- **只注入 active**；`needs_review` 注入时必须带"待复核"标记；superseded/retracted/resolved 不注入（演进链在面板可见）。
- 无旧记忆时提示词与现状逐字一致；Wiki 注入不在本任务范围。

### FR-4 整合遍（consolidation pass）

停录分析完成后追加一次 aux 引擎调用：把本次会话发现与**本书全量 active/needs_review claim 的紧凑列表**（id+kind+status+日期+text，条数/字符封顶；全局补充按需）比对，产出五动作，单次最多 12 个动作：

- **EXP**（expound 展开）：发现新认知 → 新增 claim。
- **REV**（revise 修正）：本次认知修正了某条旧 claim → 旧 claim 置 superseded，新 claim 置 active 并记 predecessor。
- **CON**（conclude 收回）：用户撤回某旧认知 → 旧 claim 置 retracted，不新建。
- **RES**（resolve 解答）：旧 confusion/question 被解答 → 旧 claim 置 resolved，保存可核实的解答 evidence。REV、CON、RES 均需本轮有效口述段支撑。其他 kind 的 RES 拒绝。
- **DUP**（duplicate 重复）：与旧 claim 重复 → 仅刷新旧 claim 的 updatedAt（目标存在才执行），不产生新 claim。

**幂等与重试**：书级和全局分别原子记录 `{sessionId, inputFingerprint}`。相同输入只提交未完成侧，两侧均完成时跳过。指纹用保存会话的稳定业务字段计算，排除生成型 finding ID 和记忆文件 revision。「仅重新分析」始终跳过整合，「强制重新整合」提示费用，部分失败可由用户基于已保存的同一结果补未完成侧。

**执行端硬校验**：REV/CON/RES/DUP 目标 id 必须存在且为 active/needs_review，否则丢弃该动作并写 logs.json；target 所在文件决定写入文件，REV 的新旧 claim 必须同 scope，合法的 global CON/DUP 不得按“跨文件”误杀；REV 的 predecessor 必须等于目标 id；同一目标在一次整合中被多个冲突动作命中时按 **REV > CON > RES > DUP** 互斥优先级执行；只能对 active/needs_review 做状态迁移，禁止 superseded/retracted 等无意义二次迁移。userEdited 条目允许状态迁移，但模型不得改其文本。
**模型整合路径永不物理删除**，只改 status。

### FR-5 前提级联（CASCADE）

REV/CON 使某 claim 被 supersede/retract 时，若其他 active claim 的 premises 包含它 → 这些依赖项标 `needs_review`（提示词引导"认知连续性"而非事实判定）。仅标记，不自动改文本、不级联删除；依赖项即使是 userEdited 也允许标记，因为只改状态不改文本。

### FR-6 伴读记忆面板

转写台新增"伴读记忆"面板：

- 书级视图（当前书）/ 全局视图。
- 按状态分组：active / needs_review / resolved / superseded / retracted。
- **理解缺口清单**：active confusion/question + needs_review 按章节聚合，作为"我哪里还没读懂"的地图（不新增数据，只增视图）。
- 每条 claim：kind 标签、状态徽章、origin 标签（用户原话/模型推断）、置信度、证据（章节锚点 + chapterTitle + 跳原段）、演进链可视化（predecessor 链）。
- 用户操作：编辑文本 / 删除 / 手动改 status / 合并重复。**用户手动删除属用户主权，允许物理删除**（二次确认），删除中间节点时后继 predecessor 重接到被删节点的前驱；与模型永不物理删区分。
- userEdited 标记：文本只读，但状态可迁；整合遍模型不得改其文本，仍可 REV/CON/RES/DUP 或 CASCADE 标 needs_review。

### FR-7 失败与降级

- 整合遍失败（aux 不可用/超时/解析失败）：仅跳过本次整合并写 logs.json + Toast，主分析产物照常落盘；记忆结果走独立事件，不改主分析忙碌态/错误态。
- 存储走原子写（tmp+rename）；读到损坏文件不覆盖原文件，备份为 `.bak` 后用空记忆继续并提示；`schemaVersion > 当前版本` 只读报错，不隔离、不覆盖；全局文件写走串行队列。
- aux 的 `'auto'` 默认跟随对话引擎，不是自动选最便宜档；设置页显示实际解析到的引擎，并提示每次有效停录额外调用一次。`memoryEnabled` 默认关闭，用户手动开启；整合失败不自动重试。

### FR-8 认知纪律（提示词契约）

- 观察与推断分离：每条 claim 标 `origin`；user_stated 的证据必须可定位且通过程序校验。
- 模型不得改写任何既有 claim 的文本，尤其是 origin=user_stated；修正只能通过 REV 把旧条目置 superseded 并新建 claim（predecessor 指向旧条目），不能 EXP 式润色覆盖原文本。
- 重复不是证据：同一主张重复出现不提升 confidence，需独立来源（不同 session/章节）。

## 不做项（本期明确排除）

- LLM Wiki 应用集成、书源导出、Wiki 检索读回（另开任务，见 wiki-layer.md）。
- 向量数据库 / embedding 索引 / 知识图谱数据库（claim 用 JSON 文件；整合全量紧凑列表）。
- Agent 自主改写、自我编辑记忆（无人工确认不得改用户文本）。
- 自动定时整合、跨书自动升华（先做手动触发 + 停录触发，全局层跨书综合留二期）。
- 学科专用字段或中医等特化提示词。
- 遗忘/衰减策略（字段预留 status，算法二期）。
- 分享、多用户。

## 验收标准

1. 停录分析后，书级 `memory/<bookId>.json` 出现 claim，字段齐全（含 origin/evidence/premises/status/时间戳与程序填写的 evidence 溯源字段）；user_stated 均通过 quote 程序校验，多段 quote 按 session 顺序连续相邻，未通过者降级 model_inferred。
2. 读到损坏记忆文件不覆盖原文件，有 .bak，有提示，流程继续；`schemaVersion > 当前版本` 只读报错，不隔离、不覆盖、不写空文件。
3. 用康德原句做三轮跨章验收。第一轮记录观点，第二轮引用旧判断并生成 REV，第三轮能说明修正关系。无旧记忆时行为与现状一致。A→B→A、finding ID 变化、部分失败与显式跳过均按幂等规则执行。
4. 整合遍五动作各至少一例可验证：REV 后旧 claim superseded + 新 claim predecessor 正确；CON 后 retracted；RES 后 resolved；DUP 无新条目；目标不存在/状态非法的动作被丢弃并写 logs；同目标冲突按 REV > CON > RES > DUP 执行。
5. 前提级联：A 被 REV 后，premises=[A] 的 B 标 needs_review（B 为 userEdited 也允许）；整合遍永无物理删除，用户面板删除可物理删，且删除中间节点后后继 predecessor 重接到前驱。
6. 用户编辑 claim 文本后 userEdited=true 且文本冻结；下一次整合遍模型不得改写其文本，但可以改状态（REV/CON/RES/DUP）或由 CASCADE 标 needs_review。
7. 伴读记忆面板可按状态过滤、跳证据原段、看演进链；理解缺口清单正确聚合 active confusion/question + needs_review；历史会话查看不覆盖当前录音会话。
8. 书级、全局分流正确，异步写入按文件串行。`global`/`__global__` 大小写变体均不能作为书 ID。大小写文件别名、健康备份和目录迁移冲突须有用例证明原资料可恢复且目标未被覆盖。
9. 整合遍失败不影响主分析产物落盘，有日志与 Toast；无旧记忆时分析提示词与现状一致；`memoryEnabled` 默认 false 时第二次 aux 不发生。
10. `npm run typecheck` + `npm run lint` + `npm test` 全绿；新增测试覆盖 `memoryStore`（原子写/损坏备份/未来版本只读/串行写/删除幂等）与 `consolidation`（五动作/连续段 quote/级联/降级/执行端校验/优先级/userEdited 状态）与 `memoryInjection`（status 过滤/预算/无记忆一致/短 claim 过滤）。

## 影响范围

- 新增 `electron/services/ai/memory-store.ts`、`electron/services/ai/consolidation.ts`、`electron/services/ai/memory-injection.ts`、`electron/ipc/transcriptMemoryHandlers.ts`。
- 修改 `electron/services/transcript-analysis.ts`（小结前注入旧记忆、applyAnalysis 后触发整合与独立 `transcript:memoryResult` 事件）；不在 `transcript-service.ts` 触发整合。
- 新增 IPC：`transcript:memory:get`、`transcript:memory:update`、`transcript:memory:delete`、`transcript:memory:changeStatus`、`transcript:memory:merge`；preload 与 `global.d.ts` 三方同步。
- 扩展 `transcriptRunAnalysis` 的可选第三参，支持自动整合、仅重分析、强制整合和基于保存指纹重试未完成侧。重新分析时提供显式选择。
- 渲染层新增 `src/components/reader/TranscriptMemoryPanel.tsx`；修改 `AiReaderView.tsx`（第三 Tab、active/view session、记忆刷新、跨书跳转）、`TranscriptPanel.tsx`（段锚点/focus）、`transcriptStore.ts`（pendingEvidence）、`App.tsx`（onOpenBookAt）。
- 修改设置与删书链路：`AsrSettingsPanel.tsx`（展开 `settings.transcript`，默认关闭，显示 aux 实际引擎）、`bookStore.ts` / `useShelfBookOps.ts`（去重 deleteBook）、`fileHandlers.ts`（删书成功后 best-effort 清理记忆）、`settings-service.ts`（`memoryEnabled` 默认值）。
- Memory 类型统一放 `src/global.d.ts`，主进程反向 import；数据目录新增 `memory/<bookId>.json`、`memory/global.json`。备份策略已定：普通 `.bak` 单份，损坏副本 `corrupt-<epochMs>-<shortUuid>.bak` 每书最多 3 份。

## 风险与回滚

- 模型幻觉 id/误判 REV → 执行端目标存在性与状态校验 + origin + 面板可改 + 模型侧永不删除兜底。
- 前提误标导致级联误伤 → needs_review 仅标记不自动改；用户一键恢复 active。
- 数据文件损坏 → 原子写 + .bak + 损坏隔离；未来版本只读，避免降级覆盖；整合失败降级不阻塞主流程。
- 删书记忆清理失败 → 不回滚书籍删除，只留 warning 与残留路径；不引入暂存目录和崩溃恢复。
- 成本超预期 → `memoryEnabled` 默认关闭，开启页显示实际 aux 引擎与额外调用提示。
- 回滚：删除 `memory/` 目录即回到现状（分析产物不受影响）；功能可由设置开关整体关闭。
- 与 Wiki 层衔接：claim id 与章节锚点可被外部 Markdown 引用；Wiki 只读快照后续另开任务，不双写。
