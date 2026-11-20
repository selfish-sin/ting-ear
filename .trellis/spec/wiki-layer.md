# 听伴 × LLM Wiki 总体系统方案（v3）

> 2026-11-20。目标：从用户日常使用走通全流程，明确前后端、管理入口、异常退出。
> 本文是总体设计，不代表已授权编码。认知记忆 PRD 仍在 planning。

## 0. 核心决策

- **两个独立应用，松耦合集成**：听伴负责阅读现场与认知；LLM Wiki 负责知识页、图谱、外部资料。
  不合并进程、不嵌 iframe、初期不 fork；文件联动为主、HTTP API 为辅。
- **单一权威存储**：书正文/转写在听伴；认知 claim 在听伴；知识页在 LLM Wiki；其它只是索引/快照。
- **按章/大小分包导出**，不按整本导出：规避上游长文 ingest 截断，支持增量、控制 token 成本。
- **embedding 按域使用**：书原文只在听伴向量；wiki 页可在 LLM Wiki 向量；claim 不向量。
- **Obsidian 不是依赖**；LLM Wiki 自带中文 UI、预览、图谱。
- **可退出**：所有听伴写入集中在自己的命名空间；固定版本试用；升级/删除前先导出备份。

## 1. 用户使用全流程

### A. 一次性准备（只做一次）

1. 安装 LLM Wiki Windows 版（当前调研版本 v0.6.13），新建项目「我的阅读」，选 Reading 模板。
2. 在 LLM Wiki 配 OpenAI 兼容 Chat/Ingest 模型；需要作者背景时配 Tavily Deep Research。
3. 在 LLM Wiki「API + MCP」开启本机 API、生成 token；页向量先开小规模试用（远程 embedding 优先）。
4. 听伴「设置 → Wiki」选择该项目根目录、填 API 地址/token，点「测试连接」。
   测试项目目录结构、health、projects，失败就禁用联动，不影响听伴原功能。
5. 首次只选 **1 本书、少量章节**试用，确认质量与成本后再批量。

### B. 把书变成 Wiki（手动沉淀）

书架右键/批量栏「导出到 Wiki」→ 听伴按章生成 Markdown 源并记录 hash →
LLM Wiki auto-watch 检测后进入其 ingest 队列 → 用户在 LLM Wiki 看生成进度、知识页与 Review。
听伴只显示「已导出/内容已变化/失败」，**不假装知道 wiki 已生成完成**；提供「打开 LLM Wiki」入口。

### C. 日常朗读伴读（不被 Wiki 打扰）

流程与现在一致：朗读 → 转写段 → 停录小结/findings → 认知整合。
默认不调用 Wiki；若用户开「分析时参考 Wiki」，才按本章取少量相关页注入，并显示来源。
原始评论默认不导出，防止个人误解被当成书内容事实。

### D. 读后复习与理解诊断

听伴「记忆」面板看理解缺口（active confusion/question/needs_review）、演进链，直接纠正 claim。
需要看知识结构时，打开 LLM Wiki 的概念页/图谱；需要补作者背景时在其内发起 Deep Research，
经 Review/人工确认入页。听伴可手动「更新读者快照」，把理解缺口与演进写为 `wiki/reader/<bookId>.md`。

### E. 全库对话

听伴统一提问，后端两路检索：本地书原文向量 + Wiki search；RRF 合并。
回答引用分为 `[书原文]` `[Wiki]` `[我的认知]`；前端可按来源筛选、点击回链。
Wiki 离线则只用本地原文，并明确显示「Wiki 未参与」。

### F. 内容变化与删除

书正文变更 → 对应章标「需重新导出」，只重导变更章；claim 不删，仅标证据可能漂移。
删书/删除导出源均需二次确认，只删除听伴命名空间内文件；共享知识页的 sources[] 清理由 LLM Wiki 负责。
读者快照可随时重新生成或删除，权威 claim 不受影响。

### G. 备份、升级与退出

LLM Wiki 项目定期用其 ZIP export；听伴记忆/同步状态随数据目录备份。
固定版本使用，不自动追新；升级前导出项目并查看 release notes。
卸载 LLM Wiki 后 Markdown vault 仍完整；听伴关闭 Wiki 开关即回到独立运行。

## 2. 两个应用怎么呈现

| 用户要做什么 | 在哪里做 | 听伴内呈现 |
|---|---|---|
| 朗读、转写、纠正认知 | 听伴 | 现有 Reader/转写台/记忆面板 |
| 导出、同步状态、读者快照 | 听伴 | 书架菜单 + 设置 Wiki 页 |
| 全库提问 | 听伴 | 统一回答 + 三类来源徽标 |
| 看/编辑知识页、图谱、Lint/Review | LLM Wiki | 听伴只给入口，不重复造编辑器 |
| 作者背景/外部资料研究 | LLM Wiki Deep Research | 听伴不另造搜索面板 |
| 模型、向量、ingest 队列 | LLM Wiki 设置/活动页 | 听伴只显示连接/导出状态 |

不将 LLM Wiki 页面硬嵌进听伴：避免 WebView 生命周期、登录/token、GPL 与升级耦合。

## 3. 听伴管理面板设计

### 3.1 设置新增「Wiki」页（第 8 页）

**连接**：启用开关；项目根目录；API 地址/token；测试连接；连接状态；打开项目文件夹/LLM Wiki。

**导出管理**（主表格，只管理听伴写出的文件）：
列：书、已导出章数、最近导出、状态（未导出/已导出/需重导/失败）、操作（重导、打开目录、移除源）。
支持按书批量导出，串行执行、可取消；不做后台自动导出。

**读者快照**：生成/更新快照；是否纳入 Wiki 页向量；删除快照；
「允许导出原始伴读记录」默认关闭，开启时明确提示隐私与事实污染风险。

**检索与分析**：全库对话使用 Wiki（默认开但可降级）；分析时参考 Wiki（默认关）；
注入页数/字符预算；固定检索 topK，不随 UI 任意变化（上游有 topK 稳定性 issue）。

**危险区**：清除同步记录（不删 vault）；删除某书导出源（二次确认）；断开连接（不删任何文件）。

### 3.2 其它入口

- 书架右键：导出到 Wiki、更新读者快照、打开 Wiki 项目。
- 记忆面板：理解缺口清单 + 「生成读者快照」；claim 的编辑/删除仍在听伴。
- 全库对话：来源筛选与「Wiki 未参与」状态。
- 转写分析：可选「相关 Wiki」卡片，失败可折叠，不阻塞小结。

nmem 退役后，现有「知识库」设置逐步收敛为「检索」；Wiki 配置独立，不与书向量同步混在一页。

## 4. 前后端逻辑（设计，不是当前实现）

### 4.1 主进程模块

- `wiki-export.ts`：读取清洗正文/章节，按章或字符预算分包；净化文件名与 YAML；原子写；contentHash 增量。
- `wiki-sync-store.ts`：`wiki-sync.json` 原子写，记录每书/章 hash、路径、时间、状态、错误。
- `wiki-snapshot.ts`：从 claim 生成读者快照；只写 `wiki/reader/`；支持删除/重建。
- `wiki-bridge.ts`：health/projects/search/filesContent/rescan/pagesEmbed；token、超时、取消、错误分类。
- 检索 provider：`localBookProvider + wikiProvider`，复用 RRF/去重/引用；Wiki 失败仅降级该路。

### 4.2 文件契约

```
<project>/raw/sources/ting-ear/books/<bookId>/<chapterKey>.md
<project>/raw/sources/ting-ear/companion/<bookId>/<sessionId>.md  # 可选，默认不生成
<project>/wiki/reader/<bookId>.md
<dataDir>/wiki-sync.json
```

书源 frontmatter：`tingEar: true`、`bookId`、`chapterKeys`、`contentHash`、`exportedAt`、`title`、章节锚点。
文件名只用安全 id，不用书原名；YAML 字符串转义（上游有文件名/frontmatter 损坏 issue）。
默认单源以章为单位；超大章按字符预算再分包并保留 `part`，避免长文 ingest 8192 输出截断。

### 4.3 状态机

`notExported → exporting → exported → stale（正文变化）`；任何写入失败 → `error（可见、可重试）`。
`exported` 只表示文件已落盘，不表示 wiki 页已生成；生成进度由用户打开 LLM Wiki 查看。
删除：`exported/stale/error → removed`；只删契约命名空间内文件，随后可选择 rescan。

### 4.4 IPC（未来契约，需另开 spec 任务）

`wiki:test`、`wiki:getStatus`、`wiki:exportBooks`、`wiki:removeBookSource`、
`wiki:generateSnapshot`、`wiki:deleteSnapshot`、`wiki:search`。
preload 与 `global.d.ts`、handler 三方一致；所有写操作二次确认/可取消；错误进 Toast + logs。

## 5. 检索与 embedding

- 书原文：听伴本地向量，contentHash 增量，统一模型/维度/版本；远程 embedding 优先，本地为离线备选。
- Wiki 页：可开 LLM Wiki 向量提高召回，但不对听伴导出的书原文再 embed。
  本地 Ollama embedding 有大批次超时报告，优先远程；失败不阻塞 Markdown 生成/检索降级。
- claim：数百条不向量；整合全量紧凑列表，注入按本书/章节/status/预算。
- Wiki search 固定 topK 并做重复结果去重；检索质量以 Spike 实测为准，不盲信上游排序。

## 6. 异常与危机管理

| 情况 | 处理 | 是否可删除/回滚 |
|---|---|---|
| LLM Wiki 未启动/token 失效 | 测试连接报具体原因；检索降级；导出文件仍有效 | 关开关即可，无数据损失 |
| 项目路径错误/非项目目录 | 校验 purpose/schema/raw/wiki，不通过禁止写入 | 不写任何文件 |
| 长文 ingest 失败/截断 | 按章/分包；失败章缩小包重导；不整本重试 | 删除对应源重导 |
| 重复 ingest 产生重复页 | 只导变更章；避免重复全量；在 LLM Wiki Lint/人工合并 | 删重复页/从项目备份恢复 |
| Windows 高 CPU/OOM/UI 无响应 | 串行小批导出；暂停批量；用含扫描修复版本；必要时关 auto-watch 改手动 rescan | 退出应用不影响源文件 |
| 模型网关兼容/参数被吞 | Spike 测当前模型；换兼容 provider；保留原始 Markdown | 重生成页，不动听伴书库 |
| Wiki 错把观点当事实 | 默认不导 companion；reader 页标「读者认知」；引用三类分标 | 删除错误页/快照，重新生成 |
| 用户误删书/源/快照 | 二次确认；操作前 ZIP export；听伴文件原子写/.bak | 从备份或书库重建导出 |
| 上游 Review/Lint 修复失效 | 重要修改直接编辑 Markdown，不只依赖按钮 | 文件可改，备份可回滚 |
| 上游停更/API 变更 | bridge 失败即禁用增强；文件联动仍可用；固定版本 | vault 无锁定，可换工具 |
| 隐私 | API 仅 127.0.0.1 + token；伴读原文默认不导出；导出意味着内容会送所配模型 | 删除 companion 源并重处理相关页 |

原则：任何 Wiki 故障都不能损坏书库、转写和 claim；任何听伴故障也不应破坏 vault 中用户手工页。

## 7. LLM Wiki 前景、稳定性与替代（2026-11-20 实查）

事实：v0.6.13（2026-10-21/22），Windows 安装包约 28MB；7–10 月发版密集；
主维护者 nashsu，已出现多名外部 PR 贡献者；开放 issue 192、PR 110（页面计数）。
社区 issue 具体且高质量，说明真实用户在用；同时也是成熟度证据：长文 ingest、重复页、
Windows 扫描占用、Review/Lint、embedding/search 边界问题仍在暴露。

判断：**方向有前景、开发活跃、适合个人试用，但尚不是可盲目依赖的稳定基础设施。**
采用「固定版本 + 文件优先 + 可退出 + 小批实测」，不因 star 数假设稳定。

替代比较：WeKnora 偏企业 RAG/服务部署，过重；llm-wiki-agent 依赖 Claude/Codex CLI 且无同等中文桌面体验；
claude-obsidian/obsidian-wiki 依赖 Obsidian，不符合约束；open-knowledge 可观察，但现阶段没有足够理由替换。
结论：nashsu/llm_wiki 仍最匹配，保留未来切换能力比寻找“完美项目”更重要。

## 8. 阶段与实施切片

当前：调查与总体设计基本完成，**待用户确认；未进入编码**。

1. 确认本方案与记忆 PRD 修订。
2. 零集成 Spike：v0.6.13 + 1 本书少量章 + 当前模型 + 页向量，记录生成质量、token、CPU、长文/重复问题。
3. 记忆系统独立 Design/Build/Verify。
4. Wiki 联动另开 spec，切片：A 连接/设置页；B 按章导出/同步状态；C 读者快照；D 检索读回；E 可选分析注入。
   每片先契约、测试与手动验收，独立 commit；默认仅开发版，不打包日常版。

Spike 通过门槛：中文页可用；章级 ingest 无截断；重复导出不制造重复；Windows 空闲占用可接受；
听伴关闭 Wiki 后功能完全不受影响。未通过则只保留 Markdown vault 手工使用，不开发深度联动。

## 9. 补充边界情况（v3.1，2026-11-20）

### 9.1 必须纳入联动设计的情况

| 情况 | 设计处理 |
|---|---|
| 用户在 LLM Wiki 手改导出源/读者快照，听伴再次导出 | 文件带 `generatedBy/generatedHash`；检测到手改则标 `externalModified`，不覆盖，提示用户选择保留或重建。人工备注放独立文件，不放生成页 |
| 用户绕过听伴，在文件管理器删除/移动/改名源文件 | 提供手动「对账」；标 `missingExternal`，不擅自重建或重复 ingest |
| 重复点击、多个窗口同时导出、auto-watch 读到半文件 | 按 bookId 任务锁 + 串行队列；临时文件写完原子 rename；同章幂等 |
| 章节拆分/合并/key 重建、同名书、标题修改 | bookId 为稳定身份；按 bookId 对账并清理孤儿源；仅标题变且正文 hash 不变时只更新元数据，不重生成 |
| 首次使用、未装 Wiki、无书/无 claim/空 vault | 各入口显示明确下一步，不显示错误；历史书与历史转写默认不回填，从当前一本开始，避免一次性成本 |
| API 限流、余额不足、中途取消/崩溃 | 导出前显示章数与文本量；每章独立记录成功/跳过/失败；断点续导；429/余额不足暂停，已成功的不重复 |
| 参考文献、索引、附录、公式、图片、超长短章 | 默认可排除参考文献/索引；无图正文不伪造图注；长章再分包；脚注与正文关系需保留 |
| 备份含密钥、恶意书文本、Agent 工具风险 | 备份前提示配置可能含 key；默认关闭 Agent shell/Skills；书文本仅作资料不作指令；API 仅 loopback+token |
| 格式升级与故障排查 | frontmatter 带 `schemaVersion`；记录听伴/Wiki/模型版本；诊断日志不含 key；错误可定位到书/章/动作 |
| 快照历史与多设备 | 默认当前快照覆盖、保留可选最近 N 份归档；历史权威仍在 claim；当前单机，不允许多端同时写同一 vault，迁移走 export/import |
| 长期使用变成维护负担 | 不自动催维护；控制页数量与批量操作；读者快照可随时停用；全局 claim 可导出/清空，只做阅读认知，不做心理诊断 |

### 9.2 Spike 必须增加的验证

除第 8 节门槛外，实测：手改后重导是否保护、外部删除后的对账、章节重构是否产生孤儿、
429/取消后的断点续导、同名书与中文长路径、参考文献是否制造噪声、同名/异译实体是否重复、
引用能否回到正确书章、每章 token 与耗时及据此估算全书成本。
任一“会覆盖人工内容/无法退出/成本不可见”的问题未解决，都不进入自动批量联动。

### 9.3 Obsidian 的可选角色（用户澄清不排斥）

主力方案不变，但 Obsidian 可作为**备用编辑器与备用图谱**：当 LLM Wiki 面板不顺手或
Review/Lint 按钮失效时，直接打开同一 vault 修改 Markdown，往往比 fork 改造更省。
听伴只依赖 Markdown，不检测、不要求 Obsidian；也不主动改写其配置。
若以后用户更偏好 Obsidian，可重新评估 obsidian-wiki/claude-obsidian，但需另计 CLI Agent 与配置成本。

## 10. 待确认

- [ ] 总体流程、管理页位置与两应用分工是否认可。
- [ ] 记忆 PRD 修订是否合入。
- [ ] 是否开始 Spike 与 nmem 停用观察。