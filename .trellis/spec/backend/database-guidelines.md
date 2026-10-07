# Local Persistence (not SQL)

> ting-ear **没有数据库**。状态落在用户数据目录的 JSON / 目录文件。
> 文件名保留 `database-guidelines.md` 以兼容 Trellis 默认索引；内容以本地持久化为准。

---

## 1. Scope / Trigger

改 books/settings/历史/书签/专辑/AI 历史/大纲缓存/ingest 状态/封面/缓存路径时读本规范。

## 2. Data directory

- 默认：`%APPDATA%/ting-ear/听伴/`（`app.getPath('userData') + '/听伴'`）
- 统一入口：`getDataDir()`（`fileHandlers.ts`）；禁止硬编码拆分路径
- `settings.json` 始终在默认 userData 侧解析（自定义数据目录时注意 settings 位置约定，见 `main.ts`）

## 3. File map

| 文件/目录 | 内容 |
|-----------|------|
| `library/index.json` | 书架轻量索引、书名/封面、章节/句数、内容指纹 |
| `library/books/<id>.json` | 单书正文、章节、editHistory、structure（独立于高频进度） |
| `progress.json` | 每书阅读进度与 timeMap；高频更新防抖落盘 |
| `books.json` | 旧版整库输入；首次加载迁移到分片布局后保留迁移标记与旧文件备份 |
| `settings.json` | 用户设置（含 `ai` 段） |
| `engines.json` | 自定义 TTS 引擎 |
| `ai-history.json` | 按书对话历史 |
| `bookmarks.json` / `history.json` / `albums.json` | 书签 / 收听历史 / 专辑 |
| `logs.json` | 运行日志（有上限裁剪） |
| `ingest-status.json` | 知识库 **整本**同步状态 |
| `outlines/<bookId>.json` | 大纲文件写入 v4，兼容读取 v3 及以上的合法 records；当前摘要产物 schema=3 |
| `covers/` | 封面 PNG |
| `cache/` | TTS 等缓存 |

## 4. Contracts

- **原子写**：先写同目录临时文件再 `rename` 替换目标（避免崩溃截断单书/索引/进度等文件）；重要数据保留备份。
- **整包校验**：保存 books 时若集合非法或 id 重复，整次拒绝，禁止部分写入
- **损坏策略**：`ai-history.json` 等已存在但结构损坏时抛中文错误，禁止静默过滤后覆盖
- **ingest**：一书一源整本上传；旧按章状态视为过期，下次整本重传
- **大纲**：按 `bookId + chapterKey + contentHash` 隔离；文件版本低于 3 或 records 损坏视为无缓存，禁止用 `version !== 4` 作废兼容文件。命中还需产物 `schemaVersion >= 3` 且状态为 generated/short_chapter。

### 2026-10-07 存储修复约束

- `saveLibrary` 保留未列书的索引/进度；完整非进度字段使用 persistenceFingerprint 判断写盘，旧索引按需补摘要；stub 不覆盖已有元信息/全文。真实读盘测试覆盖章名和 editHistory 删除。
- 数据目录设置仅保存下次启动目标；当前实际根不热切，旧 progress/history 缓存和待写任务继续写原根。UI 区分当前使用与下次启动使用。
- `bookContentFingerprint` 供内容同步判断，不足以判断全部非进度数据是否需要持久化。
- 正常 GUI 全文 load/save/patch/import/reprocess 和四个校对入口由 BookTaskService 线程队列处理；校对文件选择在主进程，选择完成后按同书队列读取最新主本，原子保存前的 external 记录是最新正文备份。同步 LibraryStorage 入口仅保留兼容/诊断用途。
- 完整主本 renderer 缓存最多 3 本，当前/待写本不可淘汰；目标同步逐本读取，不使用 loadAll 取目标全文。元信息 patch 不带正文，完整修改只发送目标本。
- progress 异步写的 revision 检查与最终 rename 必须同一 event-loop turn，旧异步 snapshot 不得覆盖新同步保存。worker receipt 合并最新索引/进度，不重放旧进度。
- Windows worker mutation 原子替换遇到 EPERM/EACCES/EBUSY，仅允许有界异步等待（25/75/150ms），不阻塞主进程、不重复内容变换。持续失败保留原文件/原因并传回，不删除目标绕过共享锁。

## 5. Validation & Error Matrix

| 条件 | 结果 |
|------|------|
| books 保存含非法书/重复 id | 整次失败 |
| ai-history 文件损坏 | 抛错，UI 显示重试，不伪装空历史 |
| outline 文件 version < 3 / records 非法 | 视为无缓存 |
| outline 文件 v3/v4 且合法 | 兼容读取；仍按 hash、产物 schema 和状态判断命中 |
| 清数据 `type=all` | 清空列明的 json + `covers`/`cache`/`outlines` |

## 6. Wrong vs Correct

#### Wrong

```typescript
writeFileSync(join(process.env.APPDATA!, 'library', 'books', `${book.id}.json`), JSON.stringify(book))
```

#### Correct

```typescript
const storage = new LibraryStorage(getDataDir)
storage.saveSingleBook(book) // 分片存储入口，书籍路径/索引/进度由 storage 负责
```

## 7. Tests

- 书本规范化 / 集合校验：`tests/bookData.test.ts`、`bookStore.test.ts`
- 大纲缓存：`outlineRepository` / `outlineIntegration`
- 整本 ingest：`ingestWholeBook.test.ts`
- AI 历史损坏传播：`aiHistory.test.ts`
