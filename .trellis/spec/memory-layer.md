# 伴读记忆层（后台 Dream）

适用范围：`electron/services/ai/memory-*`、`consolidation.ts`、`electron/services/transcript-analysis.ts`、
`electron/main.ts` 的调度接线。记忆分两层：书级 `memory/<bookId>.json` 与跨书 `memory/global.json`；
转写台保留「伴读记忆」管理页（查看/编辑/删除/改状态/合并、书内「问这些」与 [K] 追问回跳），
后台 Dream 独立负责停录后的被动整合。跨书 tab（「跨书 · Dream」）只读浏览为主，不外挂追问入口，
但跨书 claim 会进入记忆注入并可被 [K] 引用。

## 运行开关与触发

- `settings.transcript.memoryEnabled`，**默认 false**；关闭后停录不入队、调度器不运行。
- 停录 `auto` 只把会话写入 `memory/pending.json`，**不调用辅助模型**。
- `MemoryDreamScheduler` 每 60s tick：队列累计字数 ≥ `memoryMinChars`（默认 1000）或条数 ≥ `memoryMinSegments`、
  启动 60s 后、系统空闲 ≥ `dreamIdleMinutes`、每日 `dreamDailyAt`（默认 03:00）或设置页手动触发。
- 失败退避 30 分钟；录音/分析进行中不启动；同一时刻只允许一个运行；取消在阶段边界生效。
- 阈值只统计从未尝试的 `pending`；`failed` 不触发 60s 重跑，需等退避/空闲/手动。
- 单会话 `attempts ≥ DREAM_MAX_ATTEMPTS`（3，单点在 `memory-dream-contract.ts`）后不再自动进入 Deep；
  调度器也**不把这类 failed 项算作待整理**（否则空闲分支每 60s 空转一轮、还会顺带触发跨书模型调用）；
  用户「重试失败项」把 attempts 清零后可再次参与阈值/空闲判定。启动时 `recoverInterrupted` 把崩溃残留的 `running` 复位为 `failed`。
- Light 按 `inputFingerprint` 去重，Deep 只处理去重后的候选；重复项直接标 `done` 并注明「重复内容」。
- 设置音频保留策略时先展开最新 `settings.transcript`，保存成功后同步渲染层 settingsStore。
- 开关读取走 `getSettings` / `isMemoryEnabled` 依赖，不要在服务构造时缓存布尔值。

## Dream 三阶段

| 阶段 | 模型调用 | 产物 |
|---|---|---|
| Light | 0 | 队列去重暂存（按 inputFingerprint），不写记忆 |
| REM | 1 | 主题/矛盾/反复项写入 `memory/dreams.json` 的 `themes` |
| Deep | ≤ `dreamMaxSessionsPerRun` | 逐会话复用整合管线，落地 claim 与 receipt |
| 跨书 | ≥2 本书时 1 次 | 把各书「书名/章节 + 会话综述 + 书的记忆」综述成跨书洞见，写 `global.json`（`bookId:null`） |
| 每日维护 | 0 | 重复 claim、低置信长期未复核 → `needs_review`；永不物理删、不改 `userEdited` 文本 |

- 跨书阶段不塞逐段正文，单本只给总览；输入最多 6 本书、每本 16 条有证据的 claim。
- 参选书 = 本轮新整合的书优先 + `memory/` 下已有书的记忆（按最近写入），否则一次只读一本时永远凑不齐两本。
- 至少两本书都有可引用 claim 才调用模型；否则直接跳过本轮跨书，省一次调用。
- 手动整理在队列为空时仍执行跨书；每日/阈值/空闲仍只在有新会话时跑，避免空转开销。
- 书名只读书架索引（书名/章数），不把整本正文拉进主进程；有章名时优先用章名。
- 洞见必须引用 ≥2 本书的真实 claim id，最多 5 条；证据从来源 claim 复制，保证 [K] 仍能回到原段。
- 跨书产物 `origin=model_inferred`，`confidence = min(0.8, 0.45 + 书数×0.1)`；精确重复跳过；
  近义（bigram Dice ≥0.82）旧条目标 `superseded`，人工背书条目只跳过不覆盖。
- global 活跃非人工条目上限 60，超出按 `updatedAt` 回收最旧的为 `superseded`；永不物理删。
- 用户管理入口（设置 → 记忆）：待整理队列可单条移出/清空/重试失败；运行记录保留 30 次并展示最近 5 次；
  跨书洞见可标记已解决/删除，并支持「清空模型洞见（默认保留人工编辑）」。
- 转写台「伴读记忆」本书范围支持「清空本书记忆」（默认保留人工编辑）；跨书范围不提供清空，避免误伤其他书。
- 跨书整合可单独关闭（`dreamCrossBookEnabled`），关闭后只整理本书记忆，不调用跨书模型；已生成洞见保留。

- Deep 提升门槛：`user_stated` 直通；`model_inferred` 至少 2 条原始证据，否则过滤并计入 `gated`。
- 只有整合返回 `done/skipped` 才把队列项标 `done`；失败保留 `failed + lastError`，下次运行重试（受 attempts 上限约束）。
- 每日维护有文件失败时不标记当天完成，30 分钟后重试；重复项按 `createdAt` 保留最早。
- 队列损坏隔离后 warning 进入 `DreamStatus.lastError`，设置页可见。
- 删书在 mutation 内复查（`bookExists`），迟到结果直接丢弃。

## 分析入口四态

`transcriptRunAnalysis(bookId, sessionId, { memoryConsolidation, expectedMemoryInputFingerprint })`

| 模式 | 主分析 | 记忆整合 | 说明 |
|---|---|---|---|
| `auto`（省略默认） | 跑 | 只入队 | 停录自动分析用 |
| `skip` | 跑 | 不跑 | 手动重分析，不重复花 aux |
| `force` | 跑 | 立即强制重跑两侧 | 仅保留给显式强制入口 |
| `retry` | 不跑 | 只补记忆 | 需已完成分析；带指纹校验 |

- 幂等键 = `sessionId + computeConsolidationFingerprint(session)`；两侧文件各自记 receipt。
- 只有两侧 receipt 都存在才跳过；单侧缺失会补该侧。
- `retry` 必须携带 `expectedMemoryInputFingerprint`，与实际不一致时拒绝。最终文件队列内再次核对 receipt，成功侧保留。
- 仅有被拒动作的一侧不记完成，返回失败范围。用户可显式补跑。整合使用 aux 引擎并清空备用模型，取消信号透传。

## 事件与状态

- 记忆结果走**独立事件** `transcript:memoryResult`，不得塞进 `transcript:analysisProgress`，也不改
  `session.analysis.status`——主分析成功与记忆失败必须解耦。
- 主分析先落盘并 emit done，再整合；整合失败只影响记忆，不回滚小结。
- 模型异常、校验丢弃和意外存储异常都必须有日志与独立事件，界面给可见反馈。

## 数据与写入

- `memory/<bookId>.json`（书级）与 `memory/global.json`（全局），`bookId=null` 是全局的唯一入口；
  `global` / `__global__` 及路径分隔符一律 `invalid_request`。
- 所有写入走 `MemoryStore.mutate`：同一文件串行、原子写 + `.bak`、损坏隔离为 `corrupt-<epoch>-<uuid>.bak`。
- 未来版本（`schemaVersion > 当前`）只读报错，不隔离、不写空文件。
- 整合遍**永不物理删除**；只有用户面板删除会物理删，且后继 `predecessor` 重接到被删条目的前驱。
- 删书成功后 best-effort 删书级记忆，失败只 warning；随后剪掉 global 里该书的 evidence，
  证据清空的 active 条目降为 `needs_review`（不物理删）。数据目录迁移前用
  `checkMemoryMigrationConflicts` 预检，同名即拒绝迁移，避免覆盖目标已有认知。
- 书已被删除时，迟到的整合结果直接丢弃（`bookExists` 检查），不要在已删书上重建文件。
- 存在性检查必须在最终文件队列的 mutation 内执行。删书关联清理失败经 `BookDeleteResult.warning` 传到书架。
- 删书落盘失败时保留书架条目与活动阅读会话，成功后再更新渲染层状态。

## 注入约定

- 查询只用本轮段分析结果里的评论/提问文本，最多 4000 字。旧段意图不参与当前查询。
- 只取 `active` / `needs_review`；本章 > 未分章 > 文本相关；每章 ≤4 条、未分章 ≤2 条、总 ≤12 条、≤4000 字。
- 同话题（同 kind、同章键、文本重合 ≥0.6）合并，正文用首条，其余作「另一次记录」。
- 失效证据不阻断注入，按条标「证据可能已过期」；`needs_review` 标出。
- 只有本书没有强相关条目时，才补最多 3 条文本相关的跨书条目。短条目/无关项不注入。显式回指时可预留两条待核对旧判断。
- 当前观点附有界的同文件前驱修正说明，退役条目只作背景。分析前按当前正文 hash 标记证据漂移，两侧可独立降级。
- 注入块必须明确「可能过时、仅作对照、不要当成本轮发言」。

## 证据与 UI

- 发现保留**双出处**：`oralSource`（sessionId + segmentIds + 时间范围）与 `textSource`
  （bookId + contentHash + chapterKey/sentenceIndex/quote）。旧数据缺字段时按 `anchor` 兼容。
- `textSource.sentenceIndex` 缺失表示只能到章：面板不得假装定位到原句，跳转失败要退到章首并提示。
- 口述证据打开独立历史视图（`openViewSession`），保持活动录音会话。跨书先经 App 激活来源书，再消费 `pendingEvidence`。每次聚焦使用递增 requestId。
- 记忆 `evidence.quote` 属于口述，正文入口只用可核实的来源章。相同正文、重复章名与跨书证据均不能冒充精确句位。
- 历史回听的导出、深挖、存笔记与失败段重转统一读取 `getDisplayedSession()`。音频按会话/段读取并回收 Blob URL。
- `useRecorder.stop` 等待最后的 dataavailable/onstop，即使 recorder.state 已为 inactive。卸载前补尾段时长，换书收尾期间保留原会话身份。
- 面板状态分组：理解缺口（active confusion/question）→ 当前认知 → 待复核 → 已退役（折叠）。
- 用户编辑后 `userEdited=true` 且文本冻结；后续整合只能改状态/由 CASCADE 标 `needs_review`，不得改写文本。
- 物理删除使用 ConfirmDialog，写入期间禁重复提交，读取使用请求序号拒绝换书前的迟到响应。面板支持状态筛选、章节缺口和演进链。

## 测试基线

`tests/memoryStore.test.ts`、`tests/consolidation.test.ts`、`tests/memoryInjection.test.ts`、
`tests/memoryIpc.test.ts`、`tests/transcriptMemoryIntegration.test.ts`、`tests/transcriptView.test.ts`、
`tests/memoryDreamRun.test.ts`（Light/REM/Deep/跨书/维护）、
`tests/transcriptUi.test.ts`（独立数据目录中的 Electron/React，模拟麦克风）。
改记忆链路必须跑 `npm test`（2026-11-21 为 136 文件全绿）与 `npm run typecheck`。
