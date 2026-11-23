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

- `DEFAULT_COVER_STYLE_PROMPT` / `DEFAULT_COVER_NATIVE_STYLE` 只写**想要什么画面**（题材呼应、光影、构图、气质）；
  禁令由 `buildCoverPrompt` 在代码里统一追加。
- 书没有简介字段，内容线索取 **章节标题（过滤「第N章」这类流水号）+ 正文开头 500 字**。
- `electron/services/ai/cover-concept.ts` 用 **aux 引擎 + `collectStreamText`** 把线索压成一句 20–45 字画面意象；
  按书缓存到 `covers/ai-concept/<bookId>.txt`，缓存带内容指纹，书内容变了自动重算。
- aux 未配置/失败 → 规则降级（章节标题拼线索），**绝不因此让 AI 封面失败**。
- 意象必须参与背景缓存键，否则书内容变了旧图仍命中，用户会以为意象没生效。
- 意象抽取 prompt 明确禁止输出书名/作者/「封面插画」等元词；文字仍由程序叠加。

## 两种文字策略（`AiCoverImageSettings.textMode`）

- `overlay`（默认）：AI 只画背景。prompt 把书名当**主题线索放句尾**并强调「画面无任何文字」——
  书名放开头会被模型当成要写的字，这是糊字的直接来源。文字由 `generateAiCoverDataUrl` 叠加。
- `native`：书名交给模型画。prompt 必须显式给 `书名：「X」；作者：「Y」` + 「只出现这两处文字、不得错字缺笔」；
  渲染层用 `generateNativeCoverDataUrl` **只裁切不叠字**。
- `native` 只建议配文字能力强的源/模型（注册表 `textRendering: 'strong'`，如 CogView-4、Qwen-Image）。
  UI 对 weak 源给黄色提示但**不拦截**（用户可能手填了更强模型）。
- 两种模式的 prompt 与缓存键必须分开：`textMode` 参与背景缓存哈希。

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
