# 听伴质量与性能审计（2026-10-07）

审计基线：`f356ce7`；使用者反馈为「多个场景都卡顿」。本轮完成代码链路检查、自动门禁、本机真实数据副本的基准及存储缺陷复现；未修改业务行为。

## 判断

项目已有轻量书架、正文虚拟化、组件 memo、音频预取、进度专用 IPC、懒加载和部分原子写，具备继续优化的基础。主要缺口是昂贵工作仍进入主进程事件循环、完整书籍在 IPC 和内存中累积，以及测试未覆盖真实存储链路。可以明显改善已定位场景；没有实际 Electron 帧时间记录，不能宣称所有卡顿已定位或承诺固定提速倍数。

## 自动验证

| 命令 | 本轮结果 |
|---|---|
| `npm run typecheck` | 通过，node/web 两套配置 |
| `npm run lint` | 通过 |
| `npm test` | 75 个测试文件，0 失败 |
| `npm run build` | 通过 |

自动门禁全部通过，但存储复现仍失败：类型、静态检查和现有测试不能替代重新读盘验收。`tests/bookStore.test.ts:55` 对章节改名的保存调用使用固定 `{success:true}` 的 mock，没有经过真实 `LibraryStorage`。

## 测量方法与边界

- 原目录只读；复制 `library/`、`progress.json` 和 `ai-history.json` 到系统临时目录，所有加载治愈、写盘及破坏性复现均在副本进行。
- 本机索引与单书文件均为 277 本，单书 JSON 合计 323.32 MiB；最大单书 25.98 MiB，204,795 句、512 章；该书当前为章骨架，blocks=0。历史文档中的「62MB 病态书」不是本轮当前文件大小。
- Node v24.15.0 调用仓库实际模块，使用 `performance.now()` 测同步调用耗时，并在调用前安排零延时 timer 验证事件循环受阻。最大书加载与历史写盘各采样三次，全库加载一次。
- 复制后的文件系统缓存可能偏热，不能作为磁盘冷启动时间。主进程使用 Electron 内置 Node，实际绝对耗时可能不同。
- `structuredClone` 是数据复制成本的参考，未测真实 Electron IPC 往返。renderer 规范化项包含一次 clone，不能当作独立规范化耗时或与 clone 项简单相加。
- RSS 是同一诊断进程的观测值，受 GC、临时对象及此前步骤影响，不能当作应用稳态内存或每项内存增量。
- 本轮没有运行完整 Electron 交互 trace、GPU/滚动帧率、真实 TTS 服务或本地 GGUF，因此不把网络慢、音频间隙、GPU 负载归因为已确认原因。

| 实际代码操作 | 同步耗时 | 意义 |
|---|---:|---|
| `LibraryStorage.loadShelf()` | 3.0ms | 轻量书架链路已经很快 |
| 最大书 `loadSingleBook()`，三次 | 165.8–194.7ms | 一个同步调用即可显著延后主进程响应 |
| 最大书 `structuredClone()` | 48.1ms | 完整书籍跨边界传输有可观复制成本 |
| 最大书 clone + trusted normalize | 86.2ms | 完整数据到渲染侧仍有额外计算 |
| 最大书 `JSON.stringify()` | 48.2ms | 换成异步文件 API 也不会消除 JSON 的 CPU 时间 |
| AI 历史首次读取 | 25.6ms | 历史缓存初始化成本 |
| AI 历史 `flushSync()`，三次 | 16.3–18.0ms | 当前约 4.1MiB，非最主要热点，但随历史增长扩大 |
| `LibraryStorage.loadAll()`，277 本 | **3355.5ms** | 零延时 timer 同时延迟 3355.6ms，确认事件循环长阻塞 |
| 已加载全库 `structuredClone()` | 578.8ms | 整库发送的成本会随打开书籍数量增长 |

## 已确认的性能路径

### 1. 同步一本书仍先加载整个库（最高收益之一）

`electron/ipc/fileHandlers.ts:316` 把 `libraryStorage.loadAll()` 注入 scheduler 的 `getBooks`。`electron/services/ai/ingest-scheduler.ts:702` 的 `syncBooksById` 在筛选所选 id 前执行 `getBooks()`；`syncAll` 同样全量加载。即使只同步一本书，也先承受全部 277 本的同步读取、JSON.parse 和布局规范化。最近已修的是对账路径，这个手动同步路径仍在。

建议：先通过轻量索引确定目标，再按 id 加载目标书；批量任务逐本加载和释放。仅把 readFileSync 换成 promises 不够，JSON.parse、规范化、分句/清洗等 CPU 工作应隔离到 worker 或受控任务进程。

### 2. 打开大书仍有完整 JSON、重复遍历与复制

`library-storage.ts:393` 同步读取并 normalize/heal；`loadSingleBook:506` 合并进度后再次 normalize/heal。`bookStore.ts:451` 接收完整书籍，再 trusted normalize/heal。trusted 的 `normalizeSentences` 仍遍历并创建新数组。进度合并产生新对象，输出引用缓存不能覆盖所有这些调用。

建议：明确单一校验/治愈出口，复用已规范化正文；worker 负责重计算。评估按章读取时须保留全局句索引、版本、预选范围及 TTS 预取不变量，不能直接把当前数组切成局部索引。

### 3. 内容保存仍发送所有已经打开的书

`bookStore.ts:468` 把按需打开的完整书留在 `books[]`，没有完整书缓存淘汰；`persistBooks:484` 把整个 `books[]` 发给 `saveProgress`。后端跳过未变书的写盘并不能省掉前面的 Electron 序列化和复制。因此使用越久、打开大书越多，改名、删除版本、清洗等保存成本越大。高频播放进度已有轻量 IPC，不能误称它仍逐句传全文。

建议：书架元数据、有限容量的完整书缓存、当前阅读会话分开；内容修改只保存对应书或对应字段。存储变更与缓存生命周期需要一套可验证的设计。

### 4. AI 流式更新与 TTS 是下一轮测量对象

- `aiStore.ts:236` 每个 chunk 更新 store；顺序缓冲用于正确性，未做定时/帧批量提交。`ChatMessages.tsx:370` 每次遍历可见消息并 hydrate 时间线；默认显示 40 条，展开历史后更多。Markdown 已有 memo，不能简单判断所有历史回答每次都重解析。建议测 React commit，再合并流式提交、隔离消息行及昂贵解析。
- `AiReaderView.tsx:1350` 仍订阅每句索引并渲染阅读编排层；子组件已有 memo。应根据 profiler 再缩小订阅范围，不能仅按文件大小推定瓶颈。
- TTS adapter 仍同步读写音频缓存、转 base64；`useTTS.ts:340` 格式检测与播放解码重复处理 base64。所谓 8192 字节「分块」循环没有 await/yield，依然同步执行。建议按真实音频大小测量后改协议音频 URL/二进制与异步缓存；不能把当前每句 IO 的收益夸大为已测得秒级。
- `readVectorMeta` 名为轻量读取，缓存未命中时实际读整个向量 JSON 并 JSON.parse；本机 9 个向量文件合计 67.45MiB。应测设置/全库检索冷路径后考虑单独元数据及 worker 检索。
- 首屏 App chunk 887.26kB（未压缩构建大小），有继续分割空间，但不能解决运行中的多秒主进程阻塞。

## 已复现的正确性缺陷

### P1：章节改名和版本删除被判为「无变化」，没有写盘

`library-storage.ts:101` 的 `bookContentFingerprint` 有 contentHash 时只包含正文 hash、书名、章数、句数；不包含章节标题、customTitle、editHistory 等被保存字段。`saveLibrary:590` 用它决定是否写完整书。

两条复现：

1. `saveSingleBook(old)` → 保持正文和章数不变，修改章节 title/customTitle/structure.title → `saveLibrary([changed], true)` → `writtenBooks=0, skippedBooks=1` → 重新读取仍为旧章名。
2. 写入含一条 editHistory 的同正文书 → 删除该记录并保存 → 同样跳过写盘，磁盘 editHistory 仍为一条。

另走真实 renderer store 操作链复核：`loadBooks → loadFullBook → renameChaptersBatch → saveProgress桥接 → LibraryStorage.saveLibrary → loadSingleBook`。返回 success=true，内存「新标题」，读盘「旧标题」。桥接使用真实 storage，没有 mock 保存成功而绕过落盘；未启动 Electron 传输层。

修复方向：**正文同步身份与持久化变更判断必须分离**。此指纹也被 ingest 使用，直接把版本/元数据塞进公共指纹会造成不必要的知识库重传；优先使用明确的单书/元数据写入操作或专用持久化版本。验收必须修改后重建 storage 并读盘。

### P1：切目录后沿用旧缓存，后续写入可覆盖目标目录历史

`library-storage.ts:276` 缓存进度但没有缓存路径身份；`ai-history.ts:243` 动态取目录，`readAll:261` 却只缓存一次。`fileHandlers.ts:675` 保存新设置后立即切换 `getDataDir`，没有使这些缓存失效。UI 提醒「重启后完全生效」，不会自动重启，不能阻止重启前的写入。

临时复现：A、B 分别含不同进度/对话 → 同一实例读取 A → 把目录 callback 切到 B → 进度仍返回 onlyA；在 B 创建新会话后 flush，B 原有 onlyB 历史被 onlyA/next 覆盖。

修复方向：统一目录切换事务，先把旧目录待写数据刷到旧路径，再重建或按绝对路径隔离缓存；也可明确要求重启并在重启前保持实际目录不变。验收覆盖 A→B→A、待写 timer、目标目录已有数据和写盘失败。

### P2：`saveLibrary` 的 merge 契约与实现不一致

注释 `library-storage.ts:550` 说明「不删除未列书籍」，但 `nextIndex`/progress 从空集合构建，`saveIndex:600` 覆盖全索引。

临时复现：保存 A/B → 仅保存 A → 索引从 2 本变 1 本，B 的书文件仍在。当前 renderer 一般传完整列表，因此这是已确认的存储接口缺陷，不能直接宣称日常单书编辑必然造成此问题。前述改为定点保存时必须先解决契约。

修复方向：明确全量替换与单书 upsert 两种语义，或实现真正 merge；与「删除只能 deleteBook」规则一致。拒绝无效 payload 应保持原索引完整。

## 建议实施顺序与验收草案

这是一份审计建议，尚未批准为 Build 范围；依 `AGENTS.md`，跨模块改造需确认等级、需求和设计后实施。

| 顺序 | 范围 | 可验证结果 |
|---|---|---|
| 1 | 修复保存判定、目录缓存、merge 契约；补真实落盘回归 | 重启/重新读盘保留章名和版本删除；切目录不覆盖旧/新历史；单书保存不丢其它书 |
| 2 | 单书同步只读目标；剥离主进程的大型 parse/normalize/clean | 同步一本时未选书读次数为 0；实际 Electron trace 无对应多秒主进程长任务；任务中窗控/导航仍及时响应 |
| 3 | 定点保存 IPC、有限容量完整书缓存、重复规范化收敛 | 改一本不传其它全文；连续打开多书后缓存符合容量上限；版本/范围/字幕/TTS 维持全局索引 |
| 4 | profiler 驱动的 AI 批量流更新、TTS 传输与正文测量优化 | 记录滚动、长回答、听书并切页的帧/commit/长任务变化；取消、乱序 chunk、done 收尾无丢字 |

建议将 1 作为一个跨层存储正确性任务，2–4 按独立验收切片推进。总体优化至少涉及多个模块，不能以一次「加 memo」或换框架替代。全部切片保持 typecheck/lint/test/build；性能目标需在真实 Electron baseline trace 后定量确认，不能把 Node 微基准直接当交互验收。
