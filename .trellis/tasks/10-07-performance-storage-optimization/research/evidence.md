# 研究与边界

来源：2026-10-07 审计、CodeGraph explore、定点核对，基线 f5bac4c。

## 实测与复现

- loadAll:277 本/323.32MiB，同步 3.36s；syncBooksById 筛选前 getBooks，fileHandlers 注入 loadAll。
- 最大书 25.98MiB/204795 句/512 章，加载 166–195ms；books[] 累积已打开全文，内容保存发送整表。
- ingest 指纹不含章标题/editHistory，但用于写盘跳过，真实 store 桥接 success 后 reload 丢改动。
- saveLibrary 覆盖缺席书 index/progress；目录 callback 改变后旧 progress/history 缓存污染新目录。

## 复用与文档漂移

- saveSingleBook 已有单本能力；normalizeAndHealBook/bookData/parser 已定义全局索引和治愈规则，worker 不造第二套。
- progressOnly、App selectors、正文虚拟化、预取和 Markdown memo 已存在，不作为新能力重复实现。
- 系统页已提示重启生效，但 handler 热切路径；设计统一为实际根固定、目标根下次启动使用。
- electron-vite 当前 main 单入口；worker 必须独立产物，打包不能跑源码/tsx。
- database-guidelines 的 books.json 全文与 outline v3 早于源码；实际为 library/index + library/books + progress，outline 写 v4、读合法 v3+ records。规划复核已纠正文档，不能回退行为。

## 规划复核（2026-10-07）

- 再次执行 CodeGraph explore：`LibraryStorage saveLibrary file:saveSettings setCustomDataDir loadSingleBook` 和 `outline-repository.ts OUTLINE_CACHE_VERSION LibraryStorage migrateFromLegacy loadShelf saveSingleBook`；确认 saveLibrary、settings/root、loadSingleBook 的影响面。输出省略部分函数体，使用定点读/rg 补核。
- 核对 outline-repository：文件最低可读版本为 3，写入版本为 4；未来更高版本仍尝试规范 records。文件版本与摘要产物 schema=3 必须区分。
- 核对 library-storage：进度已分片且已有 1500ms 防抖/flush；旧 books.json 有迁移及备份恢复路径。优化复用这些入口，不再引入第二套数据格式。
- 当前仅为规划/规范纠正，未修改业务代码；既有基线 typecheck/lint/75 文件 test/build 结果沿用，Build 后重新跑门禁。

## 实施阶段必须补证据

真实 worker 开发/打包路径；parser Electron/外部进程边界；真实 IPC 与 structuredClone 差异；main 延迟和 renderer long tasks；AI/TTS 取消/乱序/格式从生产入口验证。未核实项不算完成，超范围想法只进 backlog。

## A1 验证

- tests/libraryStorage.test.ts 原实现 4 项预期失败；修复后 7 项通过，含真实 store→storage→新 storage 读盘、版本删除、merge/stub、重复/非法整包拒绝、损坏索引和写失败保留。
- bookStore/chapterTitleEditing/structureVersionMismatch 定向测试通过；typecheck/lint 通过。
- 完整持久化摘要与 ingest 内容身份分离，旧索引兼容补字段；仅进度变化不重写正文。近期旧数据保留 .bak，损坏 JSON 的异常保留原因。
- 实施隔离工作区 C:/Users/21886/.codex/worktrees/performance-storage/ting-ear，feat/performance-storage-optimization。尚未进行 Electron 串联验收。

## A2 验证

- dataDirectory 通过真实 SettingsService/IPC handler 与临时 A/B 文件复现原热切根失败；修复后通过，包含待写进度/AI 历史、目标数据不覆盖及新实例读取配置。
- settingsDeepMerge/aiHistory、typecheck/lint 通过；现有 aiHistory 测试原本删除临时目录时未 flush 所有防抖实例，已完善测试清理并消除 ENOENT 噪声（未改变生产历史行为）。
- 目录 UI 的成功提示基于实际 IPC 结果，区分当前根与下次启动目标；真实 Electron 操作仍留到串联验收。

## B1 验证

- bookTasks 真实线程覆盖 read/save/三种 patch、同书顺序、非法/重复/越界/缺失、线程退出后重建、close 等待已接受写入及最新进度不回退；libraryStorage/dataDirectory 回归通过。
- typecheck/lint/build/package:dir 通过；主进程构建有独立 out/main/bookWorker.js 及纯共享 chunk。
- Electron 28.3.3 / Node 18.18.2 真实主进程 bootstrap smoke 通过：开发构建路径及 dist/win-unpacked/resources/app.asar/out/main/bookWorker.js 均能 save→patch→load，未使用 tsx。bootstrap/数据仅在系统 Temp，未接触真实库。
- 当前隔离 worktree 无 .codegraph 索引（原 checkout 有）；CLI 已说明不可用，后续定点 rg/读取兜底，不重新索引。

## B2 验证

- 原导入/重处理规则原样提取至 book-import；parser 没有 Electron 依赖。MOBI 的 prepareMobi 转换在 main，EPUB 解析进入 worker，现有 parseMobi 兼容入口复用转换函数。
- bookTasks import/clean/reprocess 测试先因缺少 clean 方法失败；新增接口后通过。对比既有 parser 的句子/hash、清洗文本/统计；重导入保持用户书名/同 id，规则非法与未知格式可见失败。
- typecheck/lint/build、全量 78 文件测试 0 失败；Electron 28.3.3 编译 worker 再次 smoke 通过。最终组合版本的 package:dir/Electron 场景验收继续保留在串联阶段。

## C1 验证

- 原 targetedSync 用异步单书 loader 时失败在旧 allBooks.map；改造后 3 项通过，验证重复 id 去重、未选书 0 读取、可靠 hash+fingerprint 命中 0 全文读取、force、缺失/损坏继续并保留账本原因，以及旧首尾指纹不能掩盖中部正文变化。
- ingestWholeBook/kbReconcile/nmemContract、typecheck/lint 通过。原测试夹具通过 helper 提供新 loader/index 接口，生产不保留全库读取回退。
- fileHandlers 不再向 scheduler 注入 loadAll；syncAll 也委托逐目标同步。知识库向量入口改后台单书 load，读取失败行内保留原因。

## C2 验证（2026-10-07）

- worktree 无 CodeGraph 索引/CLI，不创建索引；定点读取 bookStore/App/版本删除消费确认旧整库回写和重复 normalize。
- bookCache 原实现 RED：元信息走整库 IPC、第四本不等待待写；新增进度与失败 patch 竞态也先 RED。现 3 项通过，保留最多 3 个全文主本，缓存命中引用复用、淘汰后重读、编辑版本不覆盖、失败只还原对应字段且保留后到进度。
- bookStore/libraryStorage/bookTasks/modeSwitchPlayback/readerComponents 通过；typecheck、lint 通过。新增共享 bookPatches 为纯规则，主进程与 renderer 复用。背景保存失败保留 dirty 并经 App Toast 报错；显式失败回滚本书，取消进度整库兜底。

## D1 验证（2026-10-07）

- 500 chunk 原实现在同步 burst 产生 500 次消息提交（RED）；32ms 合并后产生 1 次，done/error/cancel/dispose 同步冲刷，seq 乱序及工具时间线保持。
- 停止后立刻新请求可让旧消息永久 streaming，测试 RED 后改为取消时本地标记 complete/cancelled，仍接收该 request 最终事件。
- MessageRow memo，展示版本与 hydrate 时间线 useMemo；稳定操作回调、逐行选中/编辑状态。aiStreamBatch/aiStore/aiComponents/turnTimeline、typecheck/lint 通过；实际渲染帧时间待串联测试。

## D2 验证（2026-10-07）

- TTSResult 单点定义，新增可选 audioBytes；Edge/HTTP 异步缓存唯一临时文件原子替换，缓存异常经 TTS logs 可见，写失败不丢本次音频。
- ttsAudio 新测试先因缺实现 RED；byte/legacy base64 对齐、MP3/WAV 魔数与坏数据、HTTP binary/base64/URL 本地真实请求+缓存、写失败、空缓存重建、Edge 合成流 fixture+缓存通过。
- 书籍/raw/音色试听复用一次解码，预取上限 50/并发 2、世代保护不变；试听 Blob URL 在结束/错误/替换/卸载释放。ttsSession/ttsSkip/engineImport/typecheck/lint 通过。

## 串联审查：进度写竞态

- 延迟 fs/promises.writeFile，先开始 30% 异步 flush，再同步保存 80%，原实现读回 30%（RED）。
- 进度 snapshot 增加 revision，异步只准备唯一临时文件，最终 revision 检查+原子 rename 在同一 event-loop turn；同步 flush 使旧 snapshot 失效。退出 drain 先 await async flush，失败抛出保留 dirty，main 退出日志可见。定向 libraryStorage/bookTasks/typecheck/lint 通过。

## Electron 亲测发现的缓存重开热点

- Electron 28.3.3 / Node 18.18.2，277 本副本；真实 App 选章/开始阅读后重开最大书籍（204795 句/512 章），缓存命中仍有 1 次 book:save，重开 674.9ms、renderer 长任务 639ms。原因是 handleChapterConfirm 每次重建 pseudo 并全书规范化/保存。
- 正文/版本/分章未变的 cached base 直接 App 激活，保留全局范围；实际重开 86.7ms、最长任务 58ms、book:save 0 次。变更分章/版本仍走原校验路径。typecheck/lint/bookCache/modeSwitchPlayback 通过；实际 readerMounted/元数据 IPC 回读/本地 nmem 同步/WAV 播放/500 片段完整 SSE 均通过。
- GUI 验证脚本仅 Temp，3 个早期验证脚本问题（executeJavaScript 返回函数不能 clone、隐藏窗口 rAF 不运行、测试引擎缺必填 timeoutMs）均修正，未当成产品通过项。最终隔离运行无 renderer error；OCR 预热码 2 为 bootstrap 资源路径不含 Python/模型，不纳入本轮 OCR 验收。

## 最终门禁与理解层对应

- 最终 HEAD 业务提交 0ec79d4。typecheck/lint 通过，完整 npm test 82 文件 0 失败，package:dir 含完整 build 通过。实际 Electron 的 out/main 和 app.asar/out/main bookWorker 保存→patch→读回通过。
- 隔离 GUI 成功结果 Temp/tingear-performance-electron-trEI9d/results.json，原数据只读复制；最终无 renderer error。报告只保留统计，不提交书籍/个人配置/日志/trace。

| 验收 | 对应实现 | 执行证据 |
|---|---|---|
| AC1/AC2 | library-storage.saveLibrary；bookPatches.applyBookPatch | libraryStorage 8 例，真实文件及 store 桥接；bookTasks 真实线程 patch/save/load |
| AC3 | file:saveSettings；SystemSettingsPage 当前/下次目录 | dataDirectory 真实 SettingsService/handler 与 A/B 文件 |
| AC4 | IngestScheduler.syncBooksById 目标 loader | targetedSync 3 例，ingestWholeBook/kbReconcile；Electron 单本同步本地协议服务 |
| AC5 | BookTaskService；book-worker；book-import | bookTasks import/reprocess/clean 对照、崩溃重建、退出 drain；实际 build/asar worker smoke |
| AC6 | bookStore.ts:132 reserveCacheSlot、143 persistPatch、524 loadFullBook | bookCache 3 例，5 本/引用/等待 pending/失败进度回滚；App 实际缓存重开 IPC 额外保存 0 |
| AC7 | App 激活与 enterPlayerSession；暂存版本不覆盖 | bookCache/readerComponents/modeSwitchPlayback/structureVersionMismatch；实际阅读/模式切换。用户多版本组合手验待确认 |
| AC8 | aiStore.ts:146 32ms；202 flushChunks；MessageRow memo | aiStreamBatch/aiStore/aiComponents/turnTimeline；实际本地 SSE 第 500 片段可见 |
| AC9 | ttsAudio；audio-cache；useTTS.ts:312/562 | ttsAudio byte/base64/坏数据/真实本地 HTTP 缓存/Edge 流；ttsSession/ttsSkip；实际 WAV 播放。真实音色质量、raw 手感待用户 |
| AC10 | 全部受影响包审查（仅 backend 层 spec） | typecheck/lint/test/build/package + 实际 GUI；用户亲测退出条件未满足 |
| AC11 | 同运行时副本基准 + PerformanceObserver + heartbeat | 报告前后 cached reopen 674.9→86.7ms，639→58ms long task；旧 all 4.37s、新单本 IPC613ms 标明负载不同 |

Trellis check skill 未在本仓库安装，仅原目录有 trellis-check.toml；遵守已确认 inline 路线，按其检查清单和 backend specs 内联审查，不委派。尚未取得用户亲自验收，task 不归档，未 push/发布。
# 用户授权后续 F1（2026-10-07）

- 新回归 `tests/readerEntry.test.ts` 三项在旧实现预期失败（默认备份、章名丢失、逐句扫描），修复后通过；bookData/modeSwitchPlayback/structureVersionMismatch/chapterTitleEditing + typecheck/lint/build 通过。
- 同一真实 Electron bootstrap 和 277 本副本：首次确认进入正文最大长任务由上一轮 ~675ms 降至 71ms；缓存重开 46ms、无 ≥50ms 长任务、fullBookSaves=0。加载/selector 阶段仍有 179ms 长任务；最大单书 IPC 657ms、主线程 heartbeat 最大延迟 155ms，结构化复制成本仍存在。
- Temp 证据 `tingear-performance-electron-Ml0m21/results.json`：真实阅读、patch/reload、单书同步、WAV 播放、500 SSE 片段全部通过，renderer errors=[]。OCR 临时环境缺资源的预热警告保持单独解释。
- 当前正文默认不再以最后一条记录冒充；`__current__` 归为 base null，原文/记录回看保持 transient。选章页复用当前模式的已治愈章节，仅计算选中模式。

## F2 校对稿后台事务

- `tests/proofreadWorker.test.ts` 使用真实 worker/临时书库和原 IPC handler；旧实现因主线程全文读取禁止而失败，修复后通过。文件选择等待期间完成正文保存/章名修改，再确认导入：external 备份含最新编辑，最新书名/章名/进度不被旧快照覆盖；原文保留、正文/结构更新、`.bak` 可读、预览不写、空文件失败保留原文件。
- 第二个 RED→GREEN：已确认 filePath 但窗口失焦时仍应处理文件并返回真实原因，无需再开对话框。取消/空内容/损坏异常经 IPC 原因和 Parser 日志可见。
- 四个校对 IPC 契约保持；后台新增任务类型，无 renderer 接口扩张。bookTasks/proofreadText + typecheck/lint/build 通过。

## F3 版本复核

- 真实 Electron RED：没有“当前正文”返回入口；主本切分章被错误标记 transient；1000 句原文→4 句校对后回看原文，heal 将原文写回主本。均在副本复现。
- 修复：只有 null 主本允许 heal 写回；主本改分章仍使用 null；两模式菜单补当前正文及 aria-pressed；重选范围从缓存主本派生并传递 active version。readerEntry 新增重选原文/记录测试 RED→GREEN；相关阅读测试、typecheck/lint/build 通过。
- Electron `tingear-performance-electron-dLBhgi`：当前正文默认/原文往返、主本切分章、听书返回入口全通过、renderer errors=[]。大书 export preview 195.5ms，主进程 heartbeat max delay 6.64ms，仅返回 30 句抽样。
- 1000 句回看及原文重选 `tingear-performance-electron-FGRxgX` 的文本隔离检查通过，但出现一次 Windows EPERM 原子 rename（错误已可见，不能计为全绿）。需额外验证文件占用与重试边界，再完成最终门禁。
- Windows 共享锁已用真实 PowerShell FileStream（允许读写、不允许删除）在 bookTasks 复现 EPERM，RED→GREEN：后台修改在 25/75/150ms 的有界异步等待后恢复，持续锁拒绝且旧正文保留。仅 worker mutation 使用该等待，不阻塞主进程、不重放内容变换、不改进度 revision 原子边界。

## 后续最终门禁

- d0a2bc4：typecheck/lint/build/package:dir 全部通过；再次全量 84 个测试文件、0 failed（`tingear-followup-final-verified-tests.log`）。实际 Electron 构建和 asar worker 均通过 save/patch/load/proofread-preview/import（临时数据，无真实服务）。
- 严格 errors=[] 的最终 GUI `tingear-performance-electron-FZcfek`：原文 1000 句→校对 4 句，回看/原文重选不覆盖磁盘主本；当前正文返回、主本分章身份、实际可见的听书菜单入口全部通过。首次加载 610.4ms/长任务184ms，正文长任务74ms，缓存重开42.9ms/无长任务/无全文保存；校对预览177.5ms，主进程心跳超时7.48ms。
- 保留通用 `scripts/verify-performance.cjs`，传 workspace/dataDir，不含本机路径/真实配置/密钥；来源数据只复制 library/progress，实际测试数据写临时库。脚本 smoke `tingear-performance-electron-T7BbEq` 全部通过、errors=[]；缓存重开45.3ms，首次加载长任务157ms。OCR 预热资源缺失警告按原边界解释。
- 项目 backend specs 的质量/错误/数据/IPC/日志检查内联完成，无新依赖/迁移/分句规则变化；CONTEXT 297 行。未获个人验收，任务保持 in_progress，无 push/发布。

