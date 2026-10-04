# perf-hotpath-batch1

## Goal

解决「整体卡顿」的第一批性能热点：1 个主进程秒级阻塞点 + 3 条渲染层高频重渲染链 + 3 个快赢项。不改变任何用户可见行为与 IPC 契约。

## Requirements

### P0 · 大纲查询全库同步读（主进程阻塞）

- `electron/services/ai/outline-input.ts` 的 `resolveCanonicalOutlineInput` 改用 `loadSingleBook(bookId)`，禁止 `loadAll().find(...)`（当前同步读全部 117 本 / 394MB）。
- `ai:outline:regenerate-all`（aiHandlers.ts:565）的 bookTotal 统计改用轻量 `loadShelf()`（chapterCount 字段），不再全量加载。
- 排查并消除其余 `loadAll()` 在请求热路径上的调用（fileHandlers.ts:316、outline-batch.ts:134）：批量生成如需遍历多本书，改为按需逐本 `loadSingleBook`，不得一次性全库进内存。
- `loadSingleBook` 内部对同一本书跑两次 `normalizeAndHealBook`（loadBookFile 一次 + merge 后一次）——去重为一次（保留 merge 后的最终校验语义）。

### P1 · AI 阅读每句全树重渲染

- `AiReaderView` 不再在包装层订阅 `currentSentenceIndex` 整树下传；正文高亮所需的句子索引由 `ContentCards`（或其内部）自订阅。
- AI 聊天面板子树（AiChatPanel / AiChatPanelContent / ChatMessages）加 `React.memo`，传入闭包用 `useCallback`/store 订阅稳定化，保证逐句推进时隐藏/静止的聊天子树不重渲染。

### P2 · 播放中 books[] 每 1.2s 换引用引发连锁重渲染

- BookShelf 可见卡片（BookGridCard / BookListRow）加 memo，比较器忽略 `timeMap` 等非展示字段；过滤+排序结果稳定化（进度字段更新不得导致 269 本全量重算可见列表）。
- ChatMessages 订阅 `s.books` 仅为书名映射——改为非响应式读取（getState/浅订阅），书名变化才重渲染。

### 快赢三件套

- `VoiceSelector` 的 `usePlayerStore()` 无 selector 全量订阅 → 改字段 selector（听书底栏不再每句重渲染）。
- nmem 状态轮询（AiChatPanel / AiGlobalChatView，默认 10s）在 `document.hidden` 时暂停，恢复可见时立即补一轮。
- （P0 已含 `loadSingleBook` 双重 heal 去重。）

## Acceptance Criteria

- [ ] `rg "loadAll\(\)" electron/` 仅剩非热路径合理调用（启动迁移/恢复类），请求热路径（outline get/generate/regenerate-all、批量大纲、fileHandlers 对账）全部单本/索引化。
- [ ] `ai:outline:get` 同章第二次调用（缓存命中路径）不再读任何其他书文件（可加临时日志验证后移除，或用代码路径论证）。
- [ ] AI 阅读模式逐句推进时，`AiChatPanel`（含隐藏状态）不因 `currentSentenceIndex` 变化重渲染（React DevTools highlight 或 console.count 验证）。
- [ ] 听书播放中，BookShelf 可见卡片不因 1.2s 进度防抖全量重渲染（进度条/百分比展示字段允许更新）。
- [ ] `npm run typecheck`、`npm run lint`、`npm test` 全绿。
- [ ] 亲测：AI 阅读打开大纲面板切章、边听边逛书架、逐句朗读推进，无肉眼可感卡顿；行为与改动前一致（大纲命中/生成、进度、聊天均正常）。

## Out of Scope（第二批，另行任务）

- 日志全量同步写改异步（log-service）
- TTS 适配器逐句同步 IO + base64 过 IPC
- BookPickerDialog 269 本无虚拟化
- 62MB 病态书（d26024e7）瘦身触发
- nmem 状态轮询频率本身的调整（只做 hidden 暂停）

## Risks / Rollback

- 大纲输入改单本读：`loadSingleBook` 与 `loadAll().find` 返回的书数据形态需一致（含 index 合并字段 + progress），注意 `applyProgress` 语义差异；有 outline 相关测试兜底（outlineIntegration/outlineIpc/outlineRepository）。
- ContentCards 自订阅：高亮/滚动定位逻辑集中在组件内，注意虚拟化窗口对 currentSentenceIndex 的消费点不遗漏；有 readerComponents 测试。
- 回滚：每个修复点独立成 commit，可单独 revert。
