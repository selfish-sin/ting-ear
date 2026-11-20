# PRD：转写台 × LLM Wiki 联通（首刀：连接 + 书源导出）

> 2026-11-20。风险分级 **M2**（主进程 + preload + 渲染层 + 设置页，跨模块、多切片）。
> 上位方案：[Wiki 总体方案](../../spec/wiki-layer.md)、[联动路径](../../spec/wiki-companion-integration.md)。
> 本任务只做「联通」的第一刀，后续切片单独立项。

## 背景与目标

听伴与 LLM Wiki 是两个独立应用：听伴持有书正文、转写与认知 claim；LLM Wiki 持有 Markdown 知识页。
两者以**文件联动为主、HTTP 只读查询为辅**，不合并进程、不嵌 WebView。

本刀要解决「从 0 到能开始用」的最小闭环：

1. 用户能在听伴里配置 Wiki 项目与本地 API，并知道连接到底通没通。
2. 用户能把一本书的**已读章节**按章导出为 Markdown，落到 Wiki 的 `raw/sources/ting-ear/` 命名空间，让 Wiki 自己 ingest 成知识页。
3. 听伴如实记录「哪些章已导出、正文是否已变化、哪次失败」，**不假装知道 Wiki 页是否生成完成**。

后续切片（不在本任务）：转写发现/记忆查 Wiki（只读检索 + 回链）、读者快照、Wiki 结果回跳、可选分析注入。

## 用户故事

- 作为读者，我在设置里选好 Wiki 项目目录、填好 token，点「测试连接」能看到版本、鉴权状态和项目是否匹配，而不是只看到一个红叉。
- 作为读者，我在书架右键一本书选「导出到 Wiki」，先看到章数、字符量、哪些章已导出/已过期，确认后导出；导出过程中能看到进度，可以取消。
- 作为读者，我改过书正文后再导出，听伴能识别「这一章内容变了」并只重导这一章，不会重复制造同一份文件。
- 作为开发者/用户，Wiki 没启动、token 错、路径不对时，听伴明确告诉我卡在哪一步，且听书、转写、记忆功能完全不受影响。

## 功能需求

### FR-1 连接配置

- `AppSettings` 新增 `wiki` 字段（默认关闭）：

  ```ts
  interface WikiSettings {
    enabled: boolean          // 默认 false
    projectRoot: string       // 用户选的 Wiki 项目根目录（绝对路径）
    apiBase: string           // 默认 http://127.0.0.1:19828
    apiToken: string          // 默认空
    chapterChunkChars?: number // 单章导出字符上限，默认 12000；0 = 不拆
  }
  ```

- `apiBase` 只允许 loopback（`127.0.0.1` / `localhost` / `[::1]`）且协议为 `http`；其他地址直接拒绝并提示「只允许本机地址」，防止把 token 发到外网。
- token 在设置页默认掩码显示，可切换显示；**任何日志、错误信息、导出文件都不得包含 token**。
- 连接信息随 `settings.json` 存默认配置目录（与现有 API Key 一致），不写入数据目录业务文件。

### FR-2 测试连接

一次测试依次完成：

1. `GET {apiBase}/api/v1/health`（无鉴权）→ 判断服务是否启用、版本、`authConfigured` / `allowUnauthenticated` / `tokenSource`。
2. 若 `authConfigured=false && allowUnauthenticated=false` → 直接返回 `tokenMissing`，提示去 Wiki「设置 → API Server」生成 token，不再发起鉴权请求。
3. `GET {apiBase}/api/v1/projects`（Bearer token）→ 校验 token；返回项目列表。
4. 本地校验 `projectRoot`：目录存在；`raw/`（或 `raw/sources/`）存在；`wiki/` 缺失只告警不阻断。
5. 将 `projectRoot` 与项目列表的 `path` 做 Windows 归一化比较（大小写不敏感、斜杠统一）→ 命中则返回 `matchedProjectId`；未命中返回 `pathNotRegistered` 警告（文件导出仍可用，只是提醒用户确认导入到哪个项目）。

失败分类（返回判别联合，不抛裸异常）：

| code | 触发 | 用户可见提示 |
|---|---|---|
| `notRunning` | 连接被拒 / ECONNREFUSED | LLM Wiki 未启动，先打开应用 |
| `timeout` | 5s 超时 | 连接超时，检查端口或防火墙 |
| `badBaseUrl` | 非 loopback / 非法 URL | 只允许本机 http 地址 |
| `apiDisabled` | `/health` 的 `enabled=false` | Wiki 的 API 服务未开启 |
| `tokenMissing` | 见步骤 2 | 去 Wiki 生成 API Token |
| `tokenInvalid` | 401 | Token 无效或已重置 |
| `pathInvalid` | 目录不存在 / 不是目录 / `raw/` 缺失 | 选中的不是可用的 Wiki 项目目录 |
| `httpError` | 其他非 2xx | 显示状态码与 `body.error`（脱敏） |

### FR-3 导出预览

导出前必须预览，展示：

- 书名、作者、章节总数、总字符数、粗略 token 估算（仅参考）。
- 每章：章名、句数、字符数、将拆成几个文件、当前状态（未导出 / 已导出 / 内容已变 / 上次失败）。
- 默认勾选规则：已读完的章优先；标题命中「参考文献 / 索引 / 附录」的章默认不勾选并标注原因；空章不勾选。
- 已导出且正文 hash 未变的章默认不勾选（避免重复 ingest）；对话框提供「强制重写已导出章节」勾选项，勾选后 `force` 透传到服务端。
- 换 Wiki 项目后旧账本不再算「已导出」：账本 `projectRoot` 与当前设置不一致时全部按未导出处理，无需 force。

### FR-4 按章导出

文件契约（只写听伴自己的命名空间）：

```
<projectRoot>/raw/sources/ting-ear/books/<bookId>/ch-<index>-<startIndex>-<sentenceCount>[-p<part>].md
```

- 文件名只用 ASCII 安全 id，`chapterKey` 原样放 frontmatter，不直接进文件名（其含冒号）；`bookId` 含非安全字符时用稳定 hash 目录名兜底。
- 单章正文超过 `chapterChunkChars` 时按句边界拆分为 `part`，一个句子不拆开；`partCount` 一并写入。
- 内容由 `BookData.chapters` 的 `startIndex/sentenceCount` 从 `sentences` 切片拼成；章标题取 `customTitle || title`。
- frontmatter 至少含：`schemaVersion`、`generatedBy: ting-ear`、`tingEar: true`、`bookId`、`bookTitle`、`bookAuthor`、`chapterKey`、`chapterIndex`、`chapterTitle`、`sentenceStart`、`sentenceCount`、`contentHash`、`part`、`partCount`、`exportedAt`、`appVersion`。YAML 字符串统一转义。
- 写盘使用 `atomicWriteFile`（同目录 tmp + rename）；导出过程串行逐章。
- 章 hash = `hashSentences([章标题, ...chapterSentences])`（标题变化也必须触发 stale）；已存在同路径且 hash 相同 → 跳过并计入 `skipped`。
- 导出**不调用** Wiki 的 ingest/rescan 接口，也不检测 Wiki 是否已生成页面；完成后提示用户去 Wiki「活动」查看进度。
- 支持取消：取消后已写完的章保留并在账本中记为 `exported`，未开始的章保持原状态。

### FR-5 同步账本与状态

- 账本：`<dataDir>/wiki-sync.json`，原子写 + `.bak`。结构：

  ```ts
  interface WikiSyncFile {
    schemaVersion: 1
    projectRoot: string
    books: Record<string, {
      bookId: string
      bookTitle: string
      projectRoot: string
      exportedAt: string
      chapters: Record<string, {
        chapterKey: string
        chapterIndex: number
        chapterTitle: string
        contentHash: string
        paths: string[]
        status: 'exported' | 'error'
        error?: string
        exportedAt: string
      }>
    }>
  }
  ```

- 展示状态由「账本 + 当前正文」实时推导：`notExported` / `exported` / `stale`（hash 不同）/ `error`。
- 账本 `projectRoot` 与当前设置不一致时，该书记录视为「项目已切换，需重新导出」，不自动删除旧文件。
- 分包集合与当前拆分不一致（改单章上限、句数变化）时视为 `stale`，并在预览中列出旧分包残留路径；听伴不删除，提示用户去 Wiki 侧清理。
- 账本损坏：备份为 `.bak`，以空账本继续，界面提示「同步记录损坏，已重新开始统计」，不影响导出。

### FR-6 入口

- **设置 → Wiki（新第 8 页）**：连接区 + 导出管理表（按书列：已导出章数、最近导出、状态、操作「导出 / 重新导出 / 打开目录」）。不提供「移除导出源」（下一刀）。
- **书架右键 → 导出到 Wiki…**：打开同一导出对话框，章节多选 + 预览 + 确认。
- 导出中显示进度与取消按钮；失败章在结果里逐条列出原因，可重试。

### FR-7 失败与降级

- Wiki 未启动/鉴权失败只影响「测试连接」与提示，不影响导出文件写入（文件先行）。
- 导出单章失败不中断整本，记录该章 `error` 并继续下一章；最终汇总 `success/failed/skipped/cancelled`。
- 所有失败写 `logs.json`（分类 `Wiki`）并给 Toast；禁止静默吞错。
- 未配置或 `enabled=false` 时：设置页展示引导，书架菜单项置灰；听伴其他功能零影响。

## 不做项（本任务明确排除）

- Wiki 检索读回、全库对话接入、转写发现/记忆查 Wiki、来源徽标与回链。
- 读者快照生成、claim/转写内容导出。
- 分析时注入 Wiki、自动后台导出、定时同步。
- 调用 `sources/rescan`、检测 Wiki ingest 是否完成、删除/重建 Wiki 共享页。
- 外部手改源文件检测（`externalModified`）、外部删除对账（`missingExternal`）、移除导出源。
- 书正文之外的任何数据（音频、转写、笔记、claim）外发。
- 打包日常版；本任务只对开发版生效。

## 验收标准

1. 设置左导航出现第 8 页「Wiki」；连接区可填项目目录、API 地址、Token（默认掩码），保存后重开仍在。
2. 对未启动的 Wiki 点测试连接，返回「未启动」；启动后返回版本、鉴权状态、项目匹配结果；token 错误返回「Token 无效」；项目路径无 `raw/` 返回「路径无效」。四种情况均有 Toast + 日志，且页面不崩。
3. 设置非 loopback 的 API 地址（如 `http://10.0.0.5:19828`）在保存时即被拒绝，提示只允许本机地址；任何日志与导出文件不含 token。
4. 书架右键「导出到 Wiki…」能打开预览：章数、字符数、拆分文件数、默认勾选正确；参考文献/索引章默认不选；已导出且未变的章默认不选。
5. 导出后文件出现在 `raw/sources/ting-ear/books/<bookId>/`，文件名符合 `ch-<index>-<start>-<count>[-pN].md`，frontmatter 字段齐全且 YAML 可解析；`chapterKey` 含冒号不影响落盘。
6. 同一本书不改正文再次导出：全部跳过，不重写文件，账本时间不产生无意义漂移；修改某章正文后再次预览，该章状态为「内容已变」且只重导该章。
7. 超过 `chapterChunkChars` 的章按句边界拆分，`part/partCount` 正确，句子不被截断；取消导出后已写章节保留、未写章节状态不变。
8. 关闭 Wiki 应用仍可导出并落盘，界面明确显示「文件已写出，Wiki 未启动」；账本损坏时备份 `.bak` 后继续，不阻塞导出。
9. 删除 `wiki-sync.json` 或关闭 `enabled` 后，听书/转写/记忆功能与现状一致；不产生对 Wiki 的隐式调用。
10. `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全绿；新增测试覆盖：文件名映射与 YAML 转义、章拆分、hash/stale 判定、预览计数、loopback 校验、连接错误分类、账本原子写与损坏恢复。

## 影响范围

- 新增：`electron/services/wiki/wiki-bridge.ts`、`electron/services/wiki/wiki-export.ts`、`electron/services/wiki/wiki-sync-store.ts`、`electron/ipc/wikiHandlers.ts`、`src/components/settings/WikiSettingsPage.tsx`、`src/components/bookshelf/WikiExportDialog.tsx`。
- 修改：`src/global.d.ts`（`WikiSettings`、预览/结果/同步类型、`Api` 方法）、`electron/preload.ts`、`electron/services/settings-service.ts`（默认值与合并）、`electron/main.ts`（注册 handler）、`src/components/settings/catalog.ts` / `types.ts`、`SettingsModal.tsx`、`src/components/BookShelf.tsx`、`src/components/bookshelf/useShelfBookOps.ts`、`src/App.tsx`（书架 `onOpenWikiSettings` 跳转）。
- 数据：新增 `<dataDir>/wiki-sync.json`；新增设置字段 `settings.wiki`；书正文/转写/记忆文件不改。
- 测试：`tests/wikiExport.test.ts`、`tests/wikiBridge.test.ts`、`tests/wikiSyncStore.test.ts`。

## 风险与回滚

- **token 泄漏**：只允许 loopback、日志脱敏、导出文件不含 token；设置页掩码。
- **覆盖用户手改文件**：本刀只写 `ting-ear/` 命名空间；重导仅覆盖同名且 hash 不同的自家文件；不触碰 `wiki/` 与其它 `raw/sources/`。
- **重复 ingest**：hash 未变跳过；同名文件路径稳定；提醒用户在 Wiki 侧确认，不代其删页。
- **长章截断**：按句边界分包，阈值可配；Spike 后再调默认值。
- **路径穿越**：`bookId`/文件名白名单校验；所有写入路径 `resolve` 后必须位于 `projectRoot/raw/sources/ting-ear` 内。
- **回滚**：关闭 `settings.wiki.enabled` 即全部停用；删除 `wiki-sync.json` 回到「未导出」；删除 `ting-ear/` 目录即撤回导出文件（共享知识页需用户在 Wiki 内处理，听伴不代删）。
