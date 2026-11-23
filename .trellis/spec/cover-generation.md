# 书籍封面生成规格（程序化 / AI）

> 来源：2026-11-23 任务 `11-23-ai-book-cover`。以后加生图源、改封面视觉、动 `coverSource` 语义前必读。

## 两条链路

| 链路 | 入口 | 产物 | 来源标记 |
|---|---|---|---|
| 程序化 | 右键「重新生成封面」/ 设置「重新生成全部封面」/ 缺失兜底 | canvas 浅色纸张版式（`COVER_STYLE_VERSION`） | `auto` |
| AI | 右键「AI 生成封面」/ 设置「AI 生成全部封面」 | AI 插画（overlay 叠字 / native 整图） | `ai` |
| 用户上传 | 点封面选文件 | 原图 | `custom` |

`src/utils/coverSource.ts` 的 `shouldAutoManageCover` 是「谁归程序化批量重画」的**唯一判定**：
只有 `auto`（含缺省）算。新增来源必须先改这里，否则会被「重新生成全部封面」洗掉。

## 生图源 = 注册表，不是单个 baseUrl

`src/coverProviders.ts` 是**单点清单**，渲染层与主进程共用。各家协议差异必须按源声明：

| 源 | 尺寸字段 | 响应 |
|---|---|---|
| SenseNova | `size` | `data[].b64_json` |
| 硅基流动 | **`image_size`** | **`images[].url`**（1 小时有效） |
| 智谱 | `size` | `data[].url` |

- 尺寸字段名写错**不会报错**，服务端会忽略并给方图 → 封面比例错。新增源必须填对 `sizeField`。
- 不支持 `response_format: b64_json` 的源带上会 400 → 由 `supportsB64` 决定发不发。
- GPT Image 2.x（按模型名 `gpt-image-*` 识别，不按源）：`response_format` 是退役参数
  （模型总是返回 b64），发了可能 400，必须跳过；`quality` 默认 `auto` 会按模型降档，
  封面要显式发 `quality: 'high'`（否则细节与字形明显更差）。
- **`stylePrompt` 留空 = 自动**（2026-11-23 定稿）：配置里不预填默认模板，空值由
  `buildCoverPrompt` 套 `DEFAULT_COVER_STYLE_PROMPT` / `DEFAULT_COVER_NATIVE_STYLE`。
  预填会让模板升级永远到不了用户（旧禁令串实测卡死了 native 模式）。`LEGACY_COVER_STYLE_PROMPTS`
  原样命中时在 `normalizeCoverImageSettings` 里清空，归为自动。
- 设置页字段语义：**「画风（可选）」只负责画风**，题材/主体/构图/光线/配色由 aux 简报提供；
  留空时简报全量拼入，填了画风则只保留书名与内容意象，简报视觉字段不叠加。
- 只返回 url 的源必须立刻下载转存（临时链接会过期）。
- 解析层统一容错：`data[].b64_json` → `data[].url` → `images[].url`；落盘前用 magic 校验，
  绝不把 JSON 错误体写成 `.png`。

## 多引擎卡片（2026-11-23 追加）

封面配置与对话/嵌入引擎**同形态**：`ai.coverEngines: AiCoverEngine[]` + `ai.coverActiveId`。
每张卡是一份完整的 `AiCoverImageSettings` 加 `id/name`，可添加、编辑、删除、设为默认。

- `resolveCoverEngine(ai)` 是「当前生效卡」的**唯一解析点**：按 activeId 找 → 找不到回落第一张 → 再找不到回落默认卡。
  主进程 `cover:aiGenerate`、系统页批量校验都必须走它，禁止直接读 `settings.ai.coverImage`。
- 旧单卡 `ai.coverImage`（上一版已发布到日常版，可能存着用户填的 Key）由 `normalizeCoverEngines` **懒迁移**成第一张卡：
  新列表非空时一律以新列表为准，旧字段只填空缺，绝不覆盖多卡里的 Key。
- 默认卡的 `enabled` 决定书架 AI 封面入口是否可用；`testAiCover(draft)` 用**当前编辑卡**的草稿，
  不要求先设为默认。删默认卡时自动落到剩余第一张，至少保留一张卡。
- 新增生图源 = `coverProviders.ts` 加一条元数据；新增一张生图引擎卡 = 用户填不同 Key/模型，两者是不同维度。

## 画面意象：提示词必须呼应书的内容（2026-11-23 追加）

**不要**把「不含任何文字、水印、logo…」这类禁令堆进用户看到的默认风格提示词——
那既不优雅，也和书的内容无关。约定：

- `DEFAULT_COVER_STYLE_PROMPT` / `DEFAULT_COVER_NATIVE_STYLE` 只写**想要什么画面**（题材呼应、光影、构图、气质）。
  负向约束不进正向 prompt，按源分流：支持 `negative_prompt` 字段的源发字段，其余源用纯正向描述
  `COVER_POSITIVE_SURFACE_HINT`（Runway/Google/xAI 官方均指出否定描述可能出反效果）。
- 书没有简介字段，内容线索取 **章节标题（过滤「第N章」后均匀抽 8 个）+ 全书多点抽样正文**（开头/1/4/1/2/3/4 各 5 句、每段 ≤140 字）。
  只读开头会让版权页/序言/致谢带偏题材判断，这是刻意修掉的短板。
- `electron/services/ai/cover-concept.ts` 用 **aux 引擎 + `collectStreamText`** 一次输出**十三行**：
  画面十一行 `题材：`（一个词）/ `概念：`（视觉隐喻，只做判断，不进 prompt）/ `人物：`（书中核心的历史/思想/文化人物，
  姓名 + 时代装束或肖像形式，如「黑格尔，19 世纪学者装束的铜版肖像」「斯大林，军大衣侧影的石版画」；
  **只画公共领域历史人物或家喻户晓的经典角色，不画当代在世名人**，没有就留空；允许 1 主 1 辅两个人物）/
  `主体：`（唯一主焦点，具体人物、物件或场景）/
  `辅助元素：`（两到三个与本书内容强相关的具体意象，如手稿、烛台、书脊、铁轨，烘托主体、不喧宾夺主）/
  `场景：`（地点 + 年代 + 环境，必须具体可画，如「19 世纪海德堡的旧书房，木地板与高窗」）/
  `氛围：`（情绪基调，两三个词）/ `媒介：`（铜版画、木刻、古典油画等，统一质感；不确定留空）/
  `构图：`（主体位置 + 标题安全区）/ `光线：` / `配色：`（两三个颜色词），再加 `书名：` / `作者：` 两行
  （作者可含译者，见下方文字策划）。输出上限 2000 tokens（思考型模型也算预算），作者行在最末，别调小到截断。
  **题材、主体、人物、辅助元素、场景、氛围、媒介、构图必须由 aux 探查书内容得出，禁止用书名关键词表穷举**（用户 2026-11-23 明确否掉）。
- **多样性引导**（2026-11-24 加，替代禁止式措辞）：翻查 26 份历史缓存发现，主体并不全是书，
  但场景几乎都写成「旧书房/高窗/木桌」、媒介清一色铜版画、辅助元素反复是手稿/羽毛笔/烛台/烟囱。
  因此系统提示词改成正向指引：优先该领域独有物证，同题材也换一组表现物，书籍/纸张/书房
  属于书籍史、阅读、出版或档案类主题。aux 返回后 `looksBookishCliché` 命中（≥2 个书籍词，
  或出现书房/书屋/书桌/图书馆）则**换一组重试一次**；仍命中则 `sanitizeBookishBrief`
  清掉 subject/motifs/scene/imagery 里的书籍段（concept 只展示、不进 prompt，保留）。
  缓存版本 `CONCEPT_FORMAT_VERSION=12`，旧套路缓存自动失效。
- **环境轮换**：每个艺术方向带 `environments`（4 个该方向的典型环境，场景方向另有兜底库）。
  `buildCoverPrompt` 对非场景方向用方向环境库按 `书名|作者|方向` 哈希选一个，
  不再照搬 aux 的「旧书房」；只有场景方向以书里的现场为主。这是打破「每张都像同一间书房」的关键。
- 按书缓存到 `covers/ai-concept/<bookId>.txt`：首行内容指纹，正文是 JSON；指纹含 `CONCEPT_FORMAT_VERSION`，
  改输出结构时 +1，旧缓存自动重算。模型没按格式时，退化为「取最长一行当意象」。
- aux 未配置/失败 → 规则降级（章节标题拼线索，无题材/配色），**绝不因此让 AI 封面失败**。
- 意象必须参与背景缓存键；人物、辅助元素、场景、氛围、媒介变化也要换图
  （`briefKey` 已含 genre/subject/figures/motifs/scene/mood/medium/composition/lighting/palette），
  `COVER_PROMPT_VERSION` 也参与 `covers/ai-bg/` 键，改模板/拼装后旧图自动失效。
- 意象抽取 prompt 明确禁止输出书名/作者/「封面插画」等元词；文字仍由程序叠加。
- `concept` 是隐喻（只展示、指导判断），`imagery` 是进 prompt 的具体画面；**prompt 永远用 `imagery`**，
  把隐喻塞进去模型会字面去画「守着被遗忘的店」这类句子。
- 封面文字策划（2026-11-23 定稿）：**书名/作者是语义问题，交给 aux 判断**。规则层只做两件事：
  1. 预处理（`preprocessCoverTitle/Author`）：去扩展名与最外层书名号；占位作者（未知作者/佚名/—/Administrator）→ 空；
  2. 安全闸门（`pickCoverTitle/Author`）：AI 可纠错、不可换书——原标题像垃圾（文件名/乱码/超长）才接受 AI 建议，
     否则要求字符相似度 ≥ 0.5；作者缺失时接受 AI 补的干净署名，存在时只接受相似写法。
  **不要再堆细则**：2026-11-23 曾把下划线分段、译者段、来源站黑名单、版本词清理写成 ~200 行正则，
  互相误伤（「彭姝祎」被当作者），还漏掉最常见的「标题_作者_译者_扫描版」。aux 提示里直接说明
  「书名可能来自文件名，请拆出真正的书名与作者」，用模型解决而不是正则。
  AI 不可用时的兜底仅 `fallbackCoverText`：首个下划线前当书名、后续段第一个 2–6 字中文当作者。
  最终值经 `displayTitle/displayAuthor` 返回渲染层，prompt 与叠字共用同一份，不允许两层各算一套。
- 题材与配色只在**用户未自填风格提示词**时叠加进 prompt；用户自填时完全以用户为准。

## 两种文字策略（`AiCoverImageSettings.textMode`）

- `overlay`（默认）：AI 只画背景。书名以**主题线索**出现（`为「X」创作封面背景`），
  画面约束用纯正向描述，否定词只走 `negative_prompt` 字段（按源支持情况）。文字由 `generateAiCoverDataUrl` 叠加。
- `native`：书名交给模型画。prompt 必须显式给 `书名：「X」；作者：「Y」` + 「只出现这两处文字、不得错字缺笔」；
  渲染层用 `generateNativeCoverDataUrl` **只裁切不叠字**。
- `native` 只建议配文字能力强的源/模型（注册表 `textRendering: 'strong'`，如 CogView-4、Qwen-Image）。
  UI 对 weak 源给黄色提示但**不拦截**（用户可能手填了更强模型）。
- 两种模式的 prompt 与缓存键必须分开：`textMode` 参与背景缓存哈希。
- native 不拼简报里的 `构图`：书名位置由模板定（居中偏上），再要求「标题区留在下方」会自相矛盾。

## overlay 叠字版式（2026-11-23 追加）

纯函数在 `src/utils/coverLayout.ts`（不碰 DOM，node 可测）：`splitTitle` / `resolveTitleLayout` /
`splitAuthorParts` / `avoidOrphanLine`；绘制与字号自适应在 `coverGenerator.generateAiCoverDataUrl`。

- **标题**：按 `：` / `:` / `——` 拆主副标题。主标题按 `titleLayout` 排：
  `auto` = 无副标题且 2–6 个汉字时竖排，其余横排；`horizontal` / `vertical` 为显式选项，
  竖排放不下（字数 × 字号超出标题区）时自动回落横排。
- 竖排：逐字右侧纵排，字号 28→12 自适应，右侧一条金色细线做落点。
- 横排有副标题：主标题 600 字重、副标题 0.5 倍字号 400 字重，中间加一条与主标题等宽的金色分隔线，
  整体在标题区垂直居中；换行后末行单字时从上一行借字（防孤字）。
- **压暗**：先采样背景平均亮度，再决定 scrim 强度（亮插画压得更深、暗插画不压成黑块），叠加暗角与细微颗粒。
- **底部信息带**：52px，由「实色块」改为渐变压暗 + 1px 金色细线，压住免费档水印；
  作者与译者用 `splitAuthorParts` 拆开——作者居中一行，译者更小、右下角，只有一段时居中。
- **标题位置轮换**（2026-11-24 加）：`CoverArtPlan.titlePlacement` 三档 top/middle/bottom，
  按 `seed|title` 哈希稳定、重新生成时随机；`titleRegion` 把标题区映射到上/中/下三段，
  横排、竖排、文字即图形、程序化封面全部遵守，避免所有封面标题都贴顶。
- `titleLayout` 贯通：`AiCoverImageSettings.titleLayout` → `normalizeCoverImageSettings` →
  设置页下拉（仅 overlay 模式显示）→ `cover:aiGenerate` 返回 `titleLayout` → 渲染层绘制。
  native 模式不叠字，该设置不生效。

## 艺术方向与取景（2026-11-23 追加）

**要解决的问题**：只靠 aux 给一个主体，结果几乎所有封面都在相似位置放一张人物肖像。

- `src/coverArtDirections.ts`（纯函数）提供两个正交维度：
  1. **艺术方向** 10 种：人物肖像 / 双人对谈 / 剪影负空间 / 静物特写 / 场景叙事 /
     符号图形 / 档案拼贴 / 框景门廊 / 局部特写 / 光影剧场。每种声明表现物来源
     `source`（figures / motifs / scene / subject）、叙事指令、光线、媒介、配色。
  2. **取景** 6 种：左侧三分 / 右侧三分 / 下方居中 / 中心特写 / 远景小主体 / 对角线。
- 选择规则 `pickCoverArtPlan`：
  - `artDirection: 'auto'`（默认）+ 普通生成 = 按 `bookId|书名|作者|简报素材` 哈希**稳定**选择，
    同一本书缓存可命中，不同书自然轮换出不同表现物；
  - 用户点「重新生成」（`ignoreCache`）= `variation: 'random'`，随机换方向与取景；
  - 用户显式指定且当前简报有对应素材 → 尊重指定；素材不匹配则回到稳定轮换，不强行套用。
- **人物不再默认出现**：方向来源不是 figures 时，prompt 不写人物、意象也改用
  motifs/scene/subject，不再把 aux 的人物意象写回画面。
- 方向自带构图/光线/媒介，**覆盖**简报里容易重复的同类字段；取景短语与方向结构拼成
  新的构图行。这样同一本书重新生成也能得到明显不同的版式，而不是只换配色。
- `artDirection` 贯通 `AiCoverImageSettings` → 设置页「艺术方向」下拉 → `brief.artDirection`
  + `brief.framing`；两者都参与 `briefKey`，换方向/取景即换背景缓存。
- **生图失败换源**：`cover:aiGenerate` 在活动卡失败后，自动尝试其他「已启用且就绪」的卡
  （最多再试 2 张）；每张失败都写 warn 日志，全部失败才回传最后一次可读错误。
  返回的 `textMode/titleLayout` 取实际成功的卡，避免两卡配置不同时渲染层判断错。

## 成品设计语言（2026-11-24 追加）

`src/coverRenderStyles.ts`（纯函数）负责「怎么呈现」，与艺术方向（画什么）正交。
`ai.coverEngines[]` 新增 `finish` / `titleStyle` / `seriesDesign` 三个字段，均参与
`cover:aiGenerate` 返回，渲染层照返回值绘制，不二次读配置。

- **双色孔版** `finish: 'duotone'`：背景绘制后按像素亮度映射到一组双色
  （`DUOTONE_PALETTES`，8 组），再叠 4px 细网点（multiply）。默认 `natural`。
- **系列化配色** `seriesDesign: true`（默认）：双色种子用 `coverSeriesKey(author, title)`，
  同作者/同丛书前缀共用一套颜色；关闭后按书名取色。
- **文字即图形** `titleStyle: 'artistic'`：书名放大到 76→26px，用离屏 canvas 以文字做
  `destination-in` 遮罩，字内透出 AI 插画纹理，再描暗边；长标题放不下自动回落经典叠字。
- **程序化生成**：`artDirection: 'generative'` 是特殊值（不在 `COVER_ART_DIRECTIONS` 里，
  auto 永不选中）。`cover:aiGenerate` 直接返回 `{ generative: true }`，**不检查 Key/不调生图**；
  `aiCoverRun` 改调 `generateGenerativeCoverDataUrl`，用书名/作者种子画章节柱、句子波形、
  弧线再叠字。零 API 成本，也是无 Key 时的兜底方案。
- 新增设置项在「封面插画」卡片：成品质感 / 标题风格 / 系列化配色；艺术方向下拉额外提供
  「程序化生成（不调用生图服务）」。

## 缓存与成本

- 背景缓存：`covers/ai-bg/<sha1(model|size|style|textMode|title|author)[0:16]>.png`，原子写。
  改任何一项都视为新封面，不需要手动清目录。
- 同一缓存键的并发请求走进程内单飞（批量里连点两次不重复扣额度）。
- 失败**不静默退回程序化模板**：AI 封面是用户主动操作，静默替换等于骗人；必须回传可读错误并保留原封面。

## 来源必须落索引

`cover:save(bookId, dataUrl, source)` 除了写 PNG，还必须调 `LibraryStorage.updateBookCover` 写
`library/index.json`。原因：书架里多数书是未加载 stub，渲染层 `updateBook` 对 `!sentences.length`
只改内存不落盘；不写索引则重启后 `coverSource` 丢失 → AI/自定义封面会被批量重画覆盖。
`cover:upload` 同样写 `custom`。

## 请求与错误

- 走 `llm-caller` 的 `resolveTransportOrder` + `runWithTransportFallback`（代理↔直连自动回退），
  禁止直接用裸 axios 默认行为（会隐式读 env 代理，失效时代理直接拖死整条链路）。
- 超时 90s（免费档偶发长读超时）。
- 错误文案直接面向用户：401/403 → Key 无效；429 → 额度/频率；404 → 地址是否缺 `/v1`；网络 → 已尝试代理与直连。

## 批量

- 串行 + 每本 `setTimeout(0)` 让出事件循环，`{running, done, total, failed, skipped}` 全程可见。
- 批量前先校验配置（`describeCoverReadiness`），避免 100 次必然失败。
- 完成后广播 `ting-ear:cover-updated`，书架用 `cover:getDataUrl` 重读磁盘：
  协议 URL 不变会被浏览器缓存挡住，列表里还是旧图。
