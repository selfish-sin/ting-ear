# 书籍索引（atlas）与阅读笔记（notes）设计讨论

> 日期：2026-11-18｜基线提交 `7f9210b`｜状态：设计讨论，未授权改代码
> 本文只回答「做什么、怎么做、有哪些坑」，不含任务拆解与排期承诺。

## 0. 两个查证结论（推翻了初版设想）

**结论一：不需要新建「笔记层」——`Bookmark` 已经是它的 80%。**

`Bookmark` 结构（`src/global.d.ts:834-843`）已含 `{ id, bookId, bookTitle?, sentenceIndex, chapterIndex, content, note, createdAt }`；`BookmarksView.tsx` 已有搜索（content/note/bookTitle）、按书分组折叠、备注编辑、跳回原句、删除确认；`bookmarkStore.ts` 已有乐观更新。

真实差距只有四点：

| 差距 | 证据 | 影响 |
|---|---|---|
| 入口只在听书模式 | `addBookmark`/`toggleBookmark` 全仓仅被 `PlayerView.tsx:227-228,542-603` 调用，`AiReaderView` 无调用 | `readerMode` 默认 `ai-reading`，**书签对主流程几乎不可达** |
| 只能整句 | `PlayerView` 写入 `content: sentenceText.slice(0,60)` | 无法保存选中片段 |
| 不进对话 | `payload.quotes` 只收选区文本（`aiStore.ts:352,420`） | 笔记从未参与 prompt |
| 存储原始 | 每次增删改 `saveBookmarks(全量数组)`（`bookmarkStore.ts:44,55,65`） | 规模小可接受，但无缓存/防抖/迁移 |

所以方向一应改名为**「书签升级为笔记」**，不新建 `notes.json`、不新建「知识」页（现有 `bookmarks` 视图改个名字与能力即可）。

**结论二：Edge TTS 的 SSML 只发 prosody，不支持读音标注。**

`edge-adapter.ts:100-107` 的 `buildSsml` 把文本 `escapeXml` 后塞进 `<prosody rate volume>`，没有任何 `<phoneme>` 处理。要支持人名多音字必须改协议层并验证服务端是否接受 `phoneme`（`edge-drm.ts` 已说明这是自建 ws 反协议实现）——**属未验证风险，不作为 atlas 的卖点**。

另一条相关事实：项目内**没有 JSON 结构化输出解析的先例**。`outline-generator.ts:197-209` 只做 `raw.trim()` + `length>20`；`suggestions-parser.ts` 是行式容错；`cleanRulePrompt.ts` 的严格 JSON 是给外部模型人工复制用的，不在程序内解析。atlas 若用 JSON，等于给模型输出漂移开一个新故障面。

---

## 1. 方向一：书签升级为笔记

### 1.1 数据模型演进

```ts
// src/global.d.ts:834  在现有 Bookmark 上增量，不改既有字段语义
interface Bookmark {
  id: string
  bookId: string
  bookTitle?: string
  sentenceIndex: number
  chapterIndex: number
  content: string          // 现有：整句截断 60 字
  note: string             // 现有：用户批注
  createdAt: string

  // 新增（全部可选，旧记录读入后按缺省值处理）
  kind?: 'bookmark' | 'note'   // 缺省 = 'bookmark'
  quote?: string               // 选中片段全文；有值说明是片段笔记
  chapterKey?: string          // `${index}:${startIndex}:${sentenceCount}`
  anchorHash?: string          // 定位句首 20 字的哈希/原文，用于索引漂移后重定位
  entityIds?: string[]         // 预留：与 atlas 实体挂钩
}
```

**为什么要 `chapterKey` + `anchorHash`**：`sentenceIndex` 不稳定，这是已发生过的真实事故——导入校对稿会把 7671 句覆盖成 6009 句（`CONTEXT.md:121` 有完整记录）。现有 `bookData.mapChaptersToNewSentences` 已经有「按首句 20 字前缀匹配重建章节」的能力，笔记重定位应复用它，而不是信任 `sentenceIndex`。

定位策略（三级降级）：
1. `chapterKey` 存在且当前书仍在 → 该章内用 `anchorHash` 找句
2. `chapterKey` 失配 → 全书范围按 `anchorHash` 找句（有命中就更新 `sentenceIndex`）
3. 都找不到 → 笔记保留但标灰「原文已变更，定位失效」，**不删除**（删用户数据比错位更糟）

### 1.2 入口（N1，必做）

`SelectionPopup.tsx` 已具备全部前置能力：

- `readSelectionInContainer`（L125-155）一次返回 `{ text, rect, sentenceIndex, range }`
- `findSentenceIndexFromRange`（L88-123）从 `data-sentence-index` 回溯句号

只需加一个 prop `onSaveNote?: (payload: { text: string; sentenceIndex: number }) => void`，由 `AiReaderView` 注入（它知道 `bookId` 与 `activeChapter`）。

**判重逻辑必须改**：`bookmarkStore.addBookmark`（L31-34）现在按 `(bookId, sentenceIndex)` 判重，同一句只能有一条。片段笔记必须放开这一约束：

- `toggleBookmark` 保持句子级语义不变（播放器书签图标）
- 新增 `addNote` 不做句级判重，仅按 `(bookId, anchorHash, quote)` 做幂等去重

### 1.3 对话注入（N3）

插入点已查证：`buildPromptMessages`（`chat-prompt.ts:316-434`）的层顺序为
`system → webSearch → readerContext → chapterFullText → bookEvidence → web-results → selected-quotes → history`（L341-359）。

笔记层建议**紧贴 `selectedQuotes` 之前**（L356 与 L357 之间）：

```
...[system, user]  // <my-notes>，自带 policy
```

三条硬约束：

1. **必须自带 `perItemBudget` 封顶**（`text-budget.ts:52-59`）。60000 字符守卫的丢弃链只覆盖 `<chapter-full-text>` → `<web-results>` → `<reader-context>`（L396-428），证据/引用/历史永不丢。笔记层若「永不丢」又无自带上限，三者叠加会顶穿 60000 而守卫无层可丢，只能被模型端静默截断。建议：总上限 4000-8000 字符，单条 ≤ `PER_ITEM_CAP_CHARS`(4000)。
2. **`[M1]` 需要三处联动**：`src/utils/aiCitations.ts:29-53` 现有两条正则 `/\[(\d+)](?!\()/` 与 `/\[([WA]\d+)](?!\()/` 都不匹配 `M` → 需加第三条替换为 `#ting-ear-note-M{n}`；`ChatMessages.tsx:129-147` 加对应 `a` 分支；新建 `NoteCitationPopover`（可照 `CitationPopover` 骨架）。
3. **不要新增 `AiQuestionCategory`**。`classifyQuestion`（`chat-prompt.ts:71-84`）里 `quotes.length>0 → 'selection'` 优先于一切；若为笔记新增分类，要同步改 `shouldPrefetchBookRetrieve`(L87-94)、`shouldPrefetchExternalEvidence`(L100-106) 与 `global.d.ts:1182` 的联合类型——收益不足以覆盖这个改动面。

开关建议：默认「本书笔记作为参考」开，可在对话页设置里关。**不做**「手动勾选某几条笔记」——选区已有 5 条引用上限的交互负担，再叠一层会更难用。

### 1.4 主题聚合（N4，暂缓）

用 `embedding-caller` 给笔记算向量、聚类出「你最近关注的主题」。看起来很美，但：

- 换 embedding 模型/维度必须重建（`VectorCompatError` 是既有坑，`CONTEXT.md:177`）
- 笔记 <20 条时聚类无意义
- 收益无法验收（「主题」对不对是主观判断）

**结论：等笔记量上到几百条再评估，不进第一期。**

---

## 2. 方向二：书籍索引 atlas

### 2.1 定位与命名

不叫「知识图谱」（暗示图数据库 + 可视化）。叫**书籍索引**，文件 `atlas/<safeBookId>.json`，与 `outlines/` 同级。

一句话定位：**把「谁/什么概念在哪些章出现过」变成可精确查询的索引，让检索从「向量碰运气」变成「先查索引再取原文」**。

### 2.2 数据模型

```ts
// atlas/<safeBookId>.json
interface AtlasFile {
  version: 1
  bookId: string
  contentHash: string        // = structureMeta.contentHash，变了才判定失效
  generatedAt: string
  entities: AtlasEntity[]    // 书级实体池，不绑章
  relations: AtlasRelation[] // 共现统计生成，非模型编造
  chapterStatus: Record<string, {
    status: 'extracted' | 'failed'
    contentHash: string      // 抽该章时的 contentHash
    entityCount: number
    extractedAt: string
  }>
}

interface AtlasEntity {
  id: string                 // 'e_0001'，文件内稳定
  name: string               // 标准名
  kind: 'person' | 'concept' | 'term' | 'place' | 'org'
  aliases: string[]
  definition: string         // ≤60 字，基于首次出现章
  firstChapter: number       // 全局章下标
  mentions: Array<{ chapterIndex: number; chapterKey: string; count: number }>
  profileByChapter?: Record<number, string>  // 仅 person：按章演进（防剧透用）
}

interface AtlasRelation {
  a: string; b: string
  kind: 'cooccur'
  weight: number             // 共现章数 / min(两实体出现章数)
  chapters: number[]
}
```

三个设计决策及其理由：

| 决策 | 理由 |
|---|---|
| `mentions` 按章聚合，**不存句级** | 句级位置可实时从 `chapters` + 字符串匹配算出（`indexOf` 几万次在几十毫秒内）；存句级会让一本 30 章书的 json 涨到几 MB |
| `entities` 是**书级池**，不是章级记录 | 与 outline 的关键差异。outline 是「一章一条记录」，一章变了只丢那章；atlas 若也按章存实体，导入校对稿后全部实体丢失。**书级池 + 章覆盖表**才能做到「只重抽变化章，实体池保留」 |
| `relations` 由共现统计算，**不问模型** | 模型编「师徒/敌对/因果」是幻觉高发区且无法验收；共现权重可复算、可解释，能直接回答「这两个人哪些章一起出现」 |

### 2.3 抽取输出格式：行式 DSL，不用 JSON

每行一条记录，`|` 分隔，首字段定类型：

```
P|张三|老张,张先生|城中绸缎商之子，后掌漕运
C|熵|熵增|系统无序程度的量度
T|红移||光谱向长波方向的移动
```

- 类型前缀：`P` 人物 / `C` 概念 / `T` 术语（后续可扩 `L` 地点 / `O` 组织）
- 字段：`type|标准名|别名（逗号分隔，可空）|定义（≤60 字，可空）`
- 解析规则（30 行纯函数，可单测）：按行切；字段数 <3 或标准名为空 → **丢该行并计数**，不整章失败；同名标准名出现两次 → 合并 aliases
- 与 `parseSuggestionList` 同一哲学：**能救则救，救不了不拖垮整章**

对比 JSON 的好处：单行坏了只丢一行；模型不需要闭合括号；解析代码短且无依赖；符合项目既有风格（零 JSON 解析先例）。

prompt 要点（`atlasSystemPrompt`，进 `src/aiSettings.ts` 与主进程默认值双副本，照 `CURRENT_OUTLINE_SYSTEM_PROMPT` 的同步方式）：

- 只抽取「本章出现、且对理解后续内容有用」的实体，**宁少勿多**（上限 40 条）
- 定义只能基于**本章及之前**的内容，不得引用后文
- 人名用书中最常见的写法做标准名
- 禁止输出解释、标题、代码块围栏

### 2.4 归并：三级策略（不全书重跑 LLM）

按章抽取必然产生跨章重复。三级：

1. **确定性归并（零模型成本）**
   - `name` 精确相等 → 合并
   - 别名交叉命中：A 的 alias 等于 B 的 name → 合并
   - 全半角/繁简归一后相等 → 合并（可复用 `textPreprocessor` 的字符归一）
   - **包含关系仅在短名 ≥2 字且为长名子串时**合并，防止「李」吞掉「李世民」
2. **共现反向保护**：若 A、B 在 ≥90% 的章同时出现且名字互不包含 → 判为两个实体，**拒绝合并**
3. **模型复核（可选，只处理残余歧义）**：把编辑距离小或共享别名但规则未定的成对候选一次性喂模型，问「哪些是同一实体」。一次调用、只处理几十对。

为什么不全书重跑一遍：超长书爆上下文；模型对长列表的归并准确率低于字符串规则；且归并结果不可复算。**规则优先，模型兜底**。

### 2.5 关系与位置查询

- 位置查询：`findMentions(bookId, nameOrAlias)` → 对每章 `sentences.slice(start, start+count)` 做多模式匹配，返回章 + 句号。不需要存索引。
- 共现：全书扫一遍，同段（同 `Block`）内两实体同时出现 +1；`weight = 共现章数 / min(A 出现章数, B 出现章数)`，`weight ≥ 0.2` 才保留边。
- 性能：30 章 × 500 句 × 200 实体名的朴素 `indexOf` 约几十万次调用，主进程 <100ms；若实测慢，再用 Aho-Corasick（暂不预设）。

### 2.6 失效与增量

| 变化 | 处理 |
|---|---|
| 清洗规则重跑 / 切除空格 / 校对稿导入（`contentHash` 变） | **软失效**：`chapterStatus` 全部标 stale，实体池保留可用但 UI 标黄「内容已变更，建议重建」 |
| 章节重切（`chapterKey` 变） | 按章增量：只重抽 `chapterStatus` 缺的章 |
| 删章 | 清对应 `mentions`，实体池里 mentions 为空的实体标 `orphan`（不直接删，便于误删恢复） |
| 换书 | 按 `bookId` 独立文件，互不影响 |

软失效比 outline 的硬 miss 更友好：用户刚导入校对稿时，宁可看到「旧索引 + 建议重建」，也不要在没有实体数据的空白面板之间跳。

### 2.7 消费场景（按价值排序）

**S1 别名检索扩展（最高性价比，无新 UI）**

现状：`Ctrl+F` 是字面匹配（`AiReaderView` 与 `PlayerView` 各一套实现）。atlas 知道「老张 = 张三」后：

- 搜索「老张」→ 列出「张三」的全部出现位置，结果行标「含别名」
- 对话检索词扩展：`chat-prompt.ts` 的 `buildRetrievalQuery` 把问题里命中的实体名替换/追加为其标准名 + 别名 → **提升 RAG 命中率**，无需改检索算法

这是唯一「不动 UI 就能见效」的场景，应最先做。

**S2 章节实体面板（中价值，注意历史包袱）**

侧栏大纲面板旁加「人物/概念」视图：本章实体列表（标准名 + 定义 + 出现次数），点开列出全书出现章。

两个约束：

- `CONTEXT.md:30,284` 记录「关系纵览 tab 已删」——加回来**必须有真实数据**，不能是空壳；且仅在 `atlas` 已生成时显示该 tab
- 防剧透：面板只显示 `firstChapter <= 当前章` 的实体；人物定义取 `profileByChapter[≤当前章]` 的最新一条

**S3 对话实体注入（高价值，但有通道陷阱）**

问题里出现实体名 → 命中 atlas → 注入实体卡（标准名 / 别名 / 定义 / 出现章）作为 `<entity-cards>` 层。

**关键陷阱（已查证）**：实体卡**不能走 `sources` 通道**。原因有两条：

1. `parseSourceMetadata`（`source-utils.ts:22-68`）要求 source 字符串必须含 `[bookId=...]` 标签，否则返回 `null` 被整条丢弃
2. `buildSourceRefs`（`:80-91`）在 `category === 'chapter'` 时**只保留当前章 + 整本源**——跨章实体卡会被防剧透逻辑直接滤掉

所以 `<entity-cards>` 必须是**独立的 prompt 层**，自己按当前章裁剪，绕开 `sources` 的过滤链。层内同样自带 `perItemBudget`（建议 ≤2000 字符，最多 8 个实体）。

**S4 正文内联高亮（最高体验，最高风险，最后做）**

把正文里的实体名做成可点（虚线 + popover）。风险已查证：

- `ContentCard` 按 `blockSentences = sentences.slice(start,end)` 逐句渲染纯文本（`ContentCard.tsx:83`），句元素带 `data-sentence-index`
- 内联切分把一句变成多节点：`range.toString()` 仍正确、`findSentenceIndexFromRange` 靠 `closest('[data-sentence-index]')` 仍有外层 → **选区不破**
- 但 `ContentCards` 的 JS 虚拟列表靠 `offsetHeight` 测块高，现有测量 effect 依赖含 `zoom`（`CONTEXT.md:27`）→ 实体高亮改变行高时**不会重测**，会滚动跳动

落地条件：① 测量 effect 依赖里加入 atlas 版本；② 只对「当前章已抽实体」高亮，不做全书；③ 高亮开关默认关。

**S5 听书读音（暂缓）**：见 §0 结论二，属未验证协议能力。

### 2.8 生成成本与节奏

| 项 | 建议 |
|---|---|
| 单章成本 | 1 次 aux 调用，输出 20-60 行，`maxTokens` 800-1200 |
| 全书成本 | 30 章 = 30 次；`taskAssignment.aux` 可指向免费引擎（既有能力） |
| 触发节奏 | 打开书 → 后台跑当前章 ±1；不随切章触发（切章只读缓存） |
| 全书批量 | 照 `outline-batch.ts` 的 `runOutlineBatch` 形态：后台任务 + 进度事件 + 可取消 |
| 队列 | **必须独立**。`OutlineGenerationQueue` 并发=1、无 key 去重、单章不可取消（`outline-queue.ts:9,23-30`）；atlas 共用会阻塞大纲生成，用户会感知「大纲变慢」。新写 `AtlasQueue`（照抄 38 行，加 key 级 in-flight 合并） |

### 2.9 文件清单

**新增**

| 文件 | 职责 |
|---|---|
| `electron/services/ai/atlas-types.ts` | 类型 + `parseEntityLines`（行式解析）+ `mergeEntities`（三级归并） |
| `electron/services/ai/atlas-generator.ts` | prompt 组装 + 流式生成（复用 `collectStreamWithRetry` 的重试分类） |
| `electron/services/ai/atlas-repository.ts` | 读写 + schema 版本 + 原子写（照 `outline-repository.ts`：tmp→rename、`safeBookPath`） |
| `electron/services/ai/atlas-index.ts` | 位置匹配 / 共现统计 / `expandQuery` / `entitiesInChapter` |
| `electron/services/ai/atlas-queue.ts` | key 级去重队列 |
| `electron/ipc/atlasHandlers.ts` | `atlas:get` / `atlas:generate` / `atlas:batch` / `atlas:cancel` + `atlas:batch-progress` |
| `src/stores/atlasStore.ts` | 渲染层状态 + 批量进度订阅 |
| `src/components/reader/ChapterEntitiesPanel.tsx` | 本章实体列表 |

**改动**

| 文件 | 改动 |
|---|---|
| `electron/main.ts` | 注册 `registerAtlasHandlers` |
| `electron/preload.ts` + `src/global.d.ts` | 三方契约（照 `bookmarks` 的四步模式） |
| `src/aiSettings.ts` | `atlasSystemPrompt` 默认值 + 旧默认迁移识别（照 `:596-618` 的写法） |
| `chat-prompt.ts` | `<entity-cards>` 层（自带预算）+ `buildRetrievalQuery` 别名扩展 |
| `ChapterOutlinePanel.tsx` 或 `AiReaderView` | 面板挂载 + 状态机（照大纲的 `requestIdleCallback(run,{timeout:1500})` 懒触发） |
| `AiReaderView` / `PlayerView` | 搜索接入别名扩展 |

### 2.10 分期

| 期 | 内容 | 可验收的证据 |
|---|---|---|
| P0 | 类型 + 行式解析 + 归并 + repository + 单章生成 IPC + 本章实体面板（只读） | 打开一本书的某章，面板出现实体；`npm test` 有解析/归并/仓储三类单测 |
| P1 | 全书批量 + 软失效 + 别名搜索扩展 | 搜别名能命中标准名的章；校对稿导入后索引标黄而非消失 |
| P2 | `<entity-cards>` 对话注入 + 共现关系 + `profileByChapter` | 问「张三」相关问题时回答里出现实体定义；关系边可点列出共现章 |
| P3（暂缓） | 内联高亮、读音 | 见 §2.7 S4/S5 |

---

## 3. 两个方向的交汇

`Bookmark.entityIds?: string[]`——保存笔记时从 atlas 反查命中实体。两端收益：

- 笔记侧：可按实体聚合（「我在张三上的所有笔记」），比按书聚合更接近「我的思考」
- atlas 侧：实体卡显示「我的笔记 N 条」，阅读时能看到自己以前的想法

这是长期最强的形态（书 → 实体 → 我的判断），**但必须等两端都稳定后再接**，否则会为迁移成本买单。

---

## 4. 不做项

| 不做 | 理由 |
|---|---|
| 新建 `notes.json` + 独立「知识」页 | `Bookmark` 已覆盖 80%，重复建设 |
| 全书概念图可视化 | 形式大于内容；先用 S1/S3 验证实体数据质量 |
| 让模型输出 JSON 实体 | 项目零 JSON 解析先例，单行容错比整体失败好 |
| 让模型编关系（师徒/因果） | 幻觉高发、无法验收；共现统计可复算 |
| 听书读音 | SSML 只发 prosody，`phoneme` 未验证 |
| 笔记 embedding 聚类 | 量少无意义，换模型要重建 |
| 跨书实体消解 | 需要第二套归并策略，等单书稳定后评估 |

## 5. 待验证项

1. Edge TTS 服务端是否接受 `<phoneme alphabet="sapi">`（需实测，不得凭文档推断）
2. 30 章书的 atlas 全量生成在免费档 aux 引擎上的耗时与失败率（需真实跑一次）
3. 别名匹配在中文人名（姓氏 + 排行 + 尊称）上的实际归并准确率（需 2-3 本真实书抽样）
4. `Block` 内共现作为关系边的粒度是否够（跨段落共现可能被低估）
