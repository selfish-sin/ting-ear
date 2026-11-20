# 设计：转写台 × LLM Wiki 联通（首刀：连接 + 书源导出）

> 2026-11-20。配套 [PRD](prd.md)。本设计只覆盖首刀，后续切片另立任务。
> 事实依据：LLM Wiki v0.6.13 本机 HTTP API（`127.0.0.1:19828`，`/api/v1/health` 免鉴权，
> 其余 Bearer token；无写接口，导出靠文件 + Wiki 自身监听/rescan）。上游说明见
> [wiki-layer.md §4](../../spec/wiki-layer.md) 与 llm_wiki_skill 的 `SKILL.md`。

## 1. 模块划分

```
渲染层
  WikiSettingsPage.tsx      设置第 8 页：连接区 + 导出管理表
  WikiExportDialog.tsx      章节选择 + 预览 + 进度/取消（设置页与书架共用）
  useShelfBookOps.ts        新增 handleExportToWiki → 打开对话框
        │  window.api.wiki*
        ▼
preload.ts                  wiki* 方法 + onWikiExportProgress
        │  ipcRenderer.invoke / on
        ▼
electron/ipc/wikiHandlers.ts
  ├─ WikiBridge             health/projects、token、超时、错误分类（只读 HTTP）
  ├─ WikiExportService      preview / exportBook / cancel，串行、可取消
  ├─ wiki-export.ts         纯函数：取章文本、拆包、frontmatter、文件名、hash
  └─ WikiSyncStore          <dataDir>/wiki-sync.json 原子写 + 串行队列
        │
        ▼
   BookTaskService.load(bookId)（复用 fileHandlers 的 getBookTaskService）
```

原则：

- 所有网络只经 `WikiBridge`，所有写盘只经 `WikiExportService` + `WikiSyncStore`；UI 不拼路径。
- 导出构建全部做成纯函数，单测不碰网络与真实目录。
- 主进程复用现有 `chapterKey()`（`src/utils/bookData.ts`）与 `hashSentences()`（`src/utils/contentHash.ts`），不另造 key/hash。

## 2. 数据契约

### 2.1 设置

`src/global.d.ts`：

```ts
export interface WikiSettings {
  enabled: boolean
  projectRoot: string
  apiBase: string
  apiToken: string
  chapterChunkChars?: number
}
```

- 默认值：`{ enabled:false, projectRoot:'', apiBase:'http://127.0.0.1:19828', apiToken:'', chapterChunkChars:12000 }`。
- `settings-service.ts` 的 `defaultSettings` 与 `load()` 合并处都补 `wiki`，旧 settings.json 无此字段时得到默认值。
- 保存沿用现有 `saveSettings` 全量写；不做单独 IPC，避免两套配置源。

### 2.2 同步账本

文件：`<dataDir>/wiki-sync.json`

```ts
export interface WikiSyncChapterRecord {
  chapterKey: string
  chapterIndex: number
  chapterTitle: string
  contentHash: string
  paths: string[]          // 相对 projectRoot 的 posix 路径
  status: 'exported' | 'error'
  error?: string
  exportedAt: string
}

export interface WikiSyncBookRecord {
  bookId: string
  bookTitle: string
  projectRoot: string
  exportedAt: string
  chapters: Record<string, WikiSyncChapterRecord>
}

export interface WikiSyncFile {
  schemaVersion: 1
  projectRoot: string
  books: Record<string, WikiSyncBookRecord>
}
```

- 读：文件不存在 → 空账本；JSON 解析失败 → 备份 `wiki-sync.corrupt-<epoch>.bak`，返回空账本 + `warning`；`schemaVersion > 1` → 只读报错，不覆盖。
- 写：模块级串行 Promise 链 + `atomicWriteFile(file, json, 'utf-8', { backup:true, uniqueTmp:true })`。
- 状态不落盘推导：面板用 `chapterHash` 与账本 `contentHash` 比较得出 `notExported/exported/stale/error`；章节 hash 覆盖标题（`hashSentences([title, ...sentences])`）。
- 账本 `projectRoot` 与当前设置不同 → 该书全部按 `notExported` 处理（换项目后无需 force）。
- hash 相同但账本 `paths` 与当前拆分路径集合不一致 → `stale`，并返回 `leftoverPaths` 供 UI 提示残留旧分包（不删除）。

### 2.3 导出文件

路径：

```
<projectRoot>/raw/sources/ting-ear/books/<bookId>/ch-<index>-<startIndex>-<sentenceCount>[-p<part>].md
```

- `<index>` 为章序号，`startIndex/sentenceCount` 来自 `BookData.chapters`；三者在书内唯一，天然防碰撞。
- `part` 从 1 开始，仅当拆分时出现；`partCount` 写 frontmatter。
- `bookId` 若匹配 `^[A-Za-z0-9._-]+$` 直接用作目录名；否则用 `b-<hashSentences([bookId])>` 兜底（确定性映射，避免旧书/异常 id 被拒）。所有目标路径 `resolve` 后必须 `startsWith(exportRootResolved + sep)`，防路径穿越。

frontmatter（YAML）：

```yaml
---
schemaVersion: 1
generatedBy: ting-ear
tingEar: true
bookId: "..."
bookTitle: "..."
bookAuthor: "..."
chapterKey: "12:340:56"
chapterIndex: 12
chapterTitle: "..."
sentenceStart: 340
sentenceCount: 56
contentHash: "a1b2c3..."
part: 1
partCount: 2
exportedAt: "2026-11-20T10:00:00.000Z"
appVersion: "1.0.0"
---
```

- 所有字符串值统一走 `yamlString()`：双引号包裹 + 转义 `\` 与 `"`，避免标题冒号/引号破坏 YAML。
- 正文：句子按 `\n` 连接（与阅读/向量口径一致），章标题作为一级标题放在 frontmatter 后。
- 拆分：按句累加字符，超过 `chapterChunkChars` 就在该句**之前**断开；单句超限不拆，整句保留并在结果中给 `oversize` 警告。

## 3. IPC 契约

`src/global.d.ts` 的 `Api` 新增（preload / global.d.ts / handler 三方同名同参）：

```ts
wikiTest: (override?: { projectRoot?: string; apiBase?: string; apiToken?: string }) => Promise<WikiTestResult>
wikiSelectProjectRoot: () => Promise<{ success: boolean; path?: string; error?: string }>
wikiPreviewExport: (bookId: string) => Promise<WikiExportPreview | WikiOpError>
wikiExportBook: (request: { bookId: string; chapterKeys?: string[]; force?: boolean }) => Promise<WikiExportResult>
wikiCancelExport: (bookId: string) => Promise<{ ok: boolean }>
wikiGetSync: (bookId?: string) => Promise<WikiSyncSnapshot | WikiOpError>
onWikiExportProgress: (cb: (p: WikiExportProgress) => void) => () => void
```

通道名：`wiki:test`、`wiki:selectProjectRoot`、`wiki:previewExport`、`wiki:exportBook`、`wiki:cancelExport`、`wiki:getSync`、事件 `wiki:export-progress`。

返回类型（放 `global.d.ts`，主进程反向 import）：

```ts
export type WikiErrorCode =
  | 'notRunning' | 'timeout' | 'badBaseUrl' | 'apiDisabled'
  | 'tokenMissing' | 'tokenInvalid' | 'pathInvalid' | 'httpError'
  | 'noBook' | 'invalidBookId' | 'notConfigured' | 'disabled' | 'busy'

export interface WikiOpError { ok: false; code: WikiErrorCode; error: string; hint?: string }

export type WikiTestResult =
  | { ok: true; version?: string; authConfigured: boolean; allowUnauthenticated: boolean;
      projectMatch: 'matched' | 'pathNotRegistered' | 'noProjects'; matchedProjectId?: string;
      warnings: string[] }
  | WikiOpError

export interface WikiExportPreview {
  ok: true
  bookId: string; bookTitle: string; totalChars: number; estimatedTokens: number
  chapters: Array<{
    chapterKey: string; chapterIndex: number; chapterTitle: string
    sentenceCount: number; chars: number; parts: number
    status: 'notExported' | 'exported' | 'stale' | 'error'
    contentHash: string; defaultSelected: boolean; excludeReason?: 'reference' | 'empty'
  }>
  alreadyExported: number; stale: number
}

export interface WikiExportResult {
  ok: true
  bookId: string
  status: 'done' | 'partial' | 'cancelled'
  exported: number; skipped: number; failed: number; oversized: number
  chapters: Array<{ chapterKey: string; chapterTitle: string; status: 'exported' | 'skipped' | 'failed'; error?: string }>
  wikiRunning: boolean
}
```

`wikiTest` 允许传表单里的临时值（未保存也能测）；不传则用已保存设置。token 只在主进程内存与请求头中出现。

事件负载：`{ bookId, done, total, chapterKey, chapterTitle, phase: 'writing' | 'skipped' | 'failed' }`。

## 4. 关键实现

### 4.1 WikiBridge

- `fetch`（Electron 28 / Node 18 内置） + `AbortController` 5s 超时；`redirect:'error'`。
- 先校验 `apiBase`：`new URL` 成功、protocol `http:`、hostname ∈ `127.0.0.1 | localhost | ::1`。
- `/health` 不走 token；`/projects` 带 `Authorization: Bearer`。
- 错误映射按 PRD 表；`body.error` 截断 200 字并脱敏（若包含 token 则替换为 `***`），绝不打完整请求头。
- 不自动重试；429/503 只回报，交由用户再点。

### 4.2 WikiExportService

- `preview(bookId)`：读账本后调用 `buildWikiExportPreview(book, syncBook, chunkChars, projectRoot)`（纯计算），返回章节状态与默认勾选。
  - `defaultSelected = status !== 'exported' && !excludeReason`；`stale` 默认选中。
  - 参考文献/索引/附录判定用标题正则：`/^(参考文献|引用文献|索引|附录|后记|致谢)/`，仅影响默认勾选，用户可手动选。
- `exportBook(request)`：
  1. `getBookTaskService()?.load(bookId)`；不存在 → `noBook`。
  2. 计算目标章（默认全部未导出的章，显式传 `chapterKeys` 则用传入集合）。
  3. 逐章串行：取句 → hash → 与账本比较（相同且非 force → skipped）→ 拆分 → 逐 part 原子写 → 更新账本（每章写一次，失败也写 `error`）。
  4. 每个 bookId 同一时刻只允许一个任务；重复调用返回 `busy`。`cancel(bookId)` 置标记，当前章写完后停止。
  5. 导出结束后 `WikiBridge.test()` 只探测 `/health`（无鉴权、不计成本）判断 `wikiRunning`，仅用于提示，不阻塞结果。
- 导出成功但 Wiki 未启动：账本照记 `exported`，结果 `wikiRunning=false`，UI 提示「文件已写出，打开 Wiki 后在活动页查看」。

### 4.3 WikiSyncStore

- `load(projectRoot)` 返回 `{ file, warning? }`；损坏/未来版本按 §2.2 处理。
- `update(projectRoot, mutator)` 进入串行队列：load → mutate → atomic write → 返回新快照。
- 导出与面板刷新共用同一实例；`getSyncSnapshot()` 供设置页表格使用。

### 4.4 渲染层

- `catalog.ts` 新增：

  ```ts
  { id:'wiki', label:'Wiki', icon: BookOpen, group:'smart',
    keywords:['wiki','知识库','LLM Wiki','导出'],
    anchors:[{id:'wiki-connection',label:'连接',keywords:['连接','token','端口','测试']},
             {id:'wiki-export',label:'导出',keywords:['导出','章节','同步']}] }
  ```

  `types.ts` 的 `SettingsPageId` 加 `'wiki'`；`SettingsModal.tsx` 挂载 `WikiSettingsPage`。
- `WikiSettingsPage`：
  - 连接区用本地草稿 state，点「保存」才 `saveSettings`；点「测试连接」把草稿传给 `wikiTest`。
  - 测试结果按 code 展示原因 + 下一步；成功展示版本、项目匹配状态、警告。
  - 导出管理表数据来自 `wikiGetSync()` + 书架摘要；行内「导出」打开 `WikiExportDialog`。
- `WikiExportDialog`：打开时 `wikiPreviewExport`；章节列表用 checkbox；底部显示字符/token 估算与已选章数；确认后 `wikiExportBook`，订阅 `onWikiExportProgress`；完成展示汇总与失败原因。
- 书架右键菜单：在「导出书签」附近加「导出到 Wiki…」，显示条件为 `useSettingsStore(s => s.settings.wiki?.enabled)`（`BookShelf` 直接订阅现有 settingsStore）；未配置时点击打开设置 Wiki 页——需给 `BookShelf` 新增 `onOpenWikiSettings` prop，由 `App.tsx` 传入 `setSettingsInitialPage('wiki') + setSettingsOpen(true)`。
- 导出对话框挂载在 `BookShelf` 内（与现有 `RangeSelector` 同级模式），`useShelfBookOps` 只负责触发 `setWikiExportBook(book)`。

## 5. 状态机与并发

```
notExported --export--> exported
exported   --正文hash变--> stale --export--> exported
notExported/exported/stale --失败--> error --重试--> exporting --> exported
exported   --账本 projectRoot 变--> 项目已切换（展示态）
```

- 只写 `raw/sources/ting-ear/**`；不做删除。
- 同一 bookId 单任务；不同书可各自触发（全局写账本仍串行）。
- 取消标记按 bookId 存于服务内存；进程重启后自然清空。

## 6. 实现顺序（每刀独立 commit、门禁绿）

1. **契约与设置**：`global.d.ts` 类型 + `settings-service` 默认值 + catalog/types/SettingsModal 空页骨架 + preload 占位方法。
   `feat(wiki): 增加 Wiki 设置契约与入口`
2. **连接与测试**：`wiki-bridge.ts` + `wikiHandlers` 的 `test/selectProjectRoot` + 设置页连接区。
   `feat(wiki): 支持配置并测试 LLM Wiki 连接`
3. **导出内核**：`wiki-export.ts` 纯函数 + `wiki-sync-store.ts` + 对应单测（不起网络）。
   `feat(wiki): 实现按章导出构建与同步账本`
4. **预览与导出 UI**：`preview/export/cancel/getSync` IPC + 导出对话框 + 设置页表格 + 书架入口 + 进度事件。
   `feat(wiki): 支持书架按章导出书源到 Wiki`

第 3 刀先落纯函数与账本，能把回归风险锁在无 UI 层；第 4 刀只做接线。

## 7. 验证

### 自动

- `tests/wikiExport.test.ts`：文件名映射（含冒号 chapterKey）、YAML 转义、按句拆包、单句超限、hash 稳定、预览默认勾选与计数、参考文献排除。
- `tests/wikiBridge.test.ts`：注入假 `fetch`，覆盖 health 正常、401、enabled=false、连接拒绝、超时、非 loopback 拒绝、项目路径匹配归一化。
- `tests/wikiSyncStore.test.ts`：临时目录下原子写、损坏备份、未来 schema 只读、串行写。
- `tests/wikiExportService.test.ts`：临时目录服务层端到端——换项目后无需 force 写出、force 重写、标题变化重导、分包残留标记。
- 门禁：`npm run typecheck` / `npm run lint` / `npm test` / `npm run build`。

### 手动（开发版，真实 Wiki）

1. 启动 `D:\game11\LLM Wiki\llm-wiki.exe`，在 Wiki 设置里确认 API 已启用并有 token。
2. 听伴设置 → Wiki：选项目根目录，填 `http://127.0.0.1:19828` 与 token，测试连接 → 应显示版本与项目匹配。
3. 关掉 Wiki 再测 → 显示「未启动」；改错 token → 「Token 无效」；选非项目目录 → 「路径无效」。
4. 书架右键一本书 → 导出到 Wiki：预览章数与字符量，确认导出；检查 `raw/sources/ting-ear/books/<bookId>/` 文件与 frontmatter。
5. 去 Wiki「活动」确认 ingest 正常；不改正文再次导出应全跳过。
6. 关闭 Wiki 再导出一次 → 文件仍写出，提示「Wiki 未启动」。
7. 取消一次导出 → 已写章节保留，账本一致。

## 8. 待确认 / 依赖

- [ ] `chapterChunkChars` 默认 12000 是否合适，需 Spike 后按实际 ingest 截断情况调整。
- [ ] Wiki 的 Source Watch 是否默认开启；若用户关闭，本刀不做 rescan，只提示去「活动」或资料源手动导入。
- [ ] token 与现有 API Key 一样明文存 `settings.json`；导出设置包会包含它，沿用现有风险提示。
- [ ] 本书导出入口首刀只做「单本」；批量栏与整库批量留到下一刀。
