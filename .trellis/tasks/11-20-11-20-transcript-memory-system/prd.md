# 转写台・伴读记忆系统

## Goal

给朗读伴读转写台补上**跨会话记忆**：把用户每次朗读时的评论、疑问、理解结论提炼成可演进的主张（claim），存成书级 + 全局两层；下次停录分析时自动带上相关旧记忆，让 Agent 记得「上次你在这里卡住过」；记忆本身可被后续会话修正、撤回、解决，而不是只追加。**目的：让伴读有连续的认知轨迹，不是每次从零开始。**

## 背景与定位

现状（2026-11-20 核查）：转写台每个会话独立存 `transcripts/<bookId>/<sessionId>.json`，分析产物只有 `summary` + `findings`（`src/global.d.ts:127-153`），`TranscriptSession` 无任何指向其他会话的字段；`listSessions` 只有 service 与测试在用，渲染层无消费方。**跨会话记忆为零基础。**

三类已有能力必须划清边界，不得重复：

| 系统 | 记什么 | 归属 |
|---|---|---|
| nmem | 书说了什么（整本 ingest + 检索） | 书的内容 |
| atlas | 书里有什么（人物/概念/术语索引） | 书的结构 |
| **本系统** | **你说了什么、怎么想的、想通没有** | **你 × 书** |

## 需求

### FR-1 记忆数据模型（原子主张）

记忆单位是**单条原子主张**，不是会话摘要（摘要只能追加、无法精确修正）。字段：

| 字段 | 说明 |
|---|---|
| `id` | 稳定 id |
| `scope` | `book` \| `global` |
| `bookId` | scope=book 时必填 |
| `kind` | `understanding` \| `confusion` \| `stance` \| `question` |
| `text` | 主张本身（一句话，可独立读懂） |
| `premises` | 依赖的其他 claim id 数组，可为空 |
| `status` | `active` \| `superseded` \| `retracted` \| `resolved` \| `needs_review` |
| `predecessorId` | 演进链指针，**写入后不可改** |
| `origin` | `user_stated` \| `model_inferred`（**强制**，见 FR-8） |
| `evidence` | `{ sessionId, segmentIds[], chapterKey, quote }[]` |
| `confidence` | 0-1 |
| `userEdited` | 用户改过的，整合时禁覆盖 |
| `createdAt` / `updatedAt` | 时间戳 |

### FR-2 两层归属

- **书级**：这本书的理解轨迹，`transcripts/memory/<bookId>.json`
- **全局**：关于「我这个读者」的稳定观察（如「对二分法论证敏感」），`memory/global.json`
- 整合时由模型判定归属；跨书自动升华（多条相似 claim 合并成更高抽象）留二期

### FR-3 停录分析注入旧记忆

在现有停录分析（`electron/services/transcript-analysis.ts` 的 `buildSummaryMessages`）中注入相关旧记忆（书级 + 全局，按章节/关键词筛，预算封顶）。作用：小结与发现能体现「与上次认知的关系」。

### FR-4 整合遍（consolidation）

停录分析完成后追加一次 aux 引擎调用，把本次会话的发现与旧记忆比对，产出动作：

| 动作 | 语义 | 状态变化 |
|---|---|---|
| `EXP` | 新认知 | 新增 `active` |
| `REV` | 修正（新结论替换旧） | 旧 → `superseded`，新 claim 指 predecessor |
| `DUP` | 重复陈述 | 不写入，仅刷新 `updatedAt` |
| `CON` | 撤回（用户说「我说错了」） | 旧 → `retracted` |
| `RES` | 解决（旧困惑被本次内容解答） | 旧 → `resolved` |

**永不物理删除**，只改 status + 保留链。

### FR-5 前提级联（CASCADE）

某个 claim 被 `REV`/`CON` 时，反向查找 `premises` 包含它的所有 claim，标 `needs_review`（**不直接删、不直接改内容**），并记录「因哪条 claim 变化而待复核」。用户确认后才改状态。

### FR-6 记忆面板

转写台内新增「记忆」入口，两段（本书 / 全局）：

- 列表按 status 分组，`needs_review` 置顶
- 每条显示 status 徽标 + `origin` 来源 + 证据可跳会话
- 可展开**演进链**（沿 `predecessorId` 回溯）
- 可编辑 / 删除 / 手动改 status / 合并重复
- 破坏性操作走 `ConfirmDialog`

### FR-7 全局层

本期只做「整合时按 scope 分流写入」+ 面板展示与手工维护；跨书自动升华二期。

### FR-8 认知纪律（硬约束）

1. **来源分级**：`user_stated` 的内容模型不得改写，只能追加 supersede 新条目；`model_inferred` 在面板可按来源筛选、一键降级或删除
2. **重复不是证据**：同一句话在多个会话重复出现不提升 confidence，需独立来源（不同章节/不同证据类型）
3. **观察与解释分开**：原始会话记录不因提炼而被改写或删除
4. **写入不设确认队列**：整合结果直接生效（用户已选，靠面板事后纠正），但必须带 `origin`，避免模型推断被误当用户观点

## 例子（用户故事）

用户 11-18 读《XX》第 3 章，说「我觉得作者这里在反对康德」→ 记一条 `stance`（user_stated, active, 锚第 3 章）。
11-20 读第 7 章，说「等等，他前面其实引用过康德」→ 整合判断：这条与旧 stance 冲突且更新 → 旧标 `superseded`，新条指 predecessor；若旧 stance 被别的 claim 当作 premise → 那些 claim 标 `needs_review`。
12-01 再读第 3 章，分析前的注入让 Agent 说出「你 11-20 修正过对这段的判断」，用户确认或再改。
全程在「记忆」面板可看这条链：`11-18 反对康德 → 11-20 修正为引用康德`。

## 调研依据（设计来源）

| 项目 | 借鉴点 |
|---|---|
| BELIEFMEM（ACL 2026 Findings） | 对话=信念修正流；`EXP/REV/DUP/CON` 四操作；`predecessor` 指针 + status；原子主张为修订单位；永不删除 |
| Graphiti | 双时态（valid_at/invalid_at）——记录「当时是真的」与「现在是真的」，本期只借语义，不引入时间双轨 |
| Isonomia / blueprint | claim 带 premises + 反驳 + standing 标签；前提倒了结论跟着倒 |
| chum-mem | belief gate（模型散文不算持久记忆）+ authority_class（来源权威分级） |
| know-thyself | 重复不是证据；观察与解释分开；`valid_at` 衰减 |
| Hexis | `CONTESTED_BECAUSE` 边（记录「当时被哪个信念压制」）——二期考虑 |
| Mem0 v3（2026-04 删图数据库） | **反面证据**：不引入图数据库。几百条记忆做图遍历收益趋近零，且与 JSON 原子写落盘范式冲突 |

## Acceptance Criteria

- [ ] **AC-1 模型**：claim 具备 FR-1 全部字段；`premises` / `predecessorId` / `origin` 落盘可读；schema 版本化
- [ ] **AC-2 落盘**：书级 `transcripts/memory/<bookId>.json`、全局 `memory/global.json`；原子写 + `.bak`；损坏文件抛错不静默覆盖；bookId 走 `assertSafeBookId`
- [ ] **AC-3 注入**：停录分析的小结/发现能体现与旧记忆的关系；无旧记忆时行为与现状一致（不新增失败路径）；注入有字符预算上限
- [ ] **AC-4 整合**：`EXP/REV/DUP/CON/RES` 五动作可验证；`REV` 链正确（旧 superseded、新条指 predecessor）；`DUP` 不产生重复条目
- [ ] **AC-5 级联**：premise 被 REV/CON 后，依赖它的 claim 变 `needs_review` 并记录来源；不直接删改内容
- [ ] **AC-6 纪律**：`user_stated` 不被模型改写；`userEdited` 条目整合时跳过；模型推断可按 origin 筛选
- [ ] **AC-7 面板**：本书/全局两段；needs_review 置顶；演进链可展开；编辑/删除/改状态可用；破坏性操作有确认
- [ ] **AC-8 错误可见**：整合失败写 logs.json 且状态回落到可用态（记忆保持上一次正确值），禁静默吞错
- [ ] **AC-9 契约**：IPC 三方一致（preload ↔ global.d.ts ↔ handler）；`npm run typecheck` 绿
- [ ] **AC-10 门禁**：`npm run typecheck` / `lint` / `test` / `build` 全绿；新增 `tests/memoryStore.test.ts`、`tests/memoryConsolidation.test.ts`
- [ ] **AC-11 核心路径**：开发版从真实入口走通 录→转→停录分析→整合→面板可见→下次注入 全闭环

## 不做项（本期）

- 不做图数据库（Kuzu/Neo4j）；不做向量检索（记忆量级几百条，全文 + 关键词足够）
- 不做录音过程中的实时记忆提示（只在停录分析时生效，用户已定）
- 不做跨书自动升华（多书重复 claim 提炼成全局）——二期
- 不做前提的图形化依赖树（只做链/列表 + CASCADE 标记）
- 不做 Letta 式运行时自编辑（我们是批处理，不需要 agent 每轮改自己的记忆）
- 不做 `CONTESTED_BECAUSE` 反向重审——二期
- 不做记忆导出/导入（二期，随面板迭代）
- 不改 nmem / atlas 的既有语义与 IPC

## 影响范围

- **新增**：`electron/services/memory-store.ts`（存储 + 原子写 + 链查询）、`electron/services/memory-consolidation.ts`（整合遍 + 提示词 + 宽松解析）、`electron/ipc/memoryHandlers.ts`、`src/components/reader/MemoryPanel.tsx`、测试两件
- **改动**：`src/global.d.ts`（MemoryClaim 等类型 + IPC 契约）、`electron/preload.ts`、`electron/main.ts`（注册 handler 与 service）、`electron/services/transcript-analysis.ts`（注入旧记忆 + 触发整合）、`src/components/reader/TranscriptPanel.tsx`（记忆入口）
- **不动**：nmem / atlas / 书签 / 现有分析五步 / 听书 / AI 阅读核心路径
- **等级**：跨主进程服务 + IPC + 渲染层 + 数据模型 → **M2**，需 design.md 切片

## 风险与回滚

- **风险**：① 整合多一次 aux 调用（输入 = 本次发现 + 相关旧记忆，按条数封顶）→ 成本可控但需在 design 定预算；② 模型误判 REV 导致错误 supersede → 靠 origin + 面板可改 + 永不删除兜底；③ CASCADE 误伤 → 只标 needs_review 不改内容；④ 记忆膨胀 → 面板可删 + confidence 衰减二期；⑤ 双版本红线 → 只改仓库源码，开发版验证
- **回滚**：全新增文件 + 少量注入点；记忆文件独立目录，删目录即回到现状；注入点可用开关关闭（建议加 `transcript.memoryEnabled`，默认开，design 定）

## 约束红线

- 双版本：只改仓库源码，绝不改 `win-unpacked`；源码改动默认只开发版生效，日常版需本轮明确要求才 `package:daily`
- 密钥不入库；不提交 `out/`、`dist/`、日志、缓存、本机数据
- PUSH-GATE：push/发布须用户本轮明确授权
- 错误可见，禁 `catch → []` 静默吞错
- 设计获批前不写代码；等级变动须用户本轮确认

## 下一步

prd 用户确认 → `task.py start` → `design.md`（数据模型定稿 / IPC 契约 / 整合提示词 / 成本预算 / 切片清单）→ 用户确认 → Build 逐切片，每切片独立 commit。
