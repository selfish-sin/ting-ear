# 独立评审交接提示词：转写台伴读记忆系统

> 用途：把这份提示词连同仓库路径一起交给另一个 AI，让它独立评审 `design.md` v3 与 `prd.md` v3。
> 注意：之前的 Preview Review 会话已关闭，不要依赖其中的界面状态或口头结论；所有判断以仓库文件为准。

---

## 0. 你的角色与任务

你是一名独立的技术设计评审者，不是实现者。

你的任务：判断这套「伴读记忆系统」的设计是否成立、是否可落地、是否还有会伤到用户数据或核心体验的漏洞，并给出按严重程度排序的修改建议。

你不负责：

- 写代码、改文件、提交。
- 重新讨论已经裁定的产品方向（见第 5 节），除非你有代码证据证明该裁定不可实现。
- 输出泛泛的“建议加监控/加日志/加抽象”式意见。每条意见必须能指到具体设计段落或源码行。

---

## 1. 背景与愿景（为什么做这个）

这是一个 Windows 上的 Electron 桌面阅读应用「听伴」。用户会一边读书一边口述评论，转写台把口述落成带章节锚点的 session，再由模型分析出小结、发现、段意图。

现状的问题：每次停录分析都是零上下文。用户三周前说过“我觉得康德这里在循环论证”，三周后读到相关章节说“我之前判断不对”，系统完全不记得。

这套系统要做的是**用户认知层**，不是书的内容层：

- 把用户的理解、困惑、立场、问题提炼成原子主张（claim）。
- 给 claim 状态机：active / needs_review / superseded / resolved / retracted。
- 每次停录分析后，额外调用一次 aux 模型做“整合遍”，产出 EXP/REV/CON/RES/DUP 五种动作，形成演进链。
- 下次分析时，把相关的旧 claim 注入小结 prompt，让模型知道“你之前卡在哪、后来怎么修正的”。
- 面板让用户查看、编辑、删除、改状态、合并，模型永不物理删除、永不改写既有文本。

典型故事：

1. 首轮：用户说“康德这里在循环论证” → 记为 stance。
2. 数周后：用户说“这里把先验统觉作为前提而非结论，我之前的判断不对” → 旧 claim superseded，新 claim predecessor 指向旧 claim。
3. 再下次分析：系统注入这条演进链，小结能体现“你修正过对先验演绎的判断”。
4. 另一条困惑被后续章节解答 → confusion resolved，演进链保留。

长期愿景：从“书的记忆”走向“读者认知的记忆”，跨书积累阅读倾向，但本期只做当前书 + 全局两层，不做跨书自动升华。

### 与既有三层的关系

| 层 | 记什么 | 本任务关系 |
|---|---|---|
| nmem | 书里写了什么（检索索引） | 不重叠，不改角色 |
| atlas | 书里有哪些实体、在哪章 | 不重叠，不改角色 |
| LLM Wiki | 书内容知识页（外部应用） | 本期不集成，只保留 claim id/章节锚点 |
| **本系统** | 用户怎么理解、哪里卡住、立场如何演变 | 本任务 |

硬边界：不做 embedding、不做图数据库、不做定时整合、不让 Agent 自主改记忆。

---

## 2. 当前状态

- 任务目录：`.trellis/tasks/11-20-11-20-transcript-memory-system/`
- 设计已到 **v3**，PRD 已到 **v3**。
- **尚未写任何业务代码**，下一步才是 S1。
- 任务等级 M2：主进程 / IPC / 渲染层，多模块，垂直切片 S1-S6。
- 上一轮评审（`design-review.md`）已发现 6 个 P0，并已合入 v3；你的重点是找**剩下的问题**，不是复述已修项。

---

## 3. 必读材料与阅读顺序

按这个顺序读，避免一上来陷入细节：

1. `AGENTS.md` —— 项目工作流、风险分级、门禁、提交纪律。
2. `CONTEXT.md` —— 架构、文件索引、数据流、坑点；与源码冲突时以源码为准。
3. `.trellis/spec/two-editions.md` —— 日常版 vs 开发版，测试和改动的红线。
4. `prd.md` v3 —— 需求、用户故事、FR、AC、不做项、影响范围。
5. `design.md` v3 —— 技术方案。重点看：
   - 2.1 架构与模块边界
   - 2.2 IPC 与事件契约
   - 2.3 数据模型 / 存储 / 删书 / 幂等
   - 2.4 quote 校验
   - 2.5 整合遍
   - 2.6 注入策略
   - 2.7 面板与证据跳转
   - 2.8 失败降级与开关
   - 2.9 切片
   - 2.10 测试与验收
6. `design-review.md` —— 上一轮评审记录；看“已裁定”与“已修”，不要重复报。
7. 再按需读源码（见第 4 节的文件清单）。

---

## 4. 项目基线（评判前必须知道的事实）

如果这些事实与你的直觉冲突，以仓库代码为准。

### 4.1 技术形态

- Electron 桌面应用，主进程 Node，渲染层 React + TypeScript + Zustand。
- **没有对外 HTTP API**；所有前后端契约是 IPC：preload `window.api` ↔ `src/global.d.ts` 的 `Api` ↔ 主进程 handler。
- 数据是 `dataDir` 下的 JSON 文件，不是数据库。
- 构建/验证命令：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build`。
- 测试是 `tests/*.test.ts` + tsx；组件测试用 `react-dom/server` 静态渲染，**没有 jsdom / testing-library**，点击交互只能真实 Electron 手测。

### 4.2 两套运行实体（红线）

| | 日常版 | 开发版 |
|---|---|---|
| 程序 | `D:\TingEar\app\win-unpacked\听伴.exe` | 本仓库源码，`npm run dev` |
| 业务数据 | `D:\TingEar\data\`（`dataDir`） | `%APPDATA%\ting-ear\dev\听伴\` |
| 配置 | `%APPDATA%\ting-ear\听伴\` | `%APPDATA%\ting-ear\dev\听伴\` |

不允许改 `win-unpacked\` 里的打包文件；测试性导入/删书/改配置只在开发版；不要主动打包日常版。

### 4.3 关键源码入口

| 关注点 | 文件 |
|---|---|
| 停录分析主流程、小结 prompt、quote 锚定 | `electron/services/transcript-analysis.ts` |
| session 读写、`.bak`、每 session 队列 | `electron/services/transcript-service.ts` |
| 公共原子写 | `electron/utils/atomicWrite.ts` |
| 转写 IPC | `electron/ipc/transcriptHandlers.ts` |
| 删书 IPC | `electron/ipc/fileHandlers.ts` |
| aux 引擎解析 | `src/aiSettings.ts`（`resolveEngine`） |
| 右栏 Tab、分析进度 handler | `src/components/reader/AiReaderView.tsx` |
| 侧栏替代内容渲染 | `src/components/ai/AiChatPanel.tsx` |
| 转写面板、段列表 | `src/components/reader/TranscriptPanel.tsx` |
| 转写状态 | `src/stores/transcriptStore.ts` |
| 书籍删除 / 书架删除调用 | `src/stores/bookStore.ts`、`src/components/bookshelf/useShelfBookOps.ts` |
| 语音设置 | `src/components/settings/AsrSettingsPanel.tsx` |
| 设置默认值 | `electron/services/settings-service.ts` |
| 共享类型 | `src/global.d.ts` |

### 4.4 成本与平台

- `resolveEngine(settings, 'aux')` 在 `'auto'` 时**跟随对话引擎**，不是自动选最便宜档。
- 每次有效停录会额外调用一次 aux，整合 prompt 可达上万 token 量级；所以 `memoryEnabled` 默认关闭。
- 平台是 Windows：文件名不能含 `:`；`global` / `__global__` 是保留字符串。
- 用户的认知记忆是不可重建数据，设计上不能静默清库或覆盖。

---

## 5. 已裁定事项（不要重复推翻）

这些是上一轮评审后用户明确裁定的，除非你有代码证据证明不可实现，否则不要重新讨论方向：

1. 记忆结果用独立 `transcript:memoryResult` 事件，不复用 `transcript:analysisProgress`。
2. 证据跳转必须拆 `activeSession`（录音唯一）与 `viewSession`（历史只读）；录音/分析中禁止跳转只是额外保护。
3. 删书不做 `.deleting` 两阶段；书删除成功后 best-effort 清书级记忆，失败只 warning，不回滚书删除。
4. 损坏副本文件名用 `corrupt-<epochMs>-<shortUuid>.bak`；`schemaVersion > 当前版本` 只读报错，不隔离、不覆盖。
5. `userEdited` 是**文本冻结、状态可迁**：模型不得改文本，但 REV/CON/RES/DUP 可改状态，CASCADE 可标 needs_review。
6. quote 只能来自该 evidence 自己的 `segmentIds`，多段必须按 session 顺序连续相邻；仅命中 correctedText 记 `quoteSource='corrected'`。
7. 同目标冲突优先级：**REV > CON > RES > DUP**。
8. 幂等键是 `{sessionId, inputFingerprint}`，指纹来自 saved session 输入，不引用 MemoryFile.revision；重新分析可显式 `forceMemoryConsolidation` 强制重跑。
9. 默认关闭；设置页显示实际 aux 引擎与额外调用提示；PRD 不再写“自动选最便宜档”。
10. UI 统一叫「伴读记忆」，IPC 统一 `transcript:memory:*`；Memory 类型统一放 `src/global.d.ts`。
11. 整合输出预算约 12 个 actions、`maxTokens=3000`；超预算丢弃并记日志。

---

## 6. 重点审查清单（找新问题）

不要逐条打勾，优先找下面这些“可能真正出事”的地方：

### 6.1 数据与一致性

- `lastConsolidation` 只记录 session 指纹，不包含记忆状态：用户先手动编辑/删除 claim，再用同一 session 重新分析时，默认会跳过整合。这个行为是否可接受？会不会让用户觉得“我改的东西没被考虑”？
- 每文件串行队列能否覆盖“整合写入”与“面板编辑/删除/合并”交错的所有路径？`mutate` 内二次校验是否足以避免静默覆盖？
- 书级与全局分两次原子写，`partial` 之后是否有重放/对账机制？没有的话，用户看到的状态是否可解释？
- `deleteBookMemory` 是 best-effort：删书成功后清理失败会留残留文件。残留是否会被下一次导入的同名/同 id 书误读？需要在设计里明确吗？
- `schemaVersion` 未来版本只读：主分析在读取失败时是否仍能继续？面板如何让用户理解“记忆不可用但书还能读”？

### 6.2 证据与 origin

- quote 连续段规则是否会误伤正常口述？VAD 切段、ASR 纠错、用户停顿导致的“不连续”比例有多大？是否需要“允许 gaps ≤ 1 段”的折中？
- `correctedText` 是模型清洗文本，用它验证 `user_stated` 是否会把模型润色当成用户原话？`quoteSource` 的 UI 表达是否足够？
- 证据跳转在书正文重构、章节 key 漂移、session 被删、跨书目标不存在时的组合路径，是否都有明确结果？
- 用户编辑 claim 文本后，旧 quote 与新文本不再对应，UI/导出/未来 Wiki 引用是否会产生误解？

### 6.3 整合质量与成本

- 整合 prompt 同时放 summary/findings 和原始段，是否会让模型重复归纳、放大 findings 的错误？
- 12 个 actions + `maxTokens=3000` 在中文长 claim 下是否够用？截断半截 JSON 的处理是否只有“整轮失败”这一种？
- 整合模型看到的是“最多 80 条旧 claim”的子集，但执行端对完整文件校验；模型对没看到的 claim 做 DUP/REV 时，误判率如何控制？
- 模型输出 `text` 上限 200 字，是否会把复杂认知压扁？与用户编辑 500 字的落差是否会造成困惑？
- 每次停录一次额外调用，对高频阅读用户的实际成本是否可接受？默认关闭是否足够，还是需要“每次确认/每日预算”？

### 6.4 注入效果

- 注入块放在小结消息末尾，是否会让模型把旧记忆当成“本轮书内容”或“用户本轮说的话”？现有 prompt 的防混淆措辞是否足够？
- A/B/C 三类候选与 0.20 bigram 阈值，是否会在真实中文文本上选出无关 claim 或漏掉相关 claim？建议用真实 session 做离线回放验证吗？
- 没有评论/提问时全局不注入，是否符合“跨书阅读倾向”的愿景？
- 注入块 4,000 字 + 主分析 14,000 字，是否会挤掉本次正文/段分析结果的上下文？

### 6.5 面板与交互

- 第三 Tab 加入后，`AiChatPanel` 的 header/`alternativeContent`/键盘焦点/滚动位置是否有隐藏耦合？
- 证据跳转要同时改 `viewSession`、打开右栏、切 Tab、设置 focus、滚动高亮；这些状态更新是否可能互相覆盖或产生两次渲染？
- 面板加载与整合完成事件并发时，本地状态替换是否会丢失用户正在编辑的草稿？
- 演进链在损坏数据（环、悬挂 predecessor、跨文件引用）下是否会死循环或渲染爆炸？
- 理解缺口按 chapterKey 聚合，空 chapterKey、已删除书、全局 claim 的归组是否符合用户直觉？

### 6.6 工程与验收

- S1-S6 的切片是否真的可独立提交、独立回滚？有没有哪片其实依赖后一片的数据形状？
- 测试计划是否还有“假完成”风险：SSR 断言能否证明面板真的调用了 IPC？两轮 integration 是否可能只测了 stub 而没测真实 prompt 差异？
- 没有 jsdom 的前提下，证据点击、确认框、Tab 切换只能手测；验收标准是否写清了“手测哪几步、看什么证据”？
- 新增 5 个 IPC + 1 个事件 + 1 个可选参数，preload / global.d.ts / handler 三方一致性是否有明确的检查点？
- Windows 文件名、中文路径、长路径、dataDir 切换，是否有未覆盖的边界？

---

## 7. 评判标准与输出格式

### 7.1 什么算“成立”

- 设计能直接映射到现有代码结构，不需要推翻 Electron/IPC/JSON 存储的基本形态。
- 每条核心用户故事都有可验证的落点（代码位置 + 测试/手测步骤）。
- 用户数据不会因崩溃、降级、并发、删书而静默丢失。
- 成本与默认行为对用户可解释、可关闭、可回滚。
- 切片顺序能保证每片都可独立验证，不出现“前后片互相等”的死锁。

### 7.2 输出格式（请严格遵守）

先给结论，再给问题：

```
## 结论
ready for S1 / needs changes before S1 / needs redesign

## P0（会导致数据丢失、核心故事失效或不可实现）
### [简短标题]
- 证据：`design.md:行号` 或 `src/...:行号`
- 影响：
- 最小修法：
- 影响切片/AC：

## P1（会明显打折，但可在实现中修）
...

## P2（文档清晰度/可维护性）
...

## 与已裁定项的关系
- 新发现：
- 认为某条裁定不成立（必须附代码证据）：

## 最需要先解决的 3 件事
1.
2.
3.
```

要求：

- 每条意见必须有证据（设计段落号或源码行号），不要只说“建议考虑”。
- 区分“设计缺陷”和“实现细节”：实现细节放 P1/P2，不要伪装成 P0。
- 不要重报第 5 节已裁定项；如果你认为某条裁定本身错了，单独列在“认为某条裁定不成立”并给证据。
- 不要输出完整替代设计，只给最小修法。
- 不要修改任何文件，不要运行会写数据的命令；只读代码和文档。

---

## 8. 禁止事项

- 不修改 `win-unpacked\` 下的打包产物。
- 不在日常版数据目录做测试性操作。
- 不把 `out/`、`dist/`、日志、缓存、`*-main.zip` 纳入评审证据。
- 不引用已关闭的 Preview Review 会话作为事实来源。
- 不因为“设计文档写了”就认为代码已实现；所有结论以当前仓库源码为准。
