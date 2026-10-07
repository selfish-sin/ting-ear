# 设计：逐切片消除阻塞并修复存储

状态：2026-10-07 用户已确认方案并授权开始实施。M2，主会话 inline 实施/检查，切片 A→B→C→D。

## 方案比较

| 方案 | 收益/代价 | 决策 |
|---|---|---|
| 沿用 JSON，修落盘，定点保存/按需同步，worker 隔离重计算 | 覆盖实测热点，无格式迁移，可逐片回滚 | 推荐采用 |
| 仅 memo/节流/懒加载 | 能改善局部渲染，无法消除全库阻塞与丢改动 | 仅用于最后一片 |
| 数据库/章节存储/UI 重构 | 长期潜力，当前迁移和兼容风险过大 | 不做 |

## 不变量

数据根由 getDataDir 提供，启动后实际根固定，设置目标根下次启动读取。全局句索引/范围/timeMap/版本不变，App 保持阅读激活入口。ingest 正文指纹不承担其它持久化变更判断；BookData JSON 不迁移。renderer 只经 preload，新 IPC 三方同步。

## A：存储正确性与目录生效边界

- saveLibrary 先整包校验，再基于最新 index/progress merge 传入书，缺席书保留；deleteBook 才删除。
- 完整书保存覆盖全部持久化非进度字段的变化：采用专用序列化/持久化摘要或明确 dirty 单书写入，不再仅用 ingest 指纹跳过。stub 不清空正文/版本。
- 原子替换重要文件保留最近一份 .bak；同书修改串行，索引/进度合并最新状态，写失败不假成功。
- file:saveSettings 不热切 setCustomDataDir/reloadFromDisk；main 下次启动根据保存配置选根。系统页明确显示实际根与下次启动目标。
- 显式迁移仍可执行，结果配置下次启动；当前 flush 写原根。不引入跨目录运行时热切换事务。
- 测试使用真实临时库/真实 store 保存桥接，验证重开与目录启动边界。

## B：定点存储与后台书籍任务

### 模块

- 新增 `electron/services/book-task-service.ts`：惰性单 worker、jobId 请求映射、错误/退出、同书修改队列；捕获实际 dataDir。
- 新增 `electron/workers/book-worker.ts`：JSON parse/normalize/heal、单书写/patch、现有 parser/clean CPU 工作；不能 import Electron/handlers，输入规则/路径快照。
- 新增 `electron/services/book-operations.ts`：共享章节改名、版本删除与现有清洗映射纯逻辑，避免 worker/同步接口两套规则。
- library-storage 保留轻量索引/进度和同步 CLI 兼容入口；worker 原子修改单书后，主进程串行合并最新 index。

### 两个新增 IPC

```ts
type BookPatch =
  | { kind: 'rename-book'; title: string }
  | { kind: 'chapter-titles'; titles: Array<{ index: number; title: string }> }
  | { kind: 'delete-edit-record'; recordId: string }
bookSave(book: BookData): Promise<{ success: boolean; error?: string }>
bookPatch(bookId: string, patch: BookPatch): Promise<{ success: boolean; error?: string }>
```

`book:save` 只替换该书；`book:patch` 读最新磁盘本，仅改指定字段，不带正文。不存在/无效/越界整体失败。chapter-titles 保持 originalTitle/customTitle/structure.title。
store 的批量章节名仍先按现有语义过滤无效目标，仅把合法条目传入严格校验的 IPC，避免改变现有调用方行为。

`file:loadBookData` 正常返回仍为 BookData|null，昂贵工作通过 worker；读取错误保留原因，经日志和打开错误入口显示。`file:import`、`book:reprocess`、`text:enhancedClean` 沿用通道和返回，文件选择/shell/Electron 能力留主进程，大型解析与规则执行移线程。

### 构建与关闭

electron-vite main 增独立 bookWorker 入口，服务从构建产物绝对路径启动；dev/build/package:dir 验证，不依赖 src/tsx。worker 崩溃拒绝 pending jobs、留原因，后续请求可重建一次；不能静默同步兜底。退出前完成已接受写任务并刷进度。同书读取与修改按队列保证顺序。

## C：目标同步与有限完整书缓存

- scheduler 注入轻量 index 与 `loadBookById(id): Promise<BookData|null>`；指定 id 去重，预判后逐本 await；syncAll 逐本处理，不使用 getBooks/loadAll。
- skipped/force/状态写队列、先上传后删兄弟源保持。失败记录原因继续后续，计数真实。
- bookStore 完整库内主本最多 3，本间 LRU 淘汰非当前/非待写本为 stub。currentBook 的原文/记录版本不因淘汰被换成主本。
- 若已达上限且非当前本都在待写，先等待其中一本写完再加载第四本，不能丢待写数据或静默突破容量。
- 缓存命中复用引用，worker 返回可信规范本不重复扫全文；App 激活仍控制版本与范围。
- add/update/full replacement 走单书 save；rename/章节批改/记录删除走 patch。persistBooks 兼容调用仅发明确 dirty 书；失败保留 dirty，不 fallback 发整库。
- stub 保留句数/章数、封面、书名、进度与时间；进度专用 IPC 不带全文，淘汰不删除磁盘。

## D：流式与音频

- 每请求最多每 32ms 合并连续 chunk 提交；seq 乱序处理保留；done/error/cancel/换请求正确冲刷与清 timer，工具/source 顺序不串请求。
- 可见消息拆 memo 行，时间线按 message/所选版本复用，回调稳定；历史展开/版本/编辑/复制/引用保留。
- TTSResult 增可选 audioBytes:Uint8Array，Edge/HTTP 缓存异步、字节优先，旧 audio base64 兼容；沿用 synthesize 通道，preload/global 同步。
- renderer 统一 helper 一次解码/MP3-WAV 头识别→Blob URL；预取上限 50/并发 2、世代/raw/暂停/URL 释放不变。
- 阅读/GPU/向量进一步改动仅在 profiler 证明且属于已确认范围时提出，不临时扩需求。

## 验证与回滚

各逻辑单元 red/green、定向验证、commit，按 A→B→C→D 不跳片。串联运行全量门禁、真实 Electron 入口验收。诊断 bootstrap 固定独立 userData/dataDir，使用副本，关闭真实模型/收费调用；Node 与 Electron 数值分别记录。逐 commit revert，JSON 旧版仍可读，.bak 保存修改前数据，trace 不提交。无 push/发布授权。
