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
