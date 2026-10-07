# 执行切片与检查点

2026-10-07 已与 prd/design 一起获用户确认，开始实施；主会话 inline 执行，不委派 implement/check sub-agents。目标、接口与不做项以这两个工件为准。

## 全局约束

- 规划提交后，从该提交建立隔离 worktree，分支 `feat/performance-storage-optimization`。项目指南已规定复杂任务使用 worktree，无需重复询问偏好。
- 规划复核已纠正 database-guidelines 的 monolith/outline v3 过时记录；Build 沿用分片存储及兼容大纲读取，不能恢复旧行为。
- 每个业务逻辑单元即时 commit，不攒批、不 stash；失败说明边界。CodeGraph 优先，研究入文件。
- 新 IPC 三方同步；worker 共用现有分句/清洗/治愈逻辑；正文身份与持久化判据分离。
- 每单元先写能捕捉原 bug/真实行为的测试，看其预期失败，再实现、定向验证与提交。

## A1：真实持久化与 merge

文件：library-storage、新增 tests/libraryStorage.test.ts、tests/bookStore.test.ts。

- [x] 写临时真实库测试：章节 title/customTitle/structure.title 重开有效、editHistory 删除有效、ingest 身份不误变。
- [x] 测 A/B 部分保存、stub、重复 id/非法 book 整包拒绝、失败保留原文件/.bak。
- [x] `npm run test:one -- tests/libraryStorage.test.ts` 确认原缺陷导致失败。
- [x] 修 merge 与完整持久化判定，替换 store 改名假成功桥接为真实保存并 reload。
- [x] 定向 libraryStorage/bookStore/chapterTitleEditing/structureVersionMismatch + typecheck/lint。
- [x] commit：`fix(storage): 保留书籍元数据并实现完整 merge 保存`。

## A2：下次启动切目录

文件：fileHandlers/main/SystemSettingsPage、新增 tests/dataDirectory.test.ts。

- [x] 测 A 会话保存 B 不改变实际根；待写 progress/history 仍写 A；新实例使用 B；已有 A/B 文件完整。
- [x] 移除设置保存时热切目录；UI 显示实际根和下次启动目标，迁移失败不提示成功。
- [x] dataDirectory/settingsDeepMerge + typecheck/lint；commit：`fix(settings): 将数据目录切换延后到下次启动`。

## B1：worker 与定点 save/patch/load

文件：新增 book-task-service/book-operations/book-worker/tests/bookTasks.test.ts；修改构建配置、storage/fileHandlers、preload/global。

- [x] 用真实线程测 load/save/三种 patch、同书排队、非法/缺失、异常/退出拒绝与重建。
- [x] 定义 jobId 协议与惰性生命周期；独立构建入口，线程不 import Electron/handlers。
- [x] `npm run build`，用编译产物做 worker smoke；打包运行不依赖 tsx。
- [x] file:loadBookData、book:save、book:patch 接线程；原子写后最新索引合并，异常可见。
- [x] bookTasks/libraryStorage + typecheck/lint；commit：`feat(storage): 接入后台书籍任务与定点更新 IPC`。

## B2：导入/重处理/清洗后台执行

文件：fileHandlers/textCleanHandlers、worker/shared operations、必要纯解析分发；parserCompatibility/textPreprocessor/bookTasks。

- [x] 核对各 parser 线程依赖，文件选择、Calibre shell、Electron 边界仍由主进程编排。
- [x] 相同输入验证 worker 与原纯规则的 structure/hash/章节映射/规则统计一致。
- [x] 移动昂贵 parse/normalize/split/clean 执行；规则/路径快照合法性、错误/进度消息明确传播。
- [x] `npm test` + typecheck/lint/build；commit：`perf(import): 将书籍解析与清洗移出主进程`。

## C1：知识库目标加载

文件：scheduler/fileHandlers/kbHandlers、ingestWholeBook/kbReconcile 测试。

- [x] getBooks/loadAll 在测试中抛错，指定 A 仍成功，B 读取 0；重复/缺失/最新/force/失败继续与计数正确。
- [x] 注入轻量 index + async loadBookById，指定与全部同步逐本加载释放。
- [x] ingestWholeBook/kbReconcile/nmemContract + typecheck/lint；commit：`perf(kb): 按目标逐本加载知识库同步数据`。

## C2：renderer 定点保存与完整书缓存

文件：bookStore/App/阅读版本删除/useShelf*，必要 fullBookCache helper；bookStore/modeSwitchPlayback/readerComponents。

- [x] 捕获 IPC：元信息 patch 无正文，全文仅目标书，progress 仍轻量。
- [x] 开 ≥5 本后完整主本 ≤3；当前/待写不丢；淘汰 reload 与原文/记录/range/autoResume 索引正确。
- [x] add/update/rename/record-delete 回写迁移到 save/patch；失败回滚对应操作，保留 dirty/原因。
- [x] stub 保留书架计数/封面/进度，复用可信 worker 数据，避免重复全书规范化。
- [x] 播放/书籍测试 + typecheck/lint；commit：`perf(reader): 限制完整书缓存并移除整库保存 IPC`。

## D1：流式状态与稳定消息行

文件：aiStore/aiMessageMapping/ChatMessages、必要 memo 消息行；aiStore/aiComponents/turnTimeline。

- [x] 500 连续 chunk 结果一致、提交数显著降低；乱序/done/error/cancel/切请求不丢字串流。
- [x] 实现 32ms 合并、收尾和 timer 清理；sources/tool 顺序不变。
- [x] memo 行与时间线复用，保留版本/动作/引用/历史展开。
- [x] AI/引用/工具/时间线测试 + typecheck/lint；commit：`perf(chat): 合并流式更新并复用历史消息行`。

## D2：音频字节与异步缓存

文件：TTS adapters/types、preload/global、useTTS、统一音频 helper、新增 tests/ttsAudio.test.ts。

- [x] MP3/WAV 的 Uint8Array/base64 两路结果一致，坏数据可见，缓存命中/写失败语义正确。
- [x] 异步缓存与 audioBytes 优先；不改引擎选择、请求成本、预取上限/并发。
- [x] 播放/raw 共用一次解码/识别；测 URL 释放、暂停、世代取消和临时系统兜底。
- [x] ttsAudio/ttsSession/ttsSkip + typecheck/lint；commit：`perf(tts): 使用字节音频传输与异步缓存`。

## 串联验收与归档

- [x] typecheck/lint/test/build 全量；package:dir 仅本地 worker 打包 smoke，不发布。
- [ ] 临时副本、独立 Electron userData 从真实入口开大书、编辑/删除/重开、同步、连续开书、长回答、播放，console 可解释。
- [x] 记录同环境主进程延迟、实际 IPC、renderer long tasks；原数据/密钥/收费服务不用于破坏性测试。
- [ ] 每条 AC 对应代码和验证证据；未通过项保持进行中，请用户亲自验收。
- [ ] 用户验收后 archive、spec/CONTEXT 回写（≤300 行）、知识独立提交；push 另行确认。

### 内测状态（2026-10-07）

最终 82 个测试文件通过，typecheck/lint/build/package:dir 通过，实际 Electron build/asar worker smoke 通过。实际 App 大书选章进入阅读、缓存重开、元数据 IPC 读回、本地协议服务同步、字节 WAV 播放和完整 500 片段 SSE 已验证。版本/范围组合、连续开书手感和个人配置下的播放仍请用户亲测；任务保持 in_progress，不提前归档。结果见 docs/performance-optimization-results-2026-10-07.md。
