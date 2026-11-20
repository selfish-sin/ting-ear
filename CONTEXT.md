# 听伴 (TingEar) CONTEXT

> 最近核对：2026-11-20 | **联网工具结果保真（2026-09-25）**：`fitToolPayload` 保条数优先（单条预算与条数解耦，5 条不再丢成 4 条）+ 单条头 70%/尾 30% 分保（截断点吸附行/句边界 + 省略字数标记）+ 总预算 12000→20000 字符；`web_search` 工具路径接入 aux 引擎要点综合（3s 超时降级）；工具痕迹上限 4000→12000；`EvidencePanel` 联网/学术来源由「来自域名」胶囊改为 `[W1]` 编号列表 | **结构优化（2026-09-06）**：巨文件拆分——`ai-service` 1992→1461（纯函数区抽 `chat-prompt.ts`、工具痕迹工具抽 `tool-trace-utils.ts`，ai-service re-export 兼容旧导入）；`BookShelf` 1740→1045（~45 个 handler 按簇抽 6 个 hooks，见下）；`fileHandlers` 1405→1257（校对稿通道 4 个 IPC 抽 `proofreadHandlers.ts`）；`aiStore` 1370→1274（消息映射纯函数抽 `aiMessageMapping.ts`） | **bundle 懒加载（2026-09-06）**：`SettingsModal`/`RangeSelector` 在 App.tsx 改 `React.lazy`+`Suspense fallback=null`；`main.tsx` 的 App 与三个辅助窗口（FloatingBall/Screenshot/Subtitle）全部 lazy——首屏主 chunk 1.21MB→880KB(-27%)，辅助窗口只拉自己 ~15KB 不再背 1.8MB 主包；设置子树单独成 277KB chunk 按需加载 | **技术债清理（2026-08-28）**：`AiSettingsPanel` 2141 行拆为薄壳+`settings/ai/` 四 section（`ModelsSection`/`ToolsSection`/`ChatSection`/`KbSection`+`shared`）；`BookShelf` 2094→1703 行（弹窗段抽 `bookshelf/BookShelfDialogs`）；lint 23 个 warning 清零（9 unused-vars 删除 + 14 exhaustive-deps，含两处真实 stale-closure 修复：TitleBar 设置实时生效、AiReaderView/SettingsPage 依赖补全） | **死代码清理（2026-08-28）**：零引用组件 `RetrievalCard`/`WebSourceTags` 删除；preload 收敛 22 个无消费 API 及对应 handler（`reparseBook`/`migrateAllChapters`/`bookmark:add|update|delete`/`ai:vec:search`/`ai:outline:update`/`ai:outline:legacy-generate`/`tts:getVoices`/`subtitle:toggle`/`ocr:getScreenshotMeta`/`background:list` 等，契约三方 preload↔global.d.ts↔handler 同步删；`subtitle:styleChanged` 死事件一并移除） | 体验优化：全书大纲任务的 3 处 `window.alert` 改为非阻塞 Toast（`AiReaderView` 新增可选 `showToast` 属性，App 传入）；AI 未配置横幅（`AiChatPanelContent` 的 `!isConfigured` 分支）新增「去设置」按钮（`onOpenSettings` 由 App → `AiReaderView`/`AiGlobalChatView` 透传） | AI 对话**全库模式**（侧栏「对话」Tab 独立页 `AiGlobalChatView`：无书上下文 scope=global、历史桶哨兵 `__global__`、nmem 全局‖本地全库 RRF 检索、引用可跳书；全库措辞去书化——桶标签 `bookTitle` 不冒充书名；UI 已优化：限宽居中列 + 全库空态/示例问题 + 挂载聚焦 + ⋯菜单去书内知识库行） | AI 对话**全书/本章模式**：新建对话弹确认框（单选全书/本章，默认本章，`NewConversationScopeDialog`）+ 头部超小范围标识键 + 全书会话 `scope:'book'` 首等（不随切章顶掉；`ensureActiveConversation` 不再把 single book 会话迁移成章会话）+ 主进程 `buildPromptMessages` 新增 **bookOutline 大纲层**（读 `outlines/<bookId>.json` 全部 schema=3 summary 按章序拼接，预算 12000 字按章序截断，预算守卫丢弃顺序 全文→大纲层→web→读者上下文；<50% 章有摘要时退化不发层，`ai:chat:done` 带 `bookOutlineDegraded`，侧栏小字提示）+ 整本检索照旧（search_book 不带 chapter_only）；历史列表「旧 ·」前缀删除、book 会话并列展示带「全书」小标 | AI 回答**重新生成保留历史版本**（`AiAnswerVersion`：重新生成/重试把旧回答连 sources/steps 归档进 `versions[]` 落盘，含失败/截断/停止版；回复框上 `<1> 2 3` 数字角标切换回看，`selectedVersionMap` 纯内存；复制/朗读随展示版本） | AI 阅读正文 **hover 静态化**（去句子 hover 背景/手型光标，点击定位保留） | AI 阅读顶栏全文搜索 + 版本下拉/记录删除 + 校对稿导入回滚修复与导出确认页 + 清洗格式页删除

## 一分钟速览

Windows Electron 应用：导入 EPUB/TXT/PDF/DOCX/MD/HTML/MOBI(需 Calibre)，默认 AI 阅读（结构化卡片 + 当前章大纲 + 书内问答），可切听书（逐句 TTS），另有朗读伴读转写台（录音→逐段转写→停录分析→音字对应/导出）。渲染层 React + TS + Zustand + Tailwind；主进程负责 IPC、解析、RAG/大纲/整本 ingest、TTS 引擎。

## 文件索引

| 文件 | 核心内容 | 何时读 |
|---|---|---|
| `src/App.tsx` | 视图路由、`readerMode` 切换、沉浸开关、`AiPlaybackCapsule` / 完整底栏策略、autoResume；根布局=侧栏通顶 + 主区列（TitleBar + 视图）；`SettingsModal`/`RangeSelector` 为 `React.lazy`（Suspense fallback=null） | 改全局布局/模式入口/沉浸/启动恢复 |
| `src/components/SideNav.tsx` / `SideNavView.tsx` | 侧栏通顶全高（`w-52`/`w-14`）；`SideNav` 管展开/工具折叠持久化（localStorage），`SideNavView` 纯展示；含「对话」Tab（`currentView='chat'` → `AiGlobalChatView`） | 改侧栏 IA / 导航分组 / 展开收起 |
| `src/components/reader/AiPlaybackCapsule.tsx` | AI 阅读可拖拽播放胶囊；`shouldShowAiPlaybackCapsule` / `shouldShowFullPlaybackBar` | 改 AI 模式播放控件 |
| `src/components/PlayerView.tsx` | 听书模式选章、句子列表、顶栏工具；沉浸时顶栏上移 | 改听书正文 UI |
| `src/components/BookShelf.tsx` | 书架编排：状态/过滤排序/右键菜单定义/JSX；操作逻辑全在 `bookshelf/useShelf*` hooks | 改书架流程 |
| `src/components/bookshelf/*` | 缩放常量、网格/列表卡、继续阅读、批量栏、`BookShelfDialogs`（全部浮层纯展示）；**操作 hooks**：`useShelfCovers`（协议封面+懒生成+上传/重生）、`useShelfImport`（选文件+拖拽+串行批量导入）、`useShelfAlbumOps`（专辑 CRUD+编辑弹窗状态）、`useShelfBookOps`（单书改名/删除/导出/到对话询问，含 `requestDelete` 供批量复用）、`useShelfBatchOps`（批量删除/重洗/同步/导出/专辑）、`useShelfProofread`（校对稿导出确认+导入预览状态） | 改书架卡片/浮层 UI/操作 |
| `src/components/SettingsModal.tsx` | 设置壳：左导航 7 页 + 搜索，`h-[85vh] max-w-5xl`，`panel-surface` | 改设置入口/导航 |
| `src/components/settings/catalog.ts` | 导航分组、搜索词、锚点 | 改设置分组或搜索 |
| `src/components/settings/primitives.tsx` | 统一分组/行/开关/滑条 | 改设置控件皮肤 |
| `src/components/settings/*` | Appearance/Models（对话引擎+可多台嵌入〔远程 API / 本地 GGUF 模式〕+朗读卡片）/Chat/Tools/Kb/System + Background/TTS/Ai/Kb 分面板 | 改各设置页 |
| `src/components/ui/ContextMenu.tsx` | Portal 右键菜单（视口钳制、键盘、焦点恢复） | 改任何右键/溢出菜单 |
| `src/components/ui/*` | 共享零件：**`Button`（唯一按钮实现，cva 变体 primary/secondary/outline/ghost/danger/link × xs/sm/md/lg/field，另有 `buttonVariants()` 供非 button 元素）**、`ConfirmDialog`（遮罩+Esc+Tab 焦点锁+危险/勾选）、`EmptyState`、`PageToolbar`、`SegmentedControl`（选中实心主色白字）、`AppSelect`（上下键+Enter）、`Switch`、`AnchoredDropdown`、`ScaleSlider`（书架 / AI 阅读共用「− / 滑条 / +」缩放零件）；键盘循环在 `utils/uiKeyboard.ts` | 改任何共享 UI 零件 |
| `src/components/ui/ShortcutHelpDialog.tsx` | 快捷键帮助面板（应用内 `APP_SHORTCUTS` + 全局当前设置加速器；TitleBar 键盘按钮 / `?` 唤起，Esc/遮罩关 + Tab 焦点锁） | 改快捷键帮助 |
| `src/components/reader/AiReaderView.tsx` | AI 阅读三栏；大纲面板、连续正文、AI 侧栏、顶栏搜索（Ctrl+F）；顶栏 Sparkles=AI 章节名（一键全书，形态过滤见 `chapter-title-kinds` spec）；旧书伪结构 | 改 AI 阅读布局/生命周期/搜索跳转 |
| `src/components/reader/ContentCards.tsx` / `ContentCard.tsx` | 章节标题去重、正文右键、连续排版、当前句/raw 高亮；**JS 虚拟列表**（`offsetHeight` 测块高 + 垫片），测量 effect 依赖含 `zoom` | 改正文/高亮/滚动 |
| `src/utils/readerZoom.ts` / `src/hooks/useReaderZoom.ts` | **AI 阅读页自由缩放单点**：倍率常量/clamp/step/字号/格式化/localStorage 读写 + 状态 hook（Ctrl+滚轮/快捷键/持久化/隐藏页可见性判断）；舞台 `style.fontSize` 是唯一缩放入口 | 改 AI 阅读缩放 |
| `src/components/reader/ChapterOutlinePanel.tsx` | **唯一挂载**的当前章大纲 UI（Brief 渲染/升级/重试/改名）；关系纵览 tab 已删 | 改大纲面板 |
| `src/components/reader/ChapterOutline.tsx` / `SectionNav.tsx` | **已删除**（曾未挂载） | — |
| `src/components/reader/ModeSwitch.tsx` / `ReaderHeader.tsx` | AI 阅读/听书切换；阅读页顶栏 | 改模式控件/页头 |
| `src/components/ai/SelectionPopup.tsx` / `src/stores/bookmarkStore.ts` | 选区浮层（复制/引用/问 AI/朗读/从此播/搜索/**存为笔记**）；`addNote` ≠ `addBookmark`：不做句级去重、按 (bookId,sentenceIndex,quote) 幂等、写盘失败回滚乐观更新；`Bookmark` 增 `kind/quote/chapterKey`（句子索引漂移时的定位线索） | 改选区交互或笔记 |
| `src/components/reader/ChapterEntitiesPanel.tsx` / `src/utils/atlasView.ts` / `src/stores/atlasStore.ts` | **索引的渲染层**：`entitiesForChapter`（本章实体 + 防剧透：首现章 ≤ 当前章）、`expandSearchTerms`（Ctrl+F 别名扩展，「老张」搜到「张三」）、`atlasKindLabel`；面板挂 `ChapterOutlinePanel` 的 `extra` 插槽（不新开侧栏）；`atlas:*` 一律经 `atlasStore` | 改索引 UI / 别名搜索 |
| `src/components/ai/*` | `SourceLists`（**来源列表渲染单点**：`WebSourceList`/`BookSourceList`/`isAcademicWebSourceRef`，被 `ToolTraceCard` 与 `EvidencePanel` 共用）；`ToolTraceCard`（工具卡：展开=参数键值行 + 按工具类型的命中列表，不渲染裸 JSON）；侧栏、消息、引用、选区、检索、nmem 横幅、`KnowledgeBaseButton`；`WebCitationPopover` 点开 [W]/[A]；`ChatInput`+`CapabilityMenu` 输入卡（工具收纳/高度钳制；`variant:'book'|'global'` 全库时能力菜单第一行「全库检索」）；`TurnNav` 对话内多问跳转导航（已接线，滚动高亮当前问）；`NewConversationScopeDialog`（新建对话全书/本章确认框）；`ConversationHistory`（顶栏历史列表，book 会话并列+「全书」小标；`variant` 全库时隐藏分段控件；旧 `ConversationNav` 已物理删除，勿再找）；`AiGlobalChatView`（**全库对话独立页**，复用 AiChatPanelContent standalone：卸载恢复书桶、nmem 轮询、引用跳书、内容限宽居中 `max-w-3xl` + aside `flex-1` 撑满主区高、挂载聚焦输入框、⋯菜单无书内知识库行）；`ChatMessages` 空态/示例问题按 `variant` 分流（global 用 `GLOBAL_STARTER_PROMPTS`） | 改 AI 对话交互 |
| `src/utils/aiCitations.ts` / `src/utils/aiTurnSteps.ts` | 统一 [N]/[W]/[A] 链接；时间线 hydrate/合并 | 改引用或思考链 |
| `src/utils/openExternalUrl.ts` | 渲染层统一外链打开（仅放行 http(s)→`window.open`→主进程 `safeOpenExternal`） | 改外链打开行为 |
| `electron/services/ai/turn-timeline.ts` | 主进程按发生顺序攒思考/工具/正文 | 改 agent 流式时间线 |
| `src/components/settings/AiSettingsPanel.tsx` / `src/components/settings/ai/*` / `src/aiSettings.ts` | AI 表单已按页拆：`AiSettingsPanel` 是路由薄壳（section prop 分发），`ai/ModelsSection`（引擎+任务分配+嵌入）/`ai/ToolsSection`（MCP+网页/论文）/`ai/ChatSection`（工具模式+检索参数+提示词）/`ai/KbSection`（书内检索+NMEM）/`ai/shared`（卡片样式+引擎命名+状态小字）；默认值与深合并/路由正则仍走 `src/aiSettings.ts`；嵌入区块顶部「当前嵌入模型」选择器（`taskAssignment.embedding`）+ 每卡「设为当前」，编辑卡支持远程 API / 本地模型两种模式（`local`/`modelPath` 字段），本地「测试连接」走 `aiEmbedTest`；任务分配两格（对话 `taskAssignment.chat` / **辅助任务** `taskAssignment.aux`，默认 `'auto'` 跟随对话引擎；大纲生成、AI 章节名、推荐追问、标题精修、网页综合**统一走 aux**，已无独立 outline 分配，遗留 `taskAssignment.outline` 在深合并时按白名单丢弃）；对话页「标题自动精修」开关（`chat.titlePolish`，走 aux 引擎） | 改 AI 配置或 prompt |
| `src/hooks/useTTS.ts` | 书籍播放、ttsSkip、唯一 Audio、`speakRaw`/`stopRaw`、系统兜底 | 改 TTS 生命周期 |
| `src/utils/ttsAudio.ts` / `electron/services/tts-engines/audio-cache.ts` | MP3/WAV 字节优先、旧 base64 单次解码、异步缓存原子写与降级日志 | 改播放/朗读/试听音频或缓存 |
| `src/utils/audioOutput.ts` / `ttsSkip.ts` / `ttsSession.ts` / `contentHash.ts` / `uiReady.ts` | GainNode、跳过导航、raw 互斥、SHA-256 前 16 位、`waitForReaderReady` | 改音量/跳过/哈希/打开就绪 |
| `src/utils/importCancel.ts` | 渲染层导入取消状态（`activePath` + `batchCancelled`，桥接 `file:import-cancel`；LoadingOverlay 取消按钮 / 批量中断 / App info 提示共用） | 改导入取消交互 |
| `electron/services/ai/memory-*.ts` / `ipc/transcriptMemoryHandlers.ts` / `src/components/reader/TranscriptMemoryPanel.tsx` | 伴读认知记忆：`memory-store`（双层 JSON/原子写/单文件串行/损坏隔离/迁移预检）、`consolidation`（五动作+级联+目标快照校验）、`memory-injection`（预算/合并/失效注记）、`memory-ipc`（5 通道纯逻辑+作用域白名单）；面板=书级/跨书、状态分组、证据跳段与回听 | 改记忆存储/整合/注入/面板（约束见 `.trellis/spec/memory-layer.md`） |
| `src/utils/bookData.ts` | 分句/章节/structure 校验/pseudo 重建/PlayPref/`healBookLayoutForReading`/`normalizeAndHealBook`/`mapChaptersToNewSentences`（文本替换后按首句 20 字前缀匹配重建章节，比例兜底，供切除空格/导入校对稿复用）；`collectAiChapterTitleTargets`=AI 章节名目标收集单点（阅读页/书架共用） | 改文本数据或结构一致性 |
| `src/utils/tableBlock.ts` | 正文表格单点定义（`normalizeTableRows`/`toTableBlockFields`/`readTableBlock`）：`meta.table` JSON；`colspan/rowspan` 展开成矩形网格并留 `merges` 锚点；`<caption>` 进 `text` 首行；300 行/16 列/500 字上限 + `truncated` 标记 | 改表格解析/渲染或调上限 |
| `src/stores/playerStore.ts` / `bookStore.ts` / `settingsStore.ts` / `aiStore.ts` / `aiMessageMapping.ts` | 播放（`prepareForBook`）、书籍（`enterPlayerSession`）、`readerMode`、AI 流状态（32ms chunk 合并、收尾冲刷）；`bookStore` 含 `renameChaptersBatch`（AI 章节名批量落库：customTitle 语义+structure 同步，一次 persist）；`aiStore` 含 `GLOBAL_CHAT_BOOK_ID='__global__'` 全库历史桶与 `initialize(bookId,bookTitle,chapter?,scope?)` 三态 scope；`aiMessageMapping`=消息↔历史纯映射（`toHistoryMessages`/`toChatMessage`/`appendChunkPart` 等） | 改状态默认值 |
| `src/utils/fullBookCache.ts` / `bookPatches.ts` | 全文主本缓存上限 3、stub 保留句章计数；共享书名/章节名/版本删除规则 | 改缓存淘汰或元信息 patch |
| `scripts/verify-performance.cjs` | 独立临时副本的 Electron 端到端/长任务/校对版本/播放/流式验证，本地协议 fixture | 改性能路径后做真实运行复核 |
| `scripts/sync-dev-data.mjs` | **已停用**（两版完全分离后带防误跑保护；见 `.trellis/spec/two-editions.md`） | 不要运行；确认两版数据不互通时 |
| `src/cleanRules.ts` / `src/shortcuts.ts` | 默认清洗规则；快捷键定义 | 改规则或键位 |
| `src/backgroundPresets.ts` / `src/panelSurface.ts` / `src/components/AppBackground.tsx` | 底图预设；组件不透明度+毛玻璃；根层=纯色+图（`useIsDark` 在 `src/hooks/useIsDark.ts`） | 改背景三层 |
| `src/utils/extractImageColor.ts` | 从底图取样；底层色 resolve | 改底层纯色 |
| `src/components/settings/BackgroundSettingsPanel.tsx` | 背景 Tab 4 段：①底图（无背景/预设/上传+模糊+压暗）②底层色 ③组件浓度+毛玻璃 ④正文浓度 | 改背景设置 UI |
| `src/styles/globals.css` | 入口：`@import` 下面两个子样式 + Base（**语义色唯一真理源** `--app-bg/surface/surface-raised/surface-muted/fg/fg-muted/fg-subtle/line/line-strong/inverse/inverse-fg`，浅色在 `:root`、暗色在 `html.dark` 各定义一次）+ 动效变量（`--dur-fast/base/slow`、`--ease-out`）+ 滚动条 + 阅读排版 + keyframes；主题色固定太古蓝 | 改颜色 token / 动效 / 正文排版 |
| `src/styles/ui-components.css` | `@layer components` 组件语义类：app-panel / app-divider / icon-btn / nav-item / chip / ctrl-group / field-input / btn-primary / btn-secondary / book-card / ai-markdown / reader-table / katex | 改高频公共类 |
| `src/styles/panel-surface.css` | `data-panel-on` 背景叠层与毛玻璃（fx 仅 `plain\|frost`），靠 `!important` 覆盖组件底色，最后加载 | 改背景叠层样式 |
| `electron/main.ts` / `preload.ts` | 启动、托盘、`window.api` | 改主进程或桥接 |
| `electron/ipc/aiHandlers.ts` | `ai:chat/*`（含 `ai:chat:suggestions:regenerate` 换一批）、`ai:nmem:*`、`ai:outline:*`、`ai:chapter-title:generate`（AI 章节名，服务在 `chapter-title.ts`）、`ai:embed:test`；`localIngestRunning` 模块级导出供 kbHandlers 共享；全库检索依赖 `retrieveGlobal`（`globalRetrieve` closure：nmemEnabled/embedReady/embedText/getDataDir/expectedModel 装配）在此接线 | 改 AI/大纲 IPC |
| `electron/ipc/fileHandlers.ts` / `proofreadHandlers.ts` | 导入/导出、JSON 读写、`file:import-cancel`（导入可取消：按 filePath 归一 `cancelled` 结果，worker 检查点抛「导入已取消」+ MOBI Calibre `AbortController` kill 子进程，finally 双重清标志）、`getDataDir`（自动 ingest 已移除，同步走手动入口）、`file:show-in-folder`（书架右键「在文件夹中打开」，文件缺失回退打开所在文件夹）、`book:reprocess`（「切除空格」：用户规则重洗 + 重建 structure/contentHash，`structureMeta.sourceFormat='reprocessed'`）、`text:enhancedClean`（快速文本「工整化」与应用清洗规则共用入口）；**校对通道已拆 `proofreadHandlers.ts`**（`registerProofreadHandlers({ libraryStorage, bookTasks, logService })`）：`file:exportProofreadPreview`/`file:exportProofread`/`file:proofreadPreview`/`file:importProofread`（**外部 Agent 校对通道**：导出前确认页=`exportProofreadPreview` 读句数/字符数/抽样（不落盘）；导出=当前文本为每句一行 TXT；预览=选文件→剥标记+分句→统计/抽样不落盘；导入=剥标记（外部 MD 的 `<a id>` 锚点等）→同一套分句重切、首句匹配重建章节、导入前文本备份为 `external` 版本记录、重建伪 structure，进度按 clamp 保留；import 可带预览确认的 filePath） | 改导入/持久化 |
| `electron/utils/proofreadText.ts` | `stripProofreadMarkup`（HTML 注释/全部标签/pandoc `{#id}`）、`diffSentenceStats`（句子多重集求交统计）——主进程纯函数 | 改校对稿剥标记或预览统计 |
| `electron/ipc/kbHandlers.ts` | **知识库手动同步**：`kb:reconcile`（远程对账）/`kb:overview`（本地即时总览，不打网络）/`kb:sync-books`（含 skipped 语义）/`remove-book/delete-sources/vec-ingest` + `kb:sync-progress` 事件 | 改知识库同步/对账入口 |
| `electron/services/ai/llm-caller.ts` / `ai-service.ts` / `chat-prompt.ts` / `tool-trace-utils.ts` / `suggestions-parser.ts` | SSE、错误分类、路由；`ai-service`=AiService 编排类（re-export 兼容旧导入）；`chat-prompt`=纯函数区（问题分类/force caps/`buildPromptMessages` 预算守卫/检索词）；`tool-trace-utils`=工具痕迹格式化与 sources 合并；RAG 编排（含 **scope=global 全库分支**：`prefetchEvidence` 走 `retrieveGlobal` 互斥于书内检索、工具池过滤 search_book、`buildRetrievalQuery`/建议追问对 global 去书化）、模型请求传输自动路由（proxy↔直连，见「当前状态与边界」）、智谱别名；推荐追问健壮解析（`parseSuggestionList`：拆行/单行编号/问句切分/句读切分/前缀清理/去重）+ 兜底补位；`resolveEngine(settings, 'aux')` 取辅助任务引擎 | 改模型请求/检索编排 |
| `electron/services/ai/text-budget.ts` | **外部数据源统一预算单点**（纯模块，无依赖）：`RESULT_CHAR_LIMIT=20000`、`perItemBudget`（保条数优先）、`clipTextHeadTail`（头 70%/尾 30% + 行/句边界吸附 + 省略字数标记）、`fitToolPayload`（JSON 装配）；被 `tool-registry`/`mcp-host`/`chat-prompt` 共用 | 改截断/预算/新增外部数据源 |
| `src/searchProviders.ts` | **搜索源注册表单点**（纯数据，渲染层+主进程共用）：`SearchProviderId`（5 内置源 + 自定义渠道前缀 `custom:`）、`ChannelId`、`SearchProviderMeta`（额度/申请入口/顺序/插槽/徽标文案）、`CustomSearchChannel` + `normalizeCustomChannels`（白名单归一化，**URL 只放 http(s)**）、`resolveProviderOrder`（**顺序唯一出口**：内置源 defaultPriority + 用户 priority 覆盖 + 自定义渠道同表排序）、`orderedProviders`、`moveProvider`（上移/下移）、`providerAvailability`、`newCustomChannelId` | 加/改搜索源、调 auto 链顺序、自定义渠道 |
| `electron/services/search/chain.ts` | `runSearchChain`（串行回退、首个成功即停、逐源诊断）+ `attemptProvider`（单源执行，链与探测共用）+ `resolveAdapter`（内置源查表，`custom:` 前缀走通用适配器）+ `customChannels` 贯穿候选/配置/解析 | 改回退链行为/诊断字段 |
| `electron/services/search/health.ts` | 每源健康状态机：11 状态 + TTL 熔断（额度/鉴断永久、限流按 `Retry-After`、网络 5min、解析 10min）+ 半开；**进程内，重启即清**；`resetSearchHealth(id?)` 供设置页免重启清除熔断 | 改熔断时长/状态语义 |
| `electron/services/search/errors.ts` | `SearchChannelError`（kind/code/retryable/hint）、各源码表分类、`readHttpFailure`（大小写不敏感取头）、`maskKey`、`isAbortError` | 改错误分类/Key 打码 |
| `electron/services/search/providers/<id>.ts` | 源适配器四件套：`buildRequest`/`classifyError`/`parse`/`parseCreditsUsed`（+ 可选 `runWithRotation`）；`custom.ts`=**用户自定义渠道通用适配器**（`{query}`/`{maxResults}` 占位符 + 点路径取结果，`parseCustomResult` 带渠道定义）；`shared.ts` 有 `mapEntries`（容错解析 + 低信息量判定）与 `pickArrayFound`（多候选路径） | 加搜索源/改某源请求或解析 |
| `electron/services/search/probe.ts` / `config.ts` | `probeProvider`/`probeAllProviders`（不走回退链，防假绿灯；自定义渠道按定义现造 meta 复用同一探测）；`webSearchConfigs`/`webSearchCustomChannels`（配置桥，含旧字段懒迁移） | 改「测试连接」行为/配置读取 |
| `src/components/settings/ai/ProviderCards.tsx` | 搜索源卡片列表（**注册表驱动渲染**，零按源硬编码）；声明式插槽按 `meta.slot.settingKey` 动态读写（`engineSelect`/`modeSelect` 下拉 + `scrapeOption` 开关，**UI 不认识任何具体源**）；每卡「上移/下移」写 priority；含自定义渠道编辑器入口、导出/导入、健康看板 | 改搜索源设置 UI |
| `src/components/settings/ai/CustomChannelEditor.tsx` | **自定义渠道编辑器**：用户在设置页增/改/删自定义渠道（名称/地址/方法/Key/请求体模板/四个字段路径），支持测试连接；白名单字段，`{query}`/`{maxResults}` 占位 | 改自定义渠道 UI |
| `src/components/settings/ai/ProviderHealthPanel.tsx` | **渠道健康看板**：只读进程内熔断状态（不打网络）→ 每源状态徽标/上次时间/耗时/credits/跳过原因 + 「清除熔断」（全部/单源，免重启） | 改健康看板 |
| `src/searchChannelBundle.ts` | **渠道配置导出/导入纯函数层**（渲染层+主进程共用）：`buildWebSearchChannelBundle`/`parseWebSearchChannels`，白名单校验（`kind` 标识 + version 上限 + 未知字段丢弃 + `customChannels` 归一化）；**导入只回传不落盘**，合并交渲染层 | 改渠道导出/导入 |
| `electron/services/ai/nmem-bridge.ts` | nmem health/search/ingest HTTP | 改知识库协议 |
| `electron/services/ai/local-ingest.ts` / `vector-store.ts` / `embedding-caller.ts` / `local-embedding.ts` / `src/vectorStatus.ts` / `src/cleanDraft.ts` | **本地向量知识库**：按章分块(≤800字+2句重叠+章名拼进 embedding)→OpenAI 兼容 embedding（`settings.local` 时路由到 node-llama-cpp 进程内 GGUF，否则 `/embeddings`）→`vectors/{bookId}.json`(base64 Float32，另存 `sourceFingerprint`/`totalChunks`/`skippedChunks`/`chunkVersion`)；检索=进程内缓存(mtime)+cosine+章节过滤+相对阈值；**状态判定单点**在 `src/vectorStatus.ts`（就绪/部分完成/正文已改/模型已换），`describeEmbeddingReadiness`（`src/aiSettings.ts`）是「能否建库」的唯一判定；`src/cleanDraft.ts` 是清洗规则跨页草稿单例 | 改本地索引/分块/检索/嵌入引擎/知识库状态或清洗草稿 |
| `electron/services/ai/global-retrieval.ts` | **全库检索**（`retrieveGlobal`）：nmem 全局（无 bookId filter，失败走 `onRetrievalError` 不拖垮本地）‖ 本地 `listVectorBookIds` 逐书 topK 平行 → `rrfFuse`（纯排名求和 k=60、去重 content 前 100 字、绝对分数永不参与）；source 标签 `[bookId=..][ch=..] 章名`，构造跨书 `AiSourceRef` | 改全库检索/融合策略 |
| `electron/services/ai/ingest-service.ts` / `ingest-scheduler.ts` / `kb-reconcile.ts` | **整本**一书一源同步、`ingest-status.json`、排队重试；`BookSyncState.fingerprint` 对账内容变更；`kb-reconcile.ts` 纯函数 `buildReconcileModel`（远程源↔书架↔向量元数据对账：ready/indexing/failed/missing/unknown + 重复计数 + 孤儿源）；scheduler 新增 `overview()`（本地即时层，不打网络）与 `syncBooksById` skipped 语义（hash 匹配 → `{ok:true, skipped:true}` 不发起上传）；`reconcile()` 末尾落盘 `kb-dashboard-cache.json`（看板 SWR），`loadReconcileCache()` 供打开 tab 先读盘秒现 | 改知识库导入/手动同步对账 |
| `electron/services/ai/outline-*.ts` | 生成规则、输入校验、FIFO 队列、v4 缓存（可读 v3～当前）；产物=纯文本内容简述（schema=3） | 改大纲流水线 |
| `electron/services/ai/atlas-*.ts` / `electron/ipc/atlasHandlers.ts` | **书籍索引（atlas）**：行式 DSL 解析（`atlas-types`：`P｜名｜别名｜定义`，单行坏只丢一行）、书级实体池归并（只按标准名/别名交叉，**不做子串**，防「张三」吞「张三丰」）、`atlas/<bookId>.json` 原子写（contentHash 变只清 `chapterStatus`，实体池保留）、key 级单飞队列、共现关系统计（不问模型）；IPC `atlas:get/generate/browse/cancel/delete` + `atlas:progress`，生成走 aux 引擎 | 改索引抽取/缓存/关系 |
| `electron/services/ai/ai-history.ts` / `ai-config.ts` | `ai-history.json`；主进程 AI 配置入口 | 改历史或配置读取 |
| `electron/ipc/ttsHandlers.ts` + `tts-engines/*` | 合成/引擎 CRUD；Edge/千问/HTTP；`edge-drm.ts`=Edge 握手鉴权令牌（改 Edge 协议先读它） | 改 TTS |
| `electron/services/asr-engines/*` + `electron/ipc/asrHandlers.ts` + `src/components/settings/AsrSettingsPanel.tsx` | **ASR 子系统镜像 TTS**：`adapter`（IASRAdapter/能力/端点）、`multipart`（手拼 body，不依赖 form-data）、`openai-compatible-adapter`（siliconflow/openai 共用，`/models` 探活）、`http-adapter`（字段/路径可配，405 视为可达）、`asr-engine-manager`（内置星辰+自定义 CRUD/导入导出/`local` 不可激活，配置 `asr-engines.json` 原子写）；IPC `asr:getEngines/getActiveEngine/setActiveEngine/transcribe/testEngine/add/update/delete/updateSortOrder/probe/import/export`；设置页「模型 → 语音识别」+音频保留三档 | 改语音识别引擎/设置 |
| `electron/services/transcript-service.ts` + `electron/ipc/transcriptHandlers.ts` | 转写会话持久化：`transcripts/<bookId>/<sessionId>.json` + `<sessionId>/audio/`；每会话串行队列、原子写+`.bak`、空段覆盖保护、`revision`；崩溃恢复只修**早于本进程启动**的 `running/transcribing`（`PROCESS_STARTED_AT`+mtime，防误改实时分析）；音频保留 keep/recent/none 只删音频；IPC `transcript:*`（会话/段/音频/分析/导出/`buildFindingBookmark` 只返 DTO 不写 bookmarks） | 改转写持久化/清理/导出 |
| `electron/services/transcript-analysis.ts` + `electron/utils/transcriptMarkdown.ts` | 停录分析遍：aux 引擎分批（40 段/批）+ 小结批，意图/校对/原文锚定（精确包含→bigram≥0.62）/发现；宽松 JSON 解析；`contentHash` 变化提示；进度事件带完整 session 快照；Markdown 导出纯函数 | 改分析质量/回填/导出格式 |
| `src/hooks/useRecorder.ts` / `src/utils/pcmCapture.ts` / `src/utils/vad.ts` / `chapterNavLog.ts` / `audioConvert.ts` | 单路 `getUserMedia` → **PCM 连续采集**（ScriptProcessor）→ 16k 单声道 WAV 分段：能量 VAD 默认静音 1s/最短语音 0.8s/单段上限 20s/噪声底自适应，起录前回捞 400ms pre-roll，段尾留 250ms 静音；环形缓冲/降采样/WAV 编码在 `pcmCapture.ts`；历史 webm 段仍可走 `audioConvert` 兜底；章节导航时间线供锚定 | 改录音/VAD/音频兼容 |
| `src/components/reader/TranscriptPanel.tsx` / `src/stores/transcriptStore.ts` | 右栏「转写台 \| 伴读记忆 \| 对话」tab；活动/历史会话分离；段音频回放及 URL 回收、失败段重转、历史导出/深挖/笔记；跨书 pendingEvidence 与递增聚焦 requestId。记忆 Tab 随设置实时显隐 | 改转写台 UI、历史回听与证据跳转 |
| `src/utils/transcriptEvidence.ts` | 口述证据对应来源章定位单点，章键优先、唯一章名兜底；拒绝跨书匹配及重名误定位，口述 quote 不作为书文句位 | 改记忆书文来源跳转 |
| `src/utils/transcriptText.ts` / `asrUploadQueue.ts` / `transcriptAskContext.ts` | **转写文本取值单点**：`resolveSegmentText`（人工稿 `editedText` → 清洗稿 `correctedText` → `rawText`）、`segmentHasText`/`isUserEdited`/`resolveSegmentTextSource`、`computeTranscriptInputSignature`（只算 id+原稿/人工稿，用于「转写已修改」判定）；**ASR 上传队列**（并发 2、退避重试 1 轮、429 冷却 8s、`drain` 含重试）；**提问材料组装**（口述 12000 字/记忆 4000 字、评论提问优先、尾部优先、回传省略数） | 改转写文本层级/上传重试/提问上下文 |
| [转写台全链路评审](.trellis/tasks/11-18-read-aloud-companion/change-backlog.md) / [伴读记忆 v3 独立评审](.trellis/tasks/11-20-11-20-transcript-memory-system/design-review-v3.md) / [Wiki 联动建议](.trellis/spec/wiki-companion-integration.md) | 转写收尾、历史回听、双出处；记忆 S1 前的风险；Wiki 分期和证据回链 | 续做朗读伴读、伴读记忆或 Wiki 联动前 |
| `electron/services/wiki/*` + `electron/ipc/wikiHandlers.ts` + `src/wikiSettings.ts` | **LLM Wiki 联动首刀**：`wiki-bridge`（health/鉴权/projects，只读 HTTP，loopback 校验与 `src/wikiSettings.ts` 共用）、`wiki-export`（纯函数：章 hash 含书名/作者/章名、整本按章边界打包、frontmatter、可读书名路径）、`wiki-export-service`（预览/串行导出/取消/force；换项目自动判未导出）、`wiki-sync-store`（`wiki-sync.json` 原子写+串行队列+损坏隔离）；设置页与导出对话框共用同一服务 | 改 Wiki 连接、导出规则、账本状态 |
| `src/components/settings/WikiSettingsPage.tsx` / `src/components/bookshelf/WikiExportDialog.tsx` | 设置第 8 页「Wiki」：连接区（目录/API/Token/单本书源文件上限，进阶设置折叠）+ 导出管理表（搜索/状态筛选/检查变化/重试失败/打开目录）；对话框=整本预览（无勾选）/项目名与完整路径/强制重写/进度取消/旧文件残留提示；Esc 只关最上层 | 改 Wiki 设置或导出 UI |
| `electron/services/parsers/*` | 各格式解析、`structureBuilder`、`textPreprocessor`、mobi→Calibre | 改导入解析/清洗 |
| `electron/services/library-storage.ts` | 分片索引/单书/进度、完整持久化摘要与 ingest 指纹分离、merge/stub 保护及 .bak | 改落盘/进度/兼容恢复 |
| `electron/services/book-import.ts` | 从 fileHandlers 提取的解析分发、导入结构整合、重处理章节映射；由 worker 调用，Calibre 转换留主进程 | 改导入/重处理 CPU 路径 |
| `electron/services/book-task-service.ts` / `book-operations.ts` / `book-proofread.ts` / `electron/workers/book-worker.ts` | 惰性 worker、同书任务队列、线程异常/退出、读盘治愈、定点 save/patch；校对导出/预览/导入同书事务；独立 bookWorker 构建产物 | 改后台书籍任务/校对/单书编辑 IPC/退出 drain |
| `electron/ipc/bookmarkHandlers.ts` + `electron/services/bookmark-file.ts` + `src/stores/bookmarkStore.ts` + `electron/services/data-migration.ts` + `data-maintenance.ts` + `src/dataScope.ts` | **持久化与数据目录单点**：`bookmark:save` 用 `{success,error}` 表达失败、store 失败回滚并抛错、`isBookmarkEntry` 只让非 note 参与书签切换；`dataScope` 列全部顶层 json/目录与清空方式、保留 `backgrounds/`；`data-migration` 包含关系+冲突预检+暂存就位；`data-maintenance` 回传 removed/failed | 改笔记/书签写入、数据迁移、删除全部范围、清缓存 |
| `electron/ipc/ocrHandlers.ts` + `ScreenshotOverlay.tsx` | RapidOCR 截区 | 改 OCR |
| `docs/performance-optimization-results-2026-10-07.md` | 四切片成果、真实 Electron 重开 675→87ms、残余首次渲染瓶颈与亲验入口 | 看优化结果/验收/后续性能方向 |
| `docs/quality-performance-audit-2026-10-07.md` | 真实数据副本性能基准、存储缺陷复现、分阶段优化建议（A–C 已实施，待串联验收） | 改性能、存储判定、数据目录切换前 |
| `.trellis/spec/two-editions.md` | 双版本目录清单 + 日常处理规范（单一真理源：两版路径、默认动作、红线、验收口径） | 涉及运行 / 打包 / 数据目录 / 两版验收时 |

## TTS 调用链

```text
useTTS.playSentence
 -> 内存 prefetchCache 命中? → base64
 -> 未命中 → window.api.ttsSynthesize(..., volume=1.0, engineId)
    -> EngineManager → Edge / Qwen / HttpAdapter
 -> base64 → 复用 Audio + GainNode（响度只在渲染层）
```

- `AudioContext({ latencyHint: 'playback' })` + `getReusableAudio()`：减颤音、避免重复建 MediaElementSource
- `PREFETCH_CONCURRENCY=2`；预取失败不影响当前句
- 在线失败：`playWithSystemTTS()` **临时**兜底，不改 `settings.ttsEngine`
- `EngineManager` **不**在 Edge/千问/HTTP 之间自动切换；查 `logs.json` 的 `source=TTS`
- **Edge TTS 自建 ws 客户端（2026-10-14 替换 `msedge-tts`）**：微软只认 **Sec-MS-GEC v2**（`<cs64>-<sha256>`）+ `Sec-MS-GEC-Version=2-143.0.3650.75` + `muid` Cookie，`msedge-tts@2.0.6` 只发 v1 → 握手稳定 `HTTP 403`，表现为「合成失败静默降级」。算法在 `tts-engines/edge-drm.ts`：载荷 SHA-256 是**非标准变体**（初态由前 7 字节 + 独立调度表派生），`node:crypto` 的 sha256 用不了，勿替换；ticks 必须 BigInt（浮点会错）。握手 403 时按响应 `Date` 头校正时钟偏差并重试一次。向量回归见 `tests/edgeDrm.test.ts`

## 文本清洗

已移除内置清洗 LLM（无 `electron/services/llm`、无 text-reviewer）。

```text
导入 / 手动清洗
 -> enhancedClean / preprocessText
 -> removeCJKSpaceGaps → mergeBrokenLines → collapseBlankLines
 → normalizePunctuation → 页码/页眉清理
 -> splitSentences（约 20 字最短可读）
```

历史 `llmConfigs` / `cleanPrompt` 读设置时丢弃。规则可可视化编辑；AI 生成规则仅支持「粘贴导入」。

**清洗格式独立页已删（2026-08-26 精简）**：`TextCleanerView`/`textCleanStore`/`EditHistoryDialog` 三个文件连同侧栏 Tab、书架右键「清洗格式」入口全部移除；页面专属后端无其他消费者，一并删除。`text:enhancedClean` IPC 保留——快速文本「工整化」与书架「切除空格」共用。清洗规则生效入口见下方「规则何时生效」。

**规则何时生效（settings → 清洗编辑的 cleanRules）**：① **新导入的书自动应用**（parsePipeline 里 `enhancedClean`，无需手动操作）；② **已入库的书不会自动重洗**——书架右键/批量栏「切除空格」`book:reprocess` 手动重跑（会重建 structure/contentHash，产生一条清洗记录可回退）；③ **快速文本「工整化」**只处理面板内文本。④ **改规则保存即生效**（主进程读 `settings.cleanRules`，无缓存无需刷新）；但已入库的书只有重新走②才按新规则重洗，否则继续用旧规则洗过的正文。

**外部 Agent 校对通道**（书架右键「导出/导入校对稿」）：**导出前有确认页**（`file:exportProofreadPreview` 读句数/字符数/前 30 句抽样，不落盘 → 弹窗展示 + **推荐 AI 提示词**（`src/utils/proofreadPrompt.ts` 的 `buildProofreadPrompt(书名)`，可一键复制，思路同《校对规范》：只修错不改内容、清理垃圾、不留标注、纯正文输出）→ 确认后才 `file:exportProofread` 弹保存框写每句一行 TXT）；导入前有**预览确认**（`file:proofreadPreview`：选文件 → `stripProofreadMarkup` 剥标记 → `splitSentences` 重切 → 返回 `diffSentenceStats` 统计 + 前 30 句抽样，不落盘；确认后才 `file:importProofread(bookId, filePath)` 真正导入）；导入=剥格式标记（**外部 Agent 的 .md 常带 `<a id="…">` 锚点**等，剥掉保留标签内文字）→ `mapChaptersToNewSentences` 重建章节 → **导入前文本备份为 `EditRecord.type='external'` 版本**（编辑历史可回退，白名单 `normalizeEditHistory` 已含 external；**同类型只留最新一条**——再次导入先清旧 external 再追加，与清洗/手动记录一致，不堆多条）→ 替换正文并**重建伪 structure**（渲染端读 `block.text`，旧 structure 会显示过期文本）→ 落盘。进度由 `normalizeBookData` clamp 保留；`structureMeta.sourceFormat='proofread'`。**坑（已修）**：版本/原始回看（`handleChapterConfirm` 的 recordId/usingOriginal 路径）正文换了但 structure 的 `block.text` 还是当前文本 → AI 阅读正文显示无变化（切版本「无效」）；现按展示句重建伪 structure（会话内生效不落盘），`canPersistChapters` 也收紧为「内容未变」才持久化。**坑（2026-08-26 已修，导入「没真替换」根因）**：普通打开书时 recordId 为空被 `usingOriginal = !recordId && originalSentences 存在` 当成「选原始版本」→ 永远显示 `originalSentences`（首次导入原文，导入校对稿后它不变）→ 且重开路径把它整库保存回写，**把导入的 6009 句覆盖回 7671 句**（磁盘证据：logs 有 `导入校对稿 7671→6009`，但书文件 mtime=重开时刻、structureMeta 回退 `pseudo-skeleton`、句首残留 `<a id>` 锚点）。修复：`usingOriginal` 只认显式 `'__original__'`（版本菜单「原始版本」项显式传 `'__original__'`）；`versionSentenceCount` 空选/`'__current__'`=当前正文句数（`validatePlayPref` 据此把导入前旧预选判失效，重开不再退回旧文本）；RangeSelector 当前正文与原文锚点不同（导入校对稿/重新处理/清洗）时新增「当前正文」版本项并默认选中；`book:reprocess`（清洗格式）补重建 structure + 更新 contentHash（此前只换 sentences/chapters，AI 阅读 block.text 仍是旧文本，outline 缓存按旧 hash 命中错内容）。**注意**：回滚发生时导入的 6009 句已被覆盖丢失，需重新导入校对稿文件。**版本入口**：AI 阅读/听书顶栏「切换版本」（Layers 图标）= 下拉列出「原始版本」+ 编辑历史（含 external 校对备份，label+句数），选中后走 `handleChapterConfirm` 重开对应版本文本；AI 阅读页旧实现点击无参直切原文（不弹列表、书未清洗时看起来无反应），已对齐 PlayerView 下拉。每条历史记录行尾有删除按钮（Trash2），弹 `ConfirmDialog` 确认后整条移除（含句子快照）并落盘，当前正文/进度不受影响；删除逻辑统一走 `bookStore.deleteEditRecord`（小型 patch，不传正文） 并先弹 `ConfirmDialog` 确认（含句子快照整条移除，当前正文/进度不受影响）。

## 播放器 UI 约定

> 整节已拆至 `.trellis/spec/player-ui.md`（布局区域表 / 沉浸规则 / 侧栏 IA / TitleBar 快捷键帮助）。

## AI 阅读与结构

- 打开书时 `readerMode` 默认 `ai-reading`；模式切换**不**重置播放索引
- 三栏：`ChapterOutlinePanel` + `ContentCards` + `AiChatPanel`；沉浸时隐藏 chrome，AI 面板稳定挂载以免取消流式回答
- **打开缓冲**：`isLoading` 时全局 `LoadingOverlay` 盖住；**禁止**卸载 `ContentCards`。就绪用 `waitForReaderReady`（等 `[data-content-cards]` 有高度，`minMs=0`）。进书只挂 AI 阅读；听书首次切入才挂 `PlayerView`（hidden 仍画 500 行是「未响应」主因）
- **布局关口（防「修完又盖回去」）**：`isUnhealthyBookLayout` / `healBookLayoutForReading` / `normalizeAndHealBook`。读盘(`loadBookFile`)、导入、`loadFullBook`、进入阅读**同一把尺子**；导入时病态旧 structure **不得**因 contentHash 未变而沿用
- **打开热路径**：heal → `startTransition(enterPlayerSession + prepareForBook)`；主文本治愈后后台 persist 瘦身
- 无 `structure` / 巨书：章骨架（`blocks:[]`）+ 当前章 `ensureChapterBlocks` 懒建；`generatePseudoStructure` 对超大书也改骨架
- 接受 structure：trusted 打开只做章级轻量检查；完整 block 校验留给非 trusted。structure 若单章超长**不得**覆盖已切开的 `chapters`
- 分章（`buildChaptersByMode`）：`original` 保留书签并**切开 >400**；`merged` 套 35~400。`regroupStructuredChapters` **单章巨 blob 也必须切**（旧 early-return 是事故根因）。`refineChapters` 默认 `skipOversizedSplit=true` 仅兼容旧调用
- 兜底标题 `第N部分`（`toChineseNumber` 支持到千）；无标题 MD 文集走伪分章，不造 `第N章`
- `structureMeta.contentHash`：句子换行拼接后 UTF-8 SHA-256 **前 16 位**（`contentHash.ts`）

## AI 对话 / RAG / 引用 / raw 朗读 / 工具调用 / MCP

```text
aiStore.sendMessage
 -> ai:chat → AiService.chat
 -> classifyQuestion(...)
 -> prefetchEvidence：问候跳过；已注入本章且非全书问题不查书内；联网/学术仅 prefetch 模式挡首字；书内检索最多等 4s
 -> agent.mode=auto|tools 且有可用工具：
      预检索已命中书内则本轮不下发 search_book（防双查）；web/学术仍可 tool
      每轮思考/正文都 live stream；工具 running→done 插入同一条时间线
      → streamChat(tools) → tool_calls → 执行 → 再 stream（最多 maxToolRounds）
 -> agent.mode=prefetch 或无工具：旧预检索路径
      combinedRetrieve（nmem ‖ 本地向量 RRF）→ 注入 prompt → stream
 -> sources 事件 → chunk → done/error
会话：**两种范围**——本章（`scope:'chapter'`+chapterKey，跟章走）与全书（`scope:'book'`，首等会话：新建确认框选，头部小标识「全书/本章」，**不随切章顶掉**——`syncChapter` 对 book active 直接只更新 currentChapterKey 返回）。切走再回来加载对应会话；收起侧栏后再展开带 `force` 重载（book active 时也豁免）。`ensureActiveConversation` 的「single book 会话迁移成章会话」已移除（book 会话不再被自动迁走）；章无会话时直接新建本章会话。全书会话问全书问题可命中 `book_wide`（不打进 chapter full text 预检索）；整本检索照旧。**三种范围（2026-08-28 加全库）**：`AiConvScope = 'chapter'|'book'|'global'`；全库无书上下文，详见「全库对话」小节
webSearchUsed 只在真的调过联网/学术后为 true（不再用开关预置）
正文引用：书内 [N]、网页 [W1]、论文 [A1]，均可点开；回答正文普通 http(s) 链接点开走系统浏览器（`openExternalUrl` → `setWindowOpenHandler` → `safeOpenExternal`）
对话输入框「强制」/「学术」：仅本轮生效，发送成功后复位；不写回设置。「强制」=第一轮 `toolChoice=required`；「学术」=第一轮 `toolChoice={type:function,function:{name:academic_search}}`（指定函数，需学术开关开）。`forceToolName` 沿 `forceTools` 同链透传（ChatInput→aiStore→payload→ai-service→chatWithAgent toolChoice）
「思考」开关（`ChatInput` 右下角 pill，Brain 图标）：默认**开=不干预**（保持模型自身默认，思考档照旧输出思考链）；点一下关闭 → `payload.disableThinking=true` 同链透传，主进程 `thinkingDisabledParams(baseUrl, model)` 按提供商下发禁用参数：阿里云百炼/DashScope（含 `*.aliyuncs.com` MaaS 网关）→`enable_thinking:false`；智谱/火山方舟→`thinking:{type:'disabled'}`；中转站（provider=other）仅模型名像 `qwen3/qwq` 才发；其余组合不下发（宁可不发也不用未知字段换 400）。会话级持久 `aiStore.thinkingOff`（新建对话复位），编辑重发/重新生成/重试同样带上。副作用：关闭思考可绕过「思考模式不接受 `tool_choice=required`/指定函数」的 400（智谱 GLM、qwen3 思考档等）
`ToolTraceCard` 成功默认收起（一行摘要），调用中/失败默认展开；展开后=参数键值行（扁平 JSON 不再渲染黑底大块）+「命中内容」结构化列表（`SourceLists` 单点：联网/学术 `[W1]` 编号列表、书内片段列表），**不渲染裸 JSON**。**坑（已修，2026-09-25）**：聊天区工具卡走 `ChatMessages → hydrateTurnSteps → TimelineStep → ToolTraceCard`，**不是** `EvidencePanel`（它只以 `variant="chips"` 渲染计数胶囊，card 分支在聊天区从不执行）→ 曾在 EvidencePanel 里加列表而聊天区照旧裸 JSON；**组件测试必须从生产入口渲染**，只 render 中间组件会漏检（见 `.trellis/spec/ai-sidebar.md` §7.6）
```
- **AI 输入卡**（`ChatInput` + `CapabilityMenu`）：输入区自动长高、按面板高度钳制（`utils/composerHeight.ts` 的 `clampComposerHeight`）；能力菜单=**一张列表**（书内检索「始终开启」/知识库（NMEM）/联网/学术检索/MCP·自动可用），每行行尾一个「强制」按钮（默认关，可多开）——**默认自动调用**（模型按需使用，书内检索始终可用），打开「强制」=该能力每轮强制调用，会话级持久（`aiStore.forceCallMode: ForceCallMode[]`，新建对话复位），输入框旁显示「强制 书内检索、联网 ✕」药丸点 ✕ 全部解除；主进程 `normalizeForcedCaps`（新 `payload.forceToolNames` 数组 + 兼容旧单值 `forceToolName`）+ `withForcedToolsEnabled` 自动临时开启对应能力（仅本轮不写回设置），agent 池收窄为强制工具 + 书内检索，第一轮 toolChoice 唯一工具=指定函数 / 多工具=required；发消息不需要在对话里打字强调
- **推荐追问**（`generateSuggestions`，`AiServiceDependencies.onSuggestions`）：最后一条助手消息 `status=complete` 且非流式时，`ChatMessages` 渲染追问 chips（点击填入输入框，不直接发送）；渲染行必须 `flex flex-col`——水平 flex 会把 chips 挤出可视区（历史 bug，有回归测试）。主进程 `sender.send('ai:chat:suggestions')` → preload `onAiChatSuggestions` → aiStore `updateAssistant` 把 `suggestions` + `suggestionsMeta`（`usedFallback`/`engineName`/`error`）挂到消息上。**fallback 链**：aux 引擎（`resolveEngine(settings,'aux')`，默认跟随对话引擎）失败 → 主对话引擎重试 → 全部失败才发通用兜底问题，此时事件带 `error`，chips 下方小字显示失败原因（截断 80 字，完整在 tooltip，logs 照写）；同一引擎（aux==chat）自动跳过重试。**保证永远有内容**：解析结果不足 3 条用 `withSuggestionFallbacks` 兜底补位（含书名定制）；提示词硬性要求「即使对话信息很少也要硬编 3 个问题，禁止输出空内容」。**坑（已修）**：旧解析器曾把模型输出整段丢弃 → count:0「无有效建议」chips 永不出现；现走 `parseSuggestionList` 兜底解析，解析为 0 时把模型原始输出前 300 字带进日志（`rawPreview`）便于排查。**成本**：对话窗口 `slice(-4)×300 字`、maxTokens=200，每答一轮 ≈500–1500 输入 token。**换一批**：chips 行尾 RefreshCw → 渲染条件只看「有建议+complete+非流式」；aiStore `regenerateSuggestions` 把该轮为止的消息快照（`toHistoryMessages(messages.slice(0, idx+1))`）连同 `requestId/bookId/bookTitle/conversationId` 走 `ai:chat:suggestions:regenerate`（5 参），主进程优先用 `suggestionContexts`（requestId → 上次上下文，Map 上限 50，含 settings 供 fallback 链复用）重生成；进程内缓存丢失（重启后换一批）时用渲染层快照重建（payload 仅 bookId/bookTitle/conversationId，`SuggestionContextPayload`）。**坑（已修）**：`AiHistoryMessage` 曾无 `requestId` 字段、`toChatMessage` 不拷贝 → 会话重载后换一批按钮不渲染；现已双向拷贝 + 旧消息缺失时 aiStore 合成新 requestId（写回消息让建议事件挂回）。chips 组带小标题「追问建议」，兜底时显示「· 通用」，title 提示「由 {模型名} 生成」。**落盘**：`AiHistoryMessage.suggestions?: string[]` 双向拷贝（`toHistoryMessages`/`toChatMessage`）。**真正写盘在主进程**：生成发生在主流程保存（completedMessages 落盘）之后，`generateSuggestions` 成功/兜底两条路径都调 `persistSuggestions`——`loadConversation(bookId, conversationId)` 按消息 id 定点替换 suggestions 再 `save`（防换一批时用旧上下文整段覆盖丢后到的轮次，天然幂等）。`AiHistoryRepository` 接口因此加了 `loadConversation`。**坑（已修）**：此前只做了渲染层字段拷贝、主进程从不补写 → 单轮后刷新 chips 即丢（有回归测试：不可达 aux 引擎快速失败 → 兜底建议仍落盘）
- **对话标题与导航**：`AiChatPanel` 头部主行显示当前会话标题（回退章节名/首问规则标题），点击内联改名（≤60 字，`renameConversation`）；`autoTitle` 走 `polishTitleText`（去「请问/你好/你能帮我」前缀、按句子边界截断、≤30 字，全剥落回退原文）；设置「对话标题自动精修」开启时，新对话后台用 aux 引擎异步精修标题并写回（幂等：仅当标题仍是规则标题时覆盖，失败静默保留）。`TurnNav`（已接线）：≥2 问时在消息区上方显示「本轮导航 · N 问 · 当前 Q{index}」，点击滚到对应气泡，IntersectionObserver（rootMargin `0px 0px -70%`）滚动高亮当前问

- 200 响应中的 error envelope 或空正文算失败；主模型失败可试一次备用模型；模型请求失败（含 400）经 `onModelError` 写 logs.json（含服务端原文+模型名），供排查间歇失败
- **外部数据源统一预算（2026-09-25，单点 `text-budget.ts`）**：**所有**外部数据进模型上下文的路径共用同一套策略——内置工具结果（`search_book`/`search_nmem`/`web_search`/`academic_search`）、**MCP 工具结果**、**预取证据**（书内 nmem/本地向量 + 联网/学术）：① **保条数优先**：`perItemBudget(count, limit)` 让单条预算与条数解耦，压到 `PER_ITEM_MIN_CHARS=300` 下限仍放不下才从尾部丢条目并如实报 `dropped`（旧行为：工具路径 5 条丢成 4 条；预取证据「先到先吃满、后面整条丢」）；② **头尾分保**：`clipTextHeadTail` 留头 70% + 尾 30%、截断点吸附换行/句末、中间插 `…（此处省略 N 字）…`（计入预算），**禁止纯头部 `slice(0,n)`**（旧行为：MCP `…(已截断)`、`sourcePrompt` 切句、`scaleWebResults` 硬切）；③ `RESULT_CHAR_LIMIT` 12000→**20000**（≈10k token，比 Anthropic `clear_tool_uses_20250919` 默认 50k token 阈值保守 5 倍），MCP 自带的那份 12000 常量已删除合并。**坑（已修）**：`perItemBudget` 的 300 下限只在总预算 ≥300 时生效，否则单条会吃穿整轮预算（`maxContextChars=40` 太小会导致证据完全不裁剪）
- **联网工具路径保真（2026-09-25）**：`web_search` 工具路径接 web-synthesis 综合层（`agent.mode!=prefetch` 时联网只走工具，见 `shouldPrefetchExternalEvidence`；aux 引擎 3s 超时降级，`formatWebToolResult` 透传 `digest` + `synthesis` 状态，降级走 `console.warn` 留痕）；工具痕迹 `clipToolResult` 上限 4000→**12000**（与预算同量级）；联网/学术来源在 `EvidencePanel` 是**逐条编号列表**（`[W1]` 与回答引用对齐 + 标题 + 摘要 + 链接），不再是只显示域名的胶囊（9-17 任务"只做预取综合"的不做项由此补全）
- **暂停即时性**：`cancelStream` 乐观取消（立即 `isStreaming=false`，保留 `currentRequestId` 让 done/error 仍能匹配完成最终状态）；主进程工具循环 await 后检查 abort 即时 break；预检索 `await webPromise` 后检查 abort 直接返回 `aborted:true`
- **prompt 消息序列**：`buildPromptMessages` 合并所有 policy system 提示到首条 system（避免 system 出现在 user 之后导致部分供应商 400）；其后全为 user 消息 + 历史
- nmem 断线只降级当前请求；面板横幅 + `statusCacheMs` 轮询（静默轮询不先置 `checking`，避免 NmemBanner loading 行周期插入/移除造成布局抖动）；离线/未同步/失败/未知横幅均可 ✕ 关闭（切书或状态变化后恢复）
- **本地向量知识库**（`local-ingest`/`vector-store`/`embedding-caller`/`local-embedding`）：
  - 分块：按章→句子边界对齐，≤800 字，**块间 2 句重叠**，**章名拼进 embedding 文本**（存储 `text` 仍是纯正文）；`VectorChunk` 带 `chapterTitle`（旧文件缺省回退「第 N 章」）
  - **本地 GGUF 嵌入模式**（`embedding-caller` 在 `settings.local` 时路由到 `local-embedding.ts`）：node-llama-cpp 动态 `import()`（**ESM-only 包**，CJS main 里只能函数内动态 import，否则 top-level await 编译失败）；`getEmbeddingFor` 返回 `LlamaEmbedding{vector:Float32Array}` 需取 `.vector`；进程内缓存 embedding context，modelPath 切换时 dispose 重建；冷启动约 20s（加载 GGUF），bge-m3 输出 1024 维。**打包坑**：`electron-builder.yml` 需 `asarUnpack: node_modules/node-llama-cpp/**`，否则打包后二进制无法加载。模型文件放数据目录 `models/`（如 `data/models/bge-m3-q8_0.gguf`，606MB）
  - 存储：`vectors/{bookId}.json`，向量 base64 Float32（**注意 `decodeVec` 必须用 `buf.buffer.slice(byteOffset,…)` 而非 `new Float32Array(buf.buffer)`——Buffer 走共享内存池，`.buffer` 比实际大，直接用会读出垃圾**）
  - embedding 请求：**单批指数退避重试**（5xx/429/网络错误 4 次，800ms→1.6s→3.2s，4xx 不重试直接抛）+ **传输自动路由**（proxy↔直连，与模型请求共用同一套规则，见「当前状态与边界」；每轮重试都重新按记忆选通道）；单批重试耗尽后 `ingestBookLocal` **降级跳过该批**保留已成功向量（按 chunk 索引收集，跳过批次不写入避免错位），全书所有批次失败才抛错。`IngestProgress.skipped` 报告跳过块数
  - 检索：**进程内缓存**（`getCachedVectors`，按文件 mtime 失效，一次性解码全部 Float32Array，热路径跳过逐块 base64）；cosine topK + **相对分数阈值**（默认保留 ≥0.5×最高分，绝对地板 0.3，`minScoreRatio:0` 关闭→旧行为）
  - **坑：embedding 模型/维度变更后必须重建知识库**——`assertVectorCompat` 校验维度与模型名，不一致抛 `VectorCompatError`（绝不截断维度照算 cosine 得垃圾分）；`combinedRetrieve`/`ai:vec:search` catch 后降级为空结果并 warn
  - **坑（已修）**：本地向量结果 source 必须是 `[bookId=..][ch=..] 章名` 格式才能被 `parseSourceMetadata`/`buildSourceRefs` 保留；旧格式「本地向量·第X章」会被全量静默丢弃
  - **入口**：`KnowledgeBaseButton`（AI 助手头部，每书常驻）→ `aiVecIngest`/`aiVecCancel`/`aiVecDelete`；已建点开给「重建/删除」。进度仍由 `NmemBanner` 渲染
  - **坑（已修）**：`ai:vec:status` 返回完整 meta（model/dimension/chunkCount/createdAt）而非仅 exists——`KnowledgeBaseButton` 与 KbSettingsPanel 据此显示「向量库模型 ≠ 当前 embedding → 黄标需重建」，否则切换模型后旧库仍显示「已建」但检索全是垃圾分
  - **坑（已修）**：nmem 在线状态只由健康检查（`aiNmemStatus`）决定；`ai:chat:sources` 的 `done` 事件不再把 nmemStatus 置 online（本地向量兜底成功 ≠ nmem 在线），`offline` 事件仍置 offline
  - **坑（已修）**：`NmemBanner`「进行中」分支必须在 `offline`/`none`/`failed` 之前——否则未同步到 nmem 的书做本地向量化时进度条被「none」分支截胡永不显示
  - **坑（已修）**：nmem 远程索引的不确定进度条只在用户**主动**点「同步本书」时显示（`nmemManualSyncing` 标志）；后台 ingest 让 `bookIngestStatus` 变 submitting/indexing，但不显示进度条——否则用户没点向量化按钮也会看到假加载界面。（`kb-manual-sync` 已移除导入自动 `tryIngest` 与 30s 探针 `catchUp`，剩余后台路径需留意）
  - **坑（已修）**：`ai:nmem:ingest` 不再自动连带 `ingestBookLocal`——本地向量化只由 `KnowledgeBaseButton` 的 `ai:vec:ingest` 发起。否则未点按钮也会发 `ai:vec:progress`，`KnowledgeBaseButton` 假显 building、`NmemBanner` 假显进度，无法辨识是否真正向量化过
- **prompt 层组装**（`buildPromptMessages`）：system→webSearch→readerContext→chapterFullText（**全书模式不注入本章正文、也不注入大纲层**，只按整本检索证据作答）→bookEvidence→webResults→selectedQuotes→history；**总字符预算 60000 守卫**，超限按优先级丢 chapterFullText→webResults→readerContext（证据/历史始终保留）
- **全库对话（2026-08-28，spec `.trellis/spec/ai-global-chat.md`）**：侧栏「对话」Tab（`currentView='chat'`）→ `AiGlobalChatView` 独立页（复用 `AiChatPanelContent` standalone，无书上下文）。历史桶=哨兵 `__global__`（`GLOBAL_CHAT_BOOK_ID`；`sendMessage` 对 global 桶自动建会话，删除到空时 `newConversation('global')` 直建回来）；标题默认「全库问答」；scope=global 时 `prefetchEvidence` 的 `retrievalOn` 关闭（书内检索互斥）、`globalRetrievalOn` 开启（需要 `deps.retrieveGlobal`），工具池过滤 `search_book`，痕迹块「全库检索」；**桶标签不冒充书名**（见 spec §1）；引用跳书（`navigateSource` → `onOpenBookAt` → loadFullBook+clamp+`activateReadingBook` 切 player）；卸载恢复书桶（见 spec §3）；nmem 离线仅降级横幅（本地向量库跨书兜底）；能力菜单 global 变体「全库检索」行、NmemBanner global 变体抑制同步按钮
- **ingest：整本一书一源**（`IngestService` + `IngestScheduler`），状态在 `ingest-status.json`；旧按章状态会触发整本重传。**同步已改为纯手动**（移除导入触发 `tryIngest` 与 30s 探针 `catchUp`/`start/stop/timer`）：入口=书架右键「同步到知识库」+ 批量栏「同步知识库」+ KbSettingsPanel 行内。不阻塞导入。**本地 contentHash 是唯一重传依据**：hash 匹配且状态正常 → 直接信任本地、不查远程、不重传（绝不因 nmem 抖动/重启而每次打开全量重导）。`IngestScheduler` 有 **per-book in-flight 锁** + **status 串行写队列**（防批量并行 tryIngest 覆盖 `ingest-status.json` 丢状态→探针再传升 nmem v2）。`ai:nmem:ingest` 统一走共享 scheduler。**坑：nmem 不按 name 去重，重传会升 version(v1/v2/v3) 或新建 src_***；上传成功后按 bookId 扫远程删兄弟源。`listSources` 必须读 `original_name`+`lifecycle_state` 并用 `offset/limit` 翻页（默认只 50 条）。`dedupeSources`/`ai:nmem:dedupe`（**「全部去重」按钮已迁移到 KbSettingsPanel**）按 `[bookId=]` 分组，保留 ready→高 version，删多余；会修正本地 sourceId 指向保留源。已废弃 `verifyExisting`
- **知识库手动同步与对账**（`kb-manual-sync` + `kb-dashboard-trust`）：`IngestScheduler` 新增 `reconcile/removeFromRemote/deleteSourcesById/syncBooksById`；`BookSyncState` 增 `fingerprint`（同步时写入书架指纹，对账时与 `library/index.json` 指纹对比检测「内容已变更」，旧记录无指纹不误报）。IPC `kb:*` 见 `kbHandlers.ts`，进度走 `kb:sync-progress` 事件。**KbSettingsPanel 打开即渲染**：先 `kb:reconcile-cached`（落盘快照 `kb-dashboard-cache.json` 秒现，零网络零 loading）→ `kb:overview`（本地即时层，书架+账本+向量元，不打网络 <50ms）→ 后台 `kb:reconcile`（远程补充层，nmem 离线只降黄标不弹错）；命中缓存时角标「刷新中」透明告知后台在更新，无缓存（首次）回退到 overview+reconcile 不回退；行呈三段式（`[nmem]` 远程真实状态 / `[向量库]` 存在+模型兼容性（模型 ≠ 当前 embedding → 黄标需重建）/ `[账本]` 纯灰字历史参考），行内操作不折叠（同步到 nmem / 已是最新 / 建·重建向量库）。**同步语义（A1 修复）**：`syncBooksById` 预判 `bookNeedsSync`——hash 匹配标记 `skipped:true`（「已是最新」）不再假报「同步成功」；force 或内容变更才真上传。`getBookIngestStatus`（对话头部）会 `getSource` 核对远程：远程无此源 → `unknown`（横幅提示可重新同步，AI 面板同步走 force 重传）；nmem 离线 → 信任账本不打网络。孤儿源（远程有 bookId 书架无书）可控列删。删书不动远程源，手动清理。**坑（已修，2026-10-04，「经常卡顿」真凶）**：`overview()`/`reconcile()` 曾为拿书名调 `getBooks()`（= `loadAll()`，全库 394MB 同步 JSON.parse + heal），而 `KbSettingsPanel` 打开期间每 10s 轮询 `kb:reconcile` → **周期性主进程阻塞**。现 `loadBookIndex()` 返回体带 `title`，两处书名映射改走索引（全库读降为几 KB）；看板轮询在 `document.hidden` 时跳过。改索引契约时同步 `tests/kbReconcile.test.ts` 的 `getBookIndex` stub。
- 选区：去空白 >2 字显示 `SelectionPopup`；引用最多 5 条；「问 AI」持久请求展开侧栏并聚焦
- 历史：`ai-history.json` 每书最多 200 条；损坏文件整体抛错，禁止静默覆盖
- `speakRaw`：卡片/回答朗读，不写 `currentSentenceIndex`/历史/字幕；`rawSpeechActive` 隔离书籍会话

## 章节大纲（repository v4，纯文本内容简述 schema=3）

> 整节已拆至 `.trellis/spec/outline-pipeline.md`（模块分工 / 缓存命中 / 产物形态 / 生成策略 / 面板 UI）。

## 音量注意

- `setVolume`：`v===0` 静音，`v>0` 取消静音；静音时保留记忆音量
- 步进用记忆音量，**不要**用 `displayVolume` 再 `toggleMute`
- 合成侧 `volume=1.0`；显示增益只走 GainNode

## 启动与数据

```powershell
.\start.bat          # 可见控制台 → npm run dev
npm run dev          # Vite 默认 5191
npm run build / typecheck / lint / test
npm run package:daily # 正式使用版 → D:/TingEar/app/win-unpacked/（仓库外，不跑 NSIS）
```

**双版本目录清单与日常处理规范见 `.trellis/spec/two-editions.md`**（单一真理源：两版路径、默认动作、红线、验收口径）；本节只保留启动命令与实现机制，改动任一路径 / 启动方式时两处同步。

**两版完全分离（2026-11-08 收尾）**：正式使用版程序 `D:\TingEar\app\win-unpacked\听伴.exe`、书库 `D:\TingEar\data\`（2026-11-08 起从零开始，旧书库全部放弃）；开发版仍是本仓库 `npm run dev` + `%APPDATA%/ting-ear/dev/听伴/`。桌面「听伴·日常版.lnk」→ 正式版 exe，「听伴·开发版.lnk」→ `启动听伴.vbs`。正式版配置（模型/TTS 引擎）固定在 `%APPDATA%/ting-ear/听伴/settings.json`（仅两个配置文件，模型配置未改）。`electron-builder.yml` 排除 `data/`、`dist*/`、`docs/` 与 IDE 目录，asar 只含 `out/`+`node_modules`+资源。`npm run sync:dev-data` 已停用并有防误跑保护：两版书库不再同步。

数据目录 `%APPDATA%/ting-ear/听伴/`（或自定义）：分片书架 `library/index.json` + `library/books/{id}.json` + `progress.json`（进度高频小文件；旧 `books.json` 启动时自动迁移）；另有 `ai-history.json`、`settings.json`、`engines.json`、`asr-engines.json`（语音识别引擎）、`bookmarks.json`、`history.json`、`albums.json`、`logs.json`、`ingest-status.json`、`kb-dashboard-cache.json`（看板 SWR 缓存：上次 reconcile 快照，打开 tab 先读它秒现再后台刷新）、`outlines/`、`atlas/`（书籍索引，按书一个 json）、`transcripts/`（朗读转写会话：`<bookId>/<sessionId>.json` + 同名目录 `audio/`）、`memory/`（伴读认知记忆：`<bookId>.json` + `global.json`，含 `.bak` 与损坏副本）、`wiki-sync.json`（Wiki 导出账本：项目根/按书按章 hash+路径+状态）、`covers/`、`cache/`、`models/`（本地嵌入 GGUF）。路径统一 `getDataDir()`。写盘有空数组覆盖保护与 `.bak`；`settings.json` / logs 用原子写（tmp+rename）；日志批量 flush（约 1.5s 或 20 条）。启动时主进程同步活动 TTS 引擎为 `settings.ttsEngine`。默认 `windowAlwaysOnTop=false`。

**开发版数据隔离（2026-11-08）**：dev 模式（`npm run dev`）userData 自动重定向到 `%APPDATA%/ting-ear/dev/听伴/`（`main.ts` 顶部 `app.setPath`，在单实例锁之前）——设置/书库/日志/**单实例锁**与安装版全分离，可与日常安装版同时双开（2026-11-08 双开实测：两版各 4 进程、各写各的数据目录，互不冲突）。`main.ts:81` 虽给 dev 设了 `听伴 [DEV]` 标题，但 `src/index.html` 的 `<title>听伴</title>` 在页面加载后覆盖窗口标题，实测两窗口均显示「听伴」，**不能靠标题区分版本**。旧的 `npm run sync:dev-data` 是生产→dev 单向快照（跳过 logs/cache/models，剥 settings.json 的 dataDir），**2026-11-08 两版完全分离后已停用**：日常版书库迁到 `D:/TingEar/data` 且从零开始，默认目录只剩配置，脚本检测到无 `library/index.json` 会直接拒绝，防止把空目录快照过去清空开发版书架。开发数据永不写回生产目录。

## 断点恢复（autoResume）

1. **启动**：始终进入书架（`autoResumedRef` 仅启动标记，不自动开书）；2. **继续阅读**：书架顶部卡片；3. **历史**：`HistoryView` 跳到 `endSentenceIndex`

`AppSettings.autoResume` 默认值保留为 true，当前启动流程不消费它；书架继续阅读和历史跳转保持。

## 测试（`npm test`）

`scripts/run-tests.mjs` 串行跑 `tests/*.test.ts`，**单文件失败不短路后续**。单文件：`npm run test:one -- tests/foo.test.ts`。

搜索渠道：`doubaoProvider`（豆包适配器四件套/形态矩阵/引用去重/credits）、`customChannel`（自定义渠道白名单/协议限制/请求模板/解析/错误分类）、`searchChannelManage`（顺序单点/上移下移/熔断免重启重置/导出导入回环）、`searchProviders`、`searchChain`

清洗/数据：`textPreprocessor`、`bookData`、`bookStore`、`albumUtils`  
持久化/数据目录：`bookmarkNote`、`bookmarkKind`（书签与笔记类型隔离）、`persistContract`（写盘失败回滚与结果契约）、`dataMigration`（冲突预检/暂存就位）、`dataMaintenance`（删除全部范围/失败回传）  
解析/结构：`parserCompatibility`、`epubParserStructure`、`mdParserStructure`、`structureBuilder`、`structureVersionMismatch`、`chapterBuilderModes`  
布局/分章：`healBookLayout`、`regroupSingleChapter`  
阅读 UI：`readerComponents`、`contextMenuComponents`、`modeSwitchPlayback`、`chapterTitleEditing`  
AI/RAG：`llmCaller`、`ipcStreaming`、`settingsDeepMerge`、`aiHistory`、`aiStore`、`aiComponents`、`aiSettingsPanel`、`nmemBridge`、`nmemContract`、`spoilerFilter`、`ragOrchestration`、`ragComponents`、`selectionQuoteComponents`、`fullTextInject`、`vectorStore`、`globalRetrieval`（全库 RRF 融合/降级/兼容跳过）、`capabilityMenu`（全球变体 SSR）、`chapterTitleService`（形态防护/并发编排/批量落库）  
大纲：`outlineGenerator`、`outlineRepository`、`outlineQueue`、`outlineIntegration`、`outlineIpc`  
知识库对账：`kbReconcile`（含 `overview`/`syncBooksById` skipped/`getBookIngestStatus` 远程核对用例）、`ingestWholeBook`、`vectorStore`  
TTS：`ttsSkip`、`ttsSession`、`engineImport`  
朗读伴读：`asrEngine`、`recorderVad`、`transcriptService`、`transcriptAnalysis`、`audioConvert`、`transcriptMarkdown`、`memoryStore`、`consolidation`、`memoryInjection`、`memoryIpc`、`transcriptMemoryIntegration`、`transcriptView`、`transcriptUi`
Wiki 联动：`wikiExport`（hash/整本打包/预览/残留）、`wikiBridge`（loopback/错误分类/项目匹配）、`wikiSyncStore`（原子写/损坏隔离/未来版本）、`wikiExportService`（换项目/force/标题变化/整本与分包端到端）
安全/校验：`safeOpenExternal`、`ipcValidate`

改清洗/分句后务必 `npm test`；改 IPC 后 `npm run typecheck`。

## 安全与 IPC 注意

- `shell.openExternal` 仅允许 `http:`/`https:`（`electron/utils/safeOpenExternal.ts`）
- 关键书/删书 ID 走 `isBookId`；settings 保存要求 plain object
- 设置导出/导入：`settings:export` / `settings:import`（**含 API Key**，不切换 dataDir）
- 朗读伴读：`asr:*` / `transcript:*` 三方契约（preload ↔ global.d.ts ↔ handler）必须同步；`transcript:buildFindingBookmark` 只返回 DTO，写 `bookmarks.json` 由渲染层 `bookmarkStore.addNote` 单写者完成；音频路径与 bookId/sessionId/segmentId 全走 ID 白名单（防路径穿越）

## 当前状态与边界

- **知识状态可信 + 对话预算 + 清洗草稿 + Wiki 恢复 + UI 清晰度（2026-11-20，任务 `11-20-f07-f11-knowledge-state`）**：F07 本地 GGUF 只需模型文件即可建库（`describeEmbeddingReadiness`，按钮/`ai:vec:ingest`/`kb:vec-ingest`/RAG 共用）；F08 建库落盘 `totalChunks`/`skippedChunks`，按钮与横幅显示「部分完成（缺 N 块）」；F11 落盘 `sourceFingerprint`，正文改了或模型换了标「需重建」，检索时写 warn 日志；F10 `enforcePromptBudget` 让 60000 字符成为硬上限（保留系统消息与当前提问，历史从近到远装，省略量写进 system 说明）；F09 清洗规则草稿跨页保留 + 常驻保存栏 + 导航未保存圆点；F05 `resolveStatus` 判「已导出」前核对文件仍在项目目录，F06 账本写失败标部分完成并释放导出锁。UI：顶栏范围徽标常显 + 写明实际检索范围（全库显示可检索本数）、空态与输入框收紧、阅读页窄窗口把次要工具收进「更多」且播放胶囊只留播放暂停、书架常驻「导入书籍」文字按钮、导航「笔记与书签」、成功提示紧凑化、保存/删除失败带重试。新增 `vectorStatus`/`promptBudget`/`cleanDraft` 三个测试（127 文件全绿）。**边界**：对话回答正文未拼接覆盖率说明；真实模型 + 真实校对稿的「改正文 → 重建」链路与所有界面改动均未在真机/日常版验收。

- **数据安全四项修复（2026-11-20，任务 `11-20-f01-f04`）**：笔记/书签类型隔离（`isBookmarkEntry`，同句笔记不再被书签切换删除或阻塞）；`bookmark:save` 与 `saveSettings` 用 `{success,error}` 表达失败，store 回滚并抛错/返回 `failed`，界面只在成功后提示；数据迁移改为「包含关系 + 全量冲突预检 + 暂存目录校验后就位」，非空目标直接拒绝（提示冲突数），不再覆盖目标文件；「删除全部」按 `src/dataScope.ts` 清单清理，补上 `transcripts/ memory/ vectors/ atlas/ wiki-sync.json ingest-status.json kb-dashboard-cache.json` 与 `cache_*`，回传 removed/failed 并如实提示，保留 `backgrounds/` 与配置目录。新增 `bookmarkKind`/`persistContract`/`dataMigration`/`dataMaintenance` 四个测试（共 124 文件全绿）。**边界**：迁移期间未暂停后台 ingest，正在写盘的批次可能被复制成半旧快照；真机未验收（本轮只用隔离临时目录）。
- **转写台 × LLM Wiki 联通首刀（2026-11-20，任务 `11-20-transcript-wiki-bridge`，已归档）**：设置第 8 页「Wiki」配置项目根/本机 API/Token（保存即校验 loopback，默认掩码）+ 测试连接；书架右键/设置表**整本导出** Markdown 到 `<projectRoot>/raw/sources/ting-ear/books/<书名>-<bookId前8位>/<书名>.md`（单个上限默认 100000 字符，超限按章边界尽量均分成 `-p1/-p2`；章标题是正文 `##` 小节），账本 `wiki-sync.json` 记 hash+路径+状态；换项目后旧记录自动视为未导出，对话框可勾「强制重写」，导出后重拉预览；章 hash 含书名/作者/章名，路径或内容变化标 stale，旧版按章文件与旧分包持久记为 `leftoverPaths` 并提示（只听伴不删除，手动清理后提醒消失）。导出前用 `validateProjectRoot` 校验目录（缺 `raw/` 直接拒绝，不自动建目录）；分包写入之间 `setImmediate` 让出事件循环，取消能在真实点击后生效；设置页支持书名搜索/待导出/已导出/失败/有变化筛选、「检查变化」与「重试失败」，API/Token/上限折叠进进阶设置；导出弹窗 Esc 只关自身。**已知边界**：真实 Wiki 目录的首次整本导出（会触发 Wiki ingest）尚未执行，需用户点头；分片残留需在 Wiki 侧手动清理。仅开发版源码生效，未打包日常版。
- **朗读伴读转写台（2026-11-18，任务 `11-18-read-aloud-companion`）**：AI 阅读右栏「转写台」tab + 全局快捷键 `Ctrl+Alt+R`（`toggleRecording`）；单路麦克风 + 能量 VAD **逐段切分为独立 webm/opus**（静音 1s 停段、最长 30s 续段），段音频落 `transcripts/`；ASR 引擎镜像 TTS（默认星辰/硅基流动，OpenAI 兼容 + 通用 HTTP 自定义，`local` 占位不可激活），webm 被拒时渲染层转 16k 单声道 WAV 重试（无 ffmpeg 依赖）；停录后 aux 引擎分批（40 段/批）做意图/原文锚定/校对 + 小结与发现；双向音字对应（点段跳句、原文已读虚线下划线）、发现「存笔记」（渲染层 `addNote` 单写者）或「深挖」（预填对话+引用）；导出 Markdown；音频保留 keep/recent N/none 只删音频不删文字。**仅开发版源码，日常版未打包**；真实麦克风、真实 ASR Key、分析质量需用户亲测。（录音实现已于 2026-11-20 改为 PCM 连续采集 + WAV 分段，本节 webm/30s 描述为当时历史口径）
- **伴读记忆（2026-11-20，任务 `11-20-transcript-memory-system`）**：默认关闭；已修补跑幂等、模型等待中删书、当前轮意图查询与漂移标记、主分析隔离、设置保留/实时同步。面板含状态筛选、章节缺口、演进链、人工写操作。112 测试文件与 typecheck/lint/build 全绿；独立数据下真实入口到口述回听通过；真机验收仍待完成；新反馈的人工编辑/主动提问/结果管理/漏句需求已提炼、待其它 Agent 实施，见 [交接需求](.trellis/tasks/11-20-11-20-transcript-memory-system/interaction-revision.md)；任务保留 in_progress，见 [实现评审](.trellis/tasks/11-20-11-20-transcript-memory-system/implementation-review.md)。仅开发版源码生效。
- **录音采集与本地 ASR（2026-11-20）**：录音已从 MediaRecorder 改成 **PCM 连续采集**（`getUserMedia` → `ScriptProcessor` → 16k 单声道 WAV，`src/utils/pcmCapture.ts`）：起录前回捞 400ms pre-roll 补首音节、20s 强制切段直接切缓冲（无重启缝隙）、段尾留 250ms 静音；每段 wav 直接上传/落盘，`RecordedSegment.format` 区分 wav/webm。内置转写引擎「本地・FireRedASR2（sherpa-onnx）」走常驻 Python 边车（`electron/services/asr-engines/local-sherpa-adapter.ts`，模型只加载一次、请求串行、只收 16k wav），本机实测 10s 音频热路径 ≈6.5s；本地引擎不需要 API Key。体检脚本 `scripts/local-asr-check.ts`。
- **转写交互修订（2026-11-20，任务 `11-20-transcript-memory-system`）**：停录**只保存不分析**（`wrapUpPhase` 去 analyzing），整理由用户发起并按记忆开关走 `auto`/`skip`；`TranscriptSegment.editedText/editedAt` 人工稿永不参与模型回填（`updateSegment`/`applyAnalysis` 字段白名单），显示/导出/分析输入/记忆注入/quote 校验/幂等指纹/发现出处/深挖全部走 `resolveSegmentText`；`TranscriptAnalysis` 增 `generatedAt/inputFingerprint/removedFindingIds/dismissedAt/clearedAt/lastSuccess`，运行/失败/取消保留上次成功，finding id 改内容+出处哈希使删除墓碑跨整理有效；结果区支持收起/关闭/清空/删单条/恢复；历史会话可编辑与整理（进度按 sessionId 路由 viewSession）；ASR 上传走队列（并发 2/退避重试/429 冷却），VAD 单段上限 20s、≥400ms 短语音保留标记、诊断计数落 `session.diagnostics`；提问新增 `transcriptContext/memoryContext`（`[T]/[K]` 命名空间，不借用 quotes/autoContext）。**跨书知识归 LLM Wiki**，`memory/global.json` 只是「不分书的全局认知」。详见 [实施记录](.trellis/tasks/11-20-11-20-transcript-memory-system/interaction-revision-implementation.md)。
- **阅读笔记与书籍索引（2026-11-18）**：**笔记**——AI 阅读选区「存为笔记」（`SelectionPopup.onSaveNote` → `bookmarkStore.addNote`，片段级、不按句去重）；书签页加合集统计条 + 类型筛选（全部/笔记/书签）+「导出全部」（`file:exportAllNotes` → `electron/utils/notesMarkdown.ts`，按书分组 Markdown）；笔记作为对话证据层 `AiChatPayload.notes` → `<my-notes>`（自带 4000 字符封顶，**不进 60000 丢弃链**），回答用 `[M1]`（`withCitationLinks` 第三条正则；notes 不落盘，重载历史后退化为纯文本）。**索引**——`atlas/<bookId>.json` 抽取人物/概念/术语 + 别名 + 章映射；本章面板挂大纲 `extra` 插槽；`<entity-cards>` 作对话背景层（2000 字符封顶，不参与引用编号，**不能走 sources 通道**：`parseSourceMetadata` 无 `[bookId=]` 标签会整条丢弃，且 `category='chapter'` 只留当前章）；正文搜索按别名扩展。设计讨论见 `docs/atlas-notes-design-2026-11-18.md`。
- **AI 阅读页自由缩放（2026-11-14）**：正文底部条 −/滑条/+（复用书架 `ui/ScaleSlider`，点击百分比小字恢复 100%；**不进顶栏**，右侧已有 8 个按钮）+ `Ctrl+滚轮`(5%/格) + `Ctrl++/-/0`(10%/步)，范围 50%–200%，localStorage 持久化（两版各自独立）；只缩放正文舞台（`.reader-stage` 注入 `fontSize=17×zoom px`），`ContentCard` 正文改 `text-[1em]` 继承、标题/`reader-paragraph` 的 em 自动跟随，`max-w-[38rem]` 列宽固定；**不用 CSS `zoom`/`transform:scale`**（虚拟列表 `offsetHeight`/`scrollTop`/`scrollIntoView` 坐标系会分裂），`ContentCards` 测量 effect 依赖加 `zoom` 以重测块高；`AiReaderView` 在听书/非 player 视图下 `hidden` 仍挂载 → hook 用 `getClientRects()` 判断舞台可见性防误触发。详见 `.trellis/spec/reader-zoom.md`。
- **两页空态视觉重构（2026-11-08）**：书架空态从满屏虚线框改为限宽引导卡（书脊装饰 / 格式胶囊 / 拖拽高亮），专辑 tab 与工具栏加分隔与底色；全库问答页头部改页面级标题、离线横幅改圆角提示卡、空态改为专属 `GlobalChatWelcome`（三张提问卡）、指定书行与输入区收成「检索范围 + 悬浮 composer」一组。**只在书架空态与 `variant === 'global'` 分支生效，书内侧栏 book 变体布局及全部逻辑 / IPC 零变更**；`tests/aiComponents.test.ts` 空态文案断言同步。
- **UI 语义 token 体系（2026-10-21）**：新增 `canvas / surface / fg / line / inverse` 五组语义色（Tailwind 键 ← CSS 变量 `--app-*`，支持 `/alpha`），暗色只覆盖 `html.dark` 变量、组件不再写 `dark:`；全库迁移 490 处硬编码色阶 + 630 处暗色变体（`bg-white`→`bg-surface`、`text-gray-400`→`text-fg-subtle`、`bg-black/5 dark:bg-white/5`→`bg-fg/5`、`dark:bg-dark-surface` 直接摘除）。新增 `ui/Button.tsx`（cva 变体），`globals.css` 拆为 `globals / ui-components / panel-surface` 三文件，动效时长收敛到 `--dur-fast/base/slow` + `--ease-out`。
- **UI token 门禁**：`npm run lint` 末尾跑 `scripts/check-ui-tokens.mjs`，拦 `text-gray-*` / `bg-white` / `dark:bg-dark-*` 与 `border-l-gray-*` 这类方向边框；白名单仅 `text-white`（主色按钮反白）、`bg-black/N`（遮罩）、`border-t-white`（遮罩上 spinner）、`from/to-slate-*`（占位渐变）。新增 UI 先看能否用语义类，写不出来再扩 token，别绕开门禁。
- **坑（已修，2026-11-08）：主色变量必须是空格分隔通道值** —— `--primary-rgb` 等原先写成 `79, 110, 247`，Tailwind 生成的 `rgb(var(--primary-rgb) / 1)` 整条声明无效 → 全应用 `bg-primary/text-primary/border-primary` 一直是透明的（表现为选中态白字浮在灰底、图标 hover 不变蓝、整页只剩灰）。改 `79 110 247`（空格）后恢复；CSS 里 `rgb(var(--primary-rgb) / 0.38)` 现代语法同样依赖空格格式。`--panel-rgb` 仍是逗号格式（配旧式 `rgba(var(--panel-rgb), a)`），两套别混。
- **浅色主题（2026-11-08）**：底图——内置 6 张预设全是深色夜景（平均亮度 28~53），浅色模式再压白也只能得到灰雾。新增 `resources/backgrounds/mist.jpg`「晨雾」（程序化生成的极淡冷白 + 蓝/青/紫柔光，亮度 223~245），`backgroundPresets.ts` 加 `mist` 预设；`AppBackground.tsx` 白罩下限按底色明暗自适应：浅色底图 ≥0.3（纹理可见）、深色底图 ≥0.82（防灰雾）。日常版 settings 指向 `mist`（原配置备份 `%TEMP%/ting-ear-env/settings-daily.backup.json`），开发版仍是原深色夜景图。语义色——按 AA 起调（fg `24 28 35` ≈15:1 / muted `90 98 112` ≈6.4:1 / subtle `133 141 153` ≈4:1），线色 `228 232 238`/`208 214 222`；浅色专用下限集中在 `panelSurface.ts`（面板不透明度 ≥0.86、正文遮罩 ≥0.9）与 `AppBackground.tsx`（底图白罩 ≥0.82、`ensureLightBase` 把亮度 <0.55 的 `fromImage` 深色缓存回退浅底），深色分支保持原行为；`panel-surface.css` 浅色用中性描边 `rgba(15,23,42,0.1)` + 更轻阴影，去掉正文白阴影防糊；`.lucide` 全局统一 `stroke-width:1.75`（CSS 覆盖组件里零散的 strokeWidth prop）。
- **坑（已踩）**：`tailwind.config.js` 块注释里禁止出现 `*/`（例如写成 `text-gray-*/bg-white`）——会提前终止注释，构建报 `Unexpected token, expected ","`，且错误文件指向 `katex.min.css` / `globals.css`，极难定位。
- **坑（已修，2026-11-08）：打包版托盘图标** —— `main.ts` 的 `createTray()` 读 `join(process.resourcesPath, 'icon.ico')`，但 `win.icon` 只把图标嵌进 exe、不会落到 `resources/` → `nativeImage.createFromPath` 拿到空图标，日志报「Tray 图标加载失败」。`electron-builder.yml` 的 `extraResources` 必须显式加 `{ from: icon.ico, to: icon.ico }`；已装目录可直接复制该文件，重启生效。另：全局快捷键 `CommandOrControl+Alt+Up/Down/P` 常被本机其它软件占用（Intel 显卡旋转等），注册失败不是应用 bug，WARN 已改为提示去「设置 → 系统 → 快捷键」改键或留空禁用。
- **正文表格增强（2026-10-18）**：EPUB/MD 表格块支持 `<caption>`（写进 `block.text` 首行，可检索/可降级）、`colspan/rowspan` 按网格展开并在渲染层还原跨格、超限裁剪显示 `truncated` 提示；`ttsSkip` 仍不朗读，句子/分章/ingest 契约不变。DOCX/PDF/HTML 无表格结构（DOCX 走 mammoth 纯文本）。
- 在线 Edge/千问/HTTP + 系统 Web Speech 临时兜底；引擎管理与导入导出可用
- **ErrorBoundary 错误页**：无红色 h1；主按钮「重新加载」`window.location.reload()`，次按钮「复制详情」写剪贴板；componentStack 收进 `<details>技术详情</details>` 对人隐藏
- **危险操作统一 `ConfirmDialog`**：`src/` 无任何 `confirm(`/`window.confirm` 调用；打开后 Tab 锁在框内，Esc/点遮罩关闭。系统设置危险区、KB 删源/删孤儿、删除专辑、清空对话/日志、全书大纲确认、数据迁移（带说明，不静默）全部走 `ui/ConfirmDialog`
- 清洗纯规则；音量 0~200%；封面 `COVER_STYLE_VERSION=v2-light`
- AI 阅读 A–F、共享右键菜单、连续阅读排版、章节标题去重、全局 focus-visible 已完成
- **文本可选**：AI 面板全域强制可选中（`data-ai-chat-host` 熔断 `user-select:text !important`）；听书正文/正文/大纲默认可选（正文有选区浮层）；侧栏与书架卡片（网格/列表）标题作者已放开选中（卡片外壳仍 `select-none`，保长按刷选与点击语义）；标题栏拖拽区/截图遮罩/播放控制条保持不可选
- AI 对话：学术强制按钮（`forceToolName`→第一轮指定函数 toolChoice）；暂停乐观取消（`isStreaming` 即时 false）；流式滚动即时 + `AssistantMarkdown` memo 消除 O(n²) 重渲染；prompt system 合并首位防 400；模型失败写 logs.json 抓原文；助手消息加左侧绿色边框+阴影区分用户消息；`AiChatPanel` 拆 selector 订阅防全量重渲染
- **工具强制调用已完成**：能力菜单合并为**一张列表**（默认自动调用 + 每行「强制」按钮，可多开），`aiStore.forceCallMode: ForceCallMode[]`（`book|nmem|web|academic`，新建对话复位）→ `payload.forceToolNames`；主进程 `normalizeForcedCaps`/`withForcedToolsEnabled` 强制时临时开启对应能力（不写回设置）、agent 池收窄、toolChoice 唯一=指定函数/多=required；书内检索固定开启；「记忆库」统一改叫「知识库（NMEM）」（设置 KB 页 Nowledge Mem → NMEM）；默认值 `chat.titlePolish=true`（新对话标题自动用 aux 引擎精修，规则标题兜底），`nmem.enabled` 保持默认开（默认能力全开）
- 正文虚拟化：ContentCards 的 JS 虚拟化（垫片+offsetHeight 测量+切片）独占；**移除 `.reader-block-virtual` 的 `content-visibility:auto`**（与 JS 虚拟化冲突，120px 占位经 :hover 滚动锚定引爆测量循环造成鼠标移动时正文跳动）；class 名保留但不设视觉属性
- **AI 阅读全文搜索（2026-08-26，同听书）**：顶栏 Search 按钮 + `Ctrl+F` 打开搜索栏（防抖 250ms 扫全句、计数/上一下一/返回/关闭，逻辑照搬 PlayerView）。跳转=`seekOnly(match)` 移动播放头——activeChapter 由 `currentSentenceIndex` 派生自动切章（只定位不朗读）——再轮询 `[data-content-cards] [data-sentence-index]` 精确滚动；正文是虚拟窗口渲染，目标句可能延迟进 DOM，轮询约 2s 兜底顺带滚向最近已渲染段逼出目标段。沉浸/切出自动关闭
- **大纲生成引擎（2026-09-17）**：大纲生成统一走 **aux 辅助任务引擎**（`aiHandlers` 的 `OutlineGenerator.getSettings` = `resolveEngine(...,'aux')`），设置里「大纲生成使用」独立下拉已删，任务分配只剩对话/辅助两格；`taskAssignment.outline` 已从类型与默认值移除，深合并按白名单丢弃遗留键。想省 token 就把辅助引擎指到免费档
- 大纲按当前章按需生成，缓存 **v4**（可读 v3～当前），产物 schema=3 纯文本内容简述（summary/summaryLength）；`ChapterOutlinePanel` 为唯一大纲 UI（默认收起，展开懒触发；旧 `ChapterOutline`/`SectionNav`/关系纵览 tab 已删）
- **AI 章节名（2026-09-13）**：**两个手动入口、无任何自动触发**——阅读页顶栏 Sparkles（带 ConfirmDialog）+ 书架右键「更多→AI 生成章节名」（直接执行）；收集/执行链路单点共享（`bookData.collectAiChapterTitleTargets` + `utils/aiChapterTitleRun`，书架 stub 书自动 loadFullBook）；`classifyChapterTitle` 五形态单点判定（chapterBuilder.ts，spec `.trellis/spec/chapter-title-kinds.md`）——AI 只处理 placeholder（未命名/全文/正文/全书）/part-suffix（原名（第N部分））/merged-join（A · B · C）三类，original 原章与 pseudo 纯编号第N部分**永不改**；主进程 `chapter-title.ts` 走 aux 引擎并发 2 生成 2-16 字标题（每章样本=开头 ~400 字），解析层**双形态防护**（整体+净标题都必须 classify=original）→ 幂等免费获得；落库走 `renameChaptersBatch`（一次 persist）；`chapterKey` 不含标题 → 大纲缓存/进度/书签零影响；契约 `AiChapterTitleGenerateRequest/Result`（preload↔global.d.ts↔handler 三方一致）
- TTS 内存预取缓存 LRU 上限 50 句；听书大章仅渲染当前句附近窗口
- 知识库 **整本**同步（非按章）；**纯手动**（导入/探针自动同步已移除）：入口=书架右键「同步到知识库」+ 批量栏「同步知识库」+ 设置「知识库」页行内。源名 `书名 [bookId=id]`（`parseSourceMetadata` 同时兼容旧前缀格式）；nmem 默认 `127.0.0.1:14242`。`IngestScheduler` 提供 `reconcile/removeFromRemote/deleteSourcesById/syncBooksById`，「知识库」页 **打开即看板**（本地 `kb:overview` 即时渲染 + 自动 `kb:reconcile` 补远程真实状态；`fingerprint` 内容变更检测 + 向量元数据兼容性 + 孤儿源），离线降级「nmem 离线」黄标。`syncBooksById` 带 skipped 语义（已最新不假报成功）；`getBookIngestStatus` 核对远程可出 `unknown`（横幅可 force 重传）。**nmem 在线状态只由健康检查决定**——检索 `done` 事件不再把 nmemStatus 置 online（防本地向量兜底成功造成假在线）。删书不动远程，手动清理
- 本地向量检索：双源 nmem‖local 并行 → **RRF 融合**（不比绝对分数，只比排名）；本地有进程内缓存、章节过滤、相对分数阈值；embedding 模型/维度变更须重建知识库（`VectorCompatError`）。嵌入引擎可选**本地 GGUF 进程内推理**（node-llama-cpp，见上「本地 GGUF 嵌入模式」）；当前激活嵌入引擎未切换，旧向量库仍以原远程模型为身份
- Electron 主进程 `fetch` 不读代理环境变量；**模型请求与嵌入请求走同一套传输自动路由**（`llm-caller.ts`：`resolveTransportOrder` + `withTransportFallback`（流式）/ `runWithTransportFallback`（一次性，嵌入与 `listModels` 共用））——有代理配置时先走代理、网络层失败自动落回直连（反之亦然）；按 host 记忆最近走通的通道 5 分钟（`transportMemo`，TTL `TRANSPORT_MEMO_TTL_MS`）。**只回退 `network_error` 且必须尚未产出内容**（已吐内容再换通道会重复输出；timeout 不回退，避免一次等待拖成两次）。服务端已应答（401/429/HTTP 错误）也写入记忆；全部通道失败时错误消息标注「已尝试本机代理、直连」。通道实现：模型侧 proxy=axios（显式传清洗后代理）、direct=Node `fetch`；嵌入侧两条都走 axios（`axiosProxyOption()` / `axiosDirectOption()` 的 `proxy:false`，禁掉 axios 隐式读 env）。**坑（已修）**：旧版只要 env 有合法代理就无条件走它、失败即抛——模型请求连直连可达的站点都连不上（报 `Client network socket disconnected before secure TLS connection was established`），嵌入请求同样整批失败且无回退，且错误里看不出在走代理。**坑（实现）**：`runWithTransportFallback` 内不能中途 `return`（会触发 generator 的 `return()` 跳过成功记忆写入），必须完整消费迭代器
- 智谱旧别名 `GLM-4.7-Flash` → 请求层映射 `glm-4.7`
- **联网搜索 = 注册表驱动的通用能力层 + 用户可自定义渠道**（2026-10-16 重构收尾）：`src/searchProviders.ts` 是**唯一源清单**（元数据 + 额度说明 + 申请入口 + 顺序 + 声明式插槽 + 各状态徽标文案），渲染层与主进程共用。`electron/services/search/`：`chain.ts`（`runSearchChain` 串行回退 + `attemptProvider` 单源执行 + 逐源 `SearchDiagnostic` + `resolveAdapter`：内置源查表，`custom:` 前缀走通用适配器）、`health.ts`（11 状态 + TTL 熔断 + 半开，**进程内，重启即清**；`resetSearchHealth(id?)` 供免重启清除）、`errors.ts`（`SearchChannelError` + 码表分类 + Key 打码）、`config.ts`（`webSearchConfigs`/`webSearchCustomChannels` 配置桥）、`probe.ts`（按源 id / `'all'` 探测，**不走回退链**避免假绿灯；自定义渠道按定义现造 meta 复用同一探测）、`providers/<id>.ts`（适配器四件套 + 可选 `runWithRotation`；`custom.ts`=通用自定义渠道适配器）。**内置 5 源**：`tavily`（1000 credits/月、1 credit/次、中文实测优秀 → auto 链第一）、`doubao`（豆包搜索/火山方舟，`defaultPriority=15`；联网资源每月 2 万次免费 + 豆包搜索 500 次/月）、`firecrawl`（1000 credits/月、搜索 2 credits/10 条、`country:CN`、**可免 Key 低速用**）、`ollama`、`ddg`（免 Key 兜底）。**智谱搜索源已于 2026-10-16 完全移除**（不是 retired，代码/Key/引擎下拉/`zhipuApiKey` 等字段全删，读入即丢弃；对话模型侧的智谱别名 `GLM-4.7-Flash`→`glm-4.7` 与 `llm-caller` 的 thinking 下发保留不动）。秘塔/博查**评估后不引入**（贵/需充值）。**豆包三档实测（同一 Key，`docs/doubao-search-integration-prep-2026-10-16.md`）**：fast=联网内容插件 + `thinking:{type:'disabled'}` + `limit=clamp(maxResults,1,20)` → **7.6s**、output 342 token（默认）；deep=`sources:['doubao']` + 默认思考 → 28~57s、8 条引用。**计费（2026-10-17 依官方计费页核实）**：联网内容插件的「联网资源」**每月 2 万次免费**、超出 4 元/千次；豆包搜索 Custom 版**主账号 500 次/月**（均每月 1 日重置，按主账号维度共享、不专属于某个 Key）；模型 token 另计（lite 输入 0.8/输出 2.7 元每百万，快速档单次 ≈0.005 元）；头条/抖音/墨迹垂类资源 6 元/千次且无免费额度（我们不接）。`limit`/`max_keyword` **只对插件形态生效**（Custom 版官方明文忽略）；`max_tool_calls` 必须放顶层（塞进 `tools[]` 会 400 `unknown field`）；两档都不支持 `caching` 参数；联网内容插件限 5 QPS 账号维度。⚠️ **`sources:['doubao']` 与 `thinking:{disabled}` 同发必 403**（实测三次），故 deep 档绝不下发禁思考；`annotations` 会返回**完全重复的同 url 条目** → parse 必须按 url 去重；`usage.tool_usage.web_search`（明细键名两种档位都是 `search_engine`）。**用户自定义渠道**（`webSearch.customChannels[]`）：填地址/方法/Key/请求体模板（`{query}`/`{maxResults}` 占位）+ 结果字段点路径即可接入自建 SearXNG、内网检索网关；与内置源**共用**顺序/健康/熔断/导出导入（`buildCustomMeta` 现造同形状 meta）。归一化硬规则：id 必须带 `custom:` 前缀、**URL 只放 http(s)**（挡 `file:`/`javascript:`）、未知字段丢弃、`timeoutMs` 钳 2s~60s。**顺序单点**：`resolveProviderOrder(configs, customChannels)` = UI 展示顺序与 auto 链尝试顺序的同一份派生（`defaultPriority` 为默认值，`providers[id].priority` 为用户覆盖；`moveProvider` 上移/下移按相邻交换后连续赋权，不产生 1/2/3 与默认值混排）。**渠道健康看板**（`ProviderHealthPanel`）：只读进程内状态（不打网络、不花钱）→ 每源状态徽标/上次时间/耗时/credits/跳过原因 + 「清除熔断」按钮（IPC `ai:search:health` / `ai:search:health:reset`）。**渠道配置导出/导入**（`searchChannelBundle.ts` + `settings:export-web-search`/`settings:import-web-search`）：只搬渠道字段（Key/baseUrl/启用/顺序/自定义渠道），`kind`+`version` 校验、白名单过滤；导出前 ConfirmDialog 提示含明文 Key，导入前 ConfirmDialog 提示将覆盖、**只回传不落盘**（合并交渲染层，沿用「未保存不写盘」语义）。**插槽去硬编码**：`ProviderCards.tsx` 的 `engineSelect`/`modeSelect`/`scrapeOption` 一律按 `meta.slot.settingKey` 读写 `webSearch`，组件不认识任何具体源（新增带下拉的源零 UI 改动）。**坑（已修）**：①HTTP 头查找大小写敏感 → `Retry-After` 读不到、限流退避失效；②健康快照剥掉 `until` → 瞬时熔断对 auto 链完全失效；③熔断跳过的源若不进诊断，用户看不到「为什么没用它」；④适配器吞掉错误 → 编排层不知该熔断；⑤`HTTP 200 + {error:{code}}` 的检查必须放在 send **包装器**上（否则注入 send 的探测/测试绕过它），且必须是 `error` 真值（防成功体带 `error:null` 被误伤）。成本护栏：Tavily 固定 `basic`、Firecrawl 默认不抓正文、auto 每次只打**一个**付费源不并发、诊断日志记每源 `creditsUsed`；豆包提示词硬限制「只列来源清单」。测试：`tests/doubaoProvider.test.ts`（四件套 + 形态矩阵 + 去重 + credits）、`tests/customChannel.test.ts`（白名单/协议限制/请求模板/解析/错误分类）、`tests/searchChannelManage.test.ts`（顺序单点/上移下移/熔断重置/导出导入回环）
- **外部信息源**（设置 → 工具）：UI 按意图收敛为「网页 / 论文」两条入口，搜索源卡片由注册表自动渲染（`ProviderCards.tsx`），论文源（Semantic Scholar / SciVerse）不在注册表内、单独入口；MCP 为通用自定义服务（stdio/HTTP），**Zotero 预置模板已删**（旧 `zotero` 配置加载时自动清理，`REMOVED_MCP_TEMPLATE_IDS`）。**坑（已修）**：`healMcpServerConfig` 不再把「HTTP+空 URL」静默改回 stdio——保留用户选择的 transport，由 `isMcpServerConfigured` 明确报「HTTP 传输需要填写 URL」。DDG lite 跳转链接 `uddg=` 解码 + 超时 8s（国内不可达时快速失败）。对话栏胶囊：书内 / 记忆库 / 联网 / 学术 / MCP。学术默认关；auto 模式不预检索论文，需要时模型调 `academic_search`
- 背景设置 4 段：选「无背景」即关（无启用复选框）；删除自定义图落到无背景有效态（`presetId:null`+`enabled:false`）；「取自底图」在无背景时禁用并提示。旧 `fit/overlayColor/panelColor` 读入时静默丢弃，`panelEffect` 仅兼容 frost
- 主题色设置已移除：固定太古蓝 `#4F6EF7`（`globals.css` 静态变量；旧 `settings.themeColor` 读入即丢弃）。实心 `bg-primary` 按钮图标/文字统一 `text-white`（旧 `--on-primary-rgb` 变量已无引用）；侧栏选中态 `nav-item-active` 本身是 `text-primary`，图标随 `currentColor`
- **历史状态归档**：2026-08～10 的性能/存储/对话模式/工具结果保真记录见 `.trellis/spec/status-archive.md`。
- MOBI 依赖本机 Calibre；**PDF 仅文字层**（扫描版需 OCR，导入会提示）；不要把书籍/API Key/日志/缓存提交 Git
