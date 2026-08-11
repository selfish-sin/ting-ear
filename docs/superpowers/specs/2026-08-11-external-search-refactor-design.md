# 外部搜索与外部信息源重构设计（总览）

> 日期：2026-08-11  
> 目标：收敛「联网 + 论文 + 本地文献」的臃肿配置，保留有效能力、消除死物，并为后续扩展留好结构。  
> 依据：用户「不想看一堆英文名词/供应商排队」「要有效、有痕迹、可扩展」的反馈。

---

## 1. 目标

- **用户看到「要什么」，不是「用哪家」**：设置和对话栏只暴露意图（书内 / 外部 / 论文），供应商选择自动化。
- **每类信息一个可靠入口**：网页、论文、我的文献库、正在读的书，四者界限清晰，可单独开关。
- **删掉死物与重复**：无运行时装置的配置项、重复渠道、双路径并存，全部收敛。
- **保证「有效 + 有痕迹」**：用了哪个源、是否成功、引用哪条，对话里可见。
- **保留可扩展性与预设推荐**：未来加新渠道/预设时，不改大结构；推荐用中文说明，不堆英文。

---

## 2. 当前状态（获得的信息）

### 2.1 数据源与通道现状

| 类型 | 实现方式 | 现状 |
|---|---|---|
| 书内检索 | nmem 远程源 + 本地向量（RRF 融合） | 核心，保留 |
| 联网搜索 | 内置 HTTP 直连：Ollama Cloud / 智谱独立搜索 / DuckDuckGo，auto 回退 | 保留，结构合理 |
| 学术搜索 | 内置：Semantic Scholar（S2，免费可免 Key）+ SciVerse（需 Token） | 保留但收敛为一个「论文」入口 |
| 我的文献库 | **MCP**：预置模板 `zotero`（uvx zotero-mcp），默认关闭 | 用户未用、未装 Zotero 时应关 |
| 偏好外部源 | `customSources`（AiExternalSourceConfig） | 仅设置页编辑，无运行时消费 → **死物** |
| zhipu-native | 历史「智谱原生 tool」选项 | 已被 HTTP 搜索取代，代码中兼容映射 → **死物** |

### 2.2 管道与流程（全开时）

- 主路径（agent）：`AiService.chat` → 分类问题 → `collectTools` 收集内置工具 + MCP 工具 → 模型自主 `tool_call` → 执行 → 回填 → 再答（最多 `maxToolRounds`）。来源/工具痕迹由 `ai:chat:sources` 下发。
- 旧路径（prefetch）：无工具或 mode=prefetch 时，宿主先并行做联网/学术检索再注入 prompt → 单次生成。行为与 agent 不一致，用户难预期。
- 预算守卫：总字符 60000，超限按序丢 chapterFullText → webResults → readerContext（证据/历史保留）；**静默丢弃无界面提示**。

### 2.3 已识别死物与冗余

- **代码**：`resolveWebSearchBackend`、`buildWebSearchTools`（webSearch.ts 与 aiProvider.ts 两份）、`buildWebSearchToolsForEngine`、`WEB_SEARCH_BACKENDS`（webSearch.ts 元数据）、`webSearch()` 旧签名。
- **设置**：`customSources` 全链路（类型 + normalize + UI 编辑卡）、`zhipu-native` 选项、联网/学术多卡片多 Key 的臃肿布局。
- **运行**：每轮 `refreshTools` 会尝试拉起启用的 MCP（如 Zotero）；未装 Zotero 时失败耗时且无有效工具，仅记 `MCP 部分失败`，**每轮对话先卡**。
- **学术双工具**：`semantic_scholar` 与 `sciverse` 平级暴露给模型，易同时调用、来源重复。

---

## 3. 设计

### 3.1 信息源分类（唯一权威）

| 意图 | 入口 | 实现 | 备注 |
|---|---|---|---|
| 书内 | search_book | nmem + 本地向量 | 不变 |
| 外部（网页） | web_search | Ollama/智谱/DDG，auto 择优 | 保留；zhipu-native 删除 |
| 论文 | 单一「学术」工具 | 内部：S2 默认，SciVerse 可选补充 | 模型只见一个工具，后端内部选 |
| 我的文献库 | MCP（如 Zotero） | 预置模板 + 启用开关 | 未装依赖时默认关并给说明 |

界面文案一律用中文意图：例如「外部（网页）」「论文（免费论文库）」「我的文献库（需装 Zotero）」；不出现 Ollama/S2/SciVerse 等名词（高级区除外）。

### 3.2 设置与对话栏瘦身

- **设置「外部信息」区**：仅总开关 + 「网页」「论文」「我的文献库」三条；Key 填写收进对应条目下的「高级/配置」。`customSources`、`zhipu-native` 删除。
- **对话栏胶囊**：书内、外部、论文、MCP（文献库）。MCP 胶囊在「仅启用了一个会失败的 MCP」时可置灰 + 悬浮说明（如「需安装 Zotero 与 uvx」）。
- **保留**：`webSearch.prompt`（联网提示词）、`maxResults`；默认值对齐：联网 auto、论文默认开 S2。

### 3.3 管道与流程优化

- **单一路径**：保留 agent 工具循环为主路径；prefetch 仅在「明确不支持工具」的引擎场景作为可选 fallback（或后续评估后删除）。
- **学术工具合并**：模型侧只注册一个 `academic_search`；主进程内部按配置调 S2 或 S2+SciVerse，结果统一格式与来源标记。
- **MCP 不阻塞**：`collectTools` 中 MCP 工具收集改为短超时 + 失败缓存，避免每轮都等拉起；失败信息写入检索错误日志，不进主流程。
- **痕迹**：保留现有 `sources` / `webSources` / `toolTraces`；增加「本轮未调用任何工具」的轻量提示（可选）；预算守卫丢层时在调试/日志中记录被丢的层名。

### 3.4 死物清理清单

- 删除：`zhipu-native` 选项及兼容映射、`customSources` 全链路、`resolveWebSearchBackend`、`buildWebSearchTools`（两处）、`buildWebSearchToolsForEngine`、`WEB_SEARCH_BACKENDS`、`webSearch` 旧签名、tool-registry 中与 ai-service 重复的 `findZhipuConfig/findOllamaConfig`（抽到一处共用）。
- 统一：学术搜索对外一个工具名、一个开关；设置 UI 大幅收缩。

### 3.5 可扩展性与自定义

- **渠道注册（后续）**：网页/学术后端可用统一描述（id、中文名、是否需要 Key、申请地址、是否免费、推荐语），设置页由描述驱动渲染；新增渠道时只加描述与实现，不改 UI 骨架。
- **MCP 预设表**：保留「预置模板」机制（当前仅 Zotero），后续可加常用预设（如文件系统、笔记）；每项带中文用途说明与「需要本机安装 X」提示。
- **推荐渠道预设**（文案简短，面向用户）：
  - 网页：默认 auto；可注「有付费 Key 时自动优先质量更好的渠道，无 Key 用免费兜底」。
  - 论文：默认开免费论文库；可注「如需中文社科更多结果可再开第二来源（需 Token）」。
  - 我的文献库：仅当「已装 Zotero 且装了 uvx」时建议开启；否则保持关闭。

### 3.6 预设与推荐（简表）

| 场景 | 推荐配置 | 一句话 |
|---|---|---|
| 只问书内 | 书内开，外部/论文关 | 不联网、只看这本书 |
| 日常问答 + 补背景 | 书内 + 外部（auto） | 书为主，外面事实兜底 |
| 查论文 | 书内 + 论文（免费论文库） | 论文走学术入口 |
| 用 Zotero 的文献 | 书内 + 我的文献库 | 需先装 Zotero + uvx |

---

## 4. 实施顺序（建议）

1. 清死物：删 zhipu-native、customSources、deprecated 函数、旧签名、重复 find*Config。
2. 学术收敛：模型侧合并为单一学术工具，内部 S2 为主、SciVerse 可选；设置 UI 合并为一条「论文」。
3. MCP：默认不启用 Zotero 模板；启用时检测依赖并给中文提示；缩短 MCP 刷新超时、失败缓存。
4. 设置与对话栏：按 3.2 瘦身，文案全部中文化。
5. 管道：prefetch 仅保留为无工具引擎的 fallback（或评估后删）；预算丢层加日志/可选提示。
6. 同步更新 `CONTEXT.md` 中「AI 对话 / RAG / 工具调用 / MCP」小节与测试清单。

---

## 5. 验收要点

- 设置里不再有：zhipu-native 选项、偏好外部源（customSources）编辑卡。
- 对话栏仅见：书内 / 外部 / 论文 /（可选）我的文献库；文案为中文。
- 问「书里…」时，若模型只调 search_book，则来源只有书内 [N]；问「论文…」时来源只有论文条目，无多余网页来源。
- 未装 Zotero 时，对话不再因 MCP 刷新而明显卡顿；日志可见「MCP 未启用或不可用」。
- `npm run typecheck`、`npm test`（重点：`webSearchService`、`toolAgent`、`aiSettingsPanel`、`ragComponents`）通过。
