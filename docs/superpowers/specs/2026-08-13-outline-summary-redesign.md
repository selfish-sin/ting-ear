# 大纲改造为「内容简述」设计

> 日期：2026-08-13 | 状态：待确认

## 背景与动机

现有大纲是 schema=2 的 ChapterBrief（thesis + 2~4 sections + hinges），结构重、token 消耗大，且对思考模型不友好（思考过程可能吃光 token 预算，正文未输出就被 length 截断）。用户希望改为**纯文本一段内容简述**——更轻、更稳、更适合「快速了解本章讲什么」。

## 目标产物

**纯文本一段内容简述**，无 sections、无 JSON、无关键词高亮、无 hinges/thesis。

- 形态：一段连续中文文本（可含自然换行分段，但不强制结构标记）
- 字数：按章节长度智能路由
- 生成：整章一次（不分块）
- 触发：展开大纲面板时，若无缓存则自动触发（懒触发）
- 旧缓存：作废重生（schemaVersion 升到 3，旧记录视为 miss）

## 字数智能路由

按章节**字符数**（非句数）分档：

| 章字符数 | 简述目标字数 | 说明 |
|---|---|---|
| ≤ 2000（约≤10句短章） | 不生成 | 复用 SHORT_CHAPTER_SENTENCE_LIMIT，短章跳过 |
| 2000 ~ 8000 | 500 | 中短章 |
| 8000 ~ 20000 | 1000 | 中章 |
| 20000 ~ 50000 | 2000 | 长章 |
| > 50000 | 5000 | 超长章 |

实现：`chooseSummaryLength(charCount): number`，返回目标字数，注入 prompt 与 maxTokens。

maxTokens 按「目标字数 × 2.5」（中文 token 约比 1.5 倍字数宽松，留余量），最低 1024。

## 数据结构变更

### ChapterOutlineRecord（global.d.ts:484 + outline-repository.ts:44）

新增字段，保留旧字段为可选（向后兼容读取，但旧记录会被当 miss 重生）：

```ts
export interface ChapterOutlineRecord {
  bookId: string
  chapterKey: string
  chapterIndex: number
  contentHash: string
  status: ChapterOutlineStatus
  // schema=3 新增：纯文本简述
  summary?: string
  summaryLength?: number        // 生成时的目标字数档位
  schemaVersion?: number        // 3 = 纯文本简述（新）；2 = ChapterBrief（旧）；1 = 目录式（旧）
  generatedAt?: string
  error?: string
  // 以下旧字段保留为可选，schema=3 不再写入，仅旧记录读取时有值
  minimumSections?: number
  sections?: ChapterOutlineSection[]
  thesis?: string
  whyItMatters?: string
  hinges?: ChapterHinge[]
}
```

### schemaVersion 规则

- `OUTLINE_SCHEMA_SUMMARY = 3`（新）
- 命中规则变更：**只有 schemaVersion >= 3 才算命中**。旧 schema 1/2 记录视为 miss，触发重生。
- 这与现有「旧 schema 仍算命中（软失效）」的规则**相反**——本次是有意作废旧产物，因为形态完全不同。

## 生成逻辑变更（outline-generator.ts）

### 简化 generateChapter

```
generateChapter(bookId, sentences, chapters, chapterIndex, signal)
  → 短章？返回 { chapterIndex, summary: undefined, status: 'short_chapter' }
  → charCount = 章句子拼接长度
  → targetLen = chooseSummaryLength(charCount)
  → messages = [system: 简述prompt(含目标字数), user: 章标题 + 编号句子 + "输出约N字简述"]
  → raw = collectStreamWithRetry(config, messages, signal, maxTokens)
  → summary = raw.trim()
  → 校验：summary 非空且长度 > 20 → 返回 { chapterIndex, summary, summaryLength: targetLen }
  → 否则 → 返回 { chapterIndex, summary: '', error: '请求错误透传' }
```

**移除**：buildChunks 分块、mergeChunkResults、parseOutlineBrief/parseOutlineSections、salvageOutlineObjects、validateOutlineSections、buildChunkUserPrompt、requestChunkOutline 的多块循环。

**保留**：collectStreamWithRetry（带重试）、requestError 透传（已修）、delay。

### 简述 prompt（DEFAULT_OUTLINE_SYSTEM_PROMPT）

```
你是阅读助手。根据本章带编号的句子，写一段约 {N} 字的中文内容简述。
要求：
- 用自然语言概括本章核心内容与论述脉络
- 简体中文，通顺连贯，不要分点列表，不要小标题
- 不要复述原文，要提炼
- 直接输出简述正文，不要任何前后缀、不要 markdown、不要解释
```

user prompt：
```
章节标题：{title}
本章共 {n} 句。

{编号句子}

请输出约 {N} 字的内容简述。
```

两处同步：`outline-generator.ts` 的 `DEFAULT_OUTLINE_SYSTEM_PROMPT` + `aiSettings.ts` 的 `CURRENT_OUTLINE_SYSTEM_PROMPT`。

## 缓存变更（outline-repository.ts）

- `OUTLINE_CACHE_VERSION` 保持 4（文件格式不变，只是 record 字段变了）
- `normalizeOutlineRecord`：读取时若 `schemaVersion >= 3`，正常返回（含 summary）；旧 schema 返回原样（但调用方会当 miss）
- 命中判定：`load()` 内增加 `schemaVersion >= 3` 检查——旧 schema 直接返回 null（当 miss）
- `OUTLINE_SCHEMA_LEGACY=1, OUTLINE_SCHEMA_BRIEF=2` 保留；新增 `OUTLINE_SCHEMA_SUMMARY=3`

## UI 变更（ChapterOutlinePanel.tsx）

### 渲染简化

移除：sections 列表、hinges 渲染、legacy 升级按钮、InlineTitleEditor（section 改名）、onSelectSection 跳转。

替换为：
- 有 summary：显示 `<p className="text-sm leading-relaxed">{record.summary}</p>`（whitespace-pre-wrap 保留换行）
- 无缓存 + 未生成：「展开时自动生成」提示 + 手动「重新生成」按钮
- generating：进度/加载态
- error：显示 `record.error`

### 默认收起

`collapsed` 默认 `true`（在 AiReaderView 传入处改）。

### 展开懒触发

`AiReaderView.tsx`：监听 `collapsed` 变 false（展开），若该章无缓存且未在生成，自动调 `generateOutline(false)`。

## 触发流程变更（AiReaderView.tsx）

- 进书/切章：仍只读缓存（`aiOutlineGet`），不自动生成
- **新增**：面板展开（collapsed→false）时，若无缓存 → 自动 `generateOutline(false)`
- 手动「重新生成」按钮保留（force=true）

## IPC 变更

- `ai:outline:get` / `ai:outline:generate` / `ai:outline:update` / `ai:outline:regenerate-all`：接口签名不变，payload 不变，只是 record 内容从 sections 变 summary
- `ai:outline:legacy-generate`：保留兼容

## 测试变更

- `outlineGenerator.test.ts`：移除 parseOutlineSections/parseOutlineBrief/validateOutlineSections 的断言；新增 chooseSummaryLength、generateChapter（纯文本）的测试
- `outlineRepository.test.ts`：新增 schemaVersion>=3 命中、旧 schema miss 的测试
- `outlineIntegration.test.ts` / `outlineIpc.test.ts` / `outlineQueue.test.ts`：适配新产物形态

## 不做的事（YAGNI）

- 不做关键词高亮（已取消）
- 不做 sections 与简述并存
- 不做分块生成（整章一次）
- 不做字数手动选择器（智能路由自动定）
- 不做大纲功能开关（保留默认收起即可）

## 风险

1. **整章一次生成的上下文长度**：超长章（>50000字）可能超模型上下文窗口。mitigation：先发整章，若失败再降级（但本次不做分块，先看实际表现）
2. **旧缓存作废**：用户已生成的大纲全部失效，需重新生成。这是有意的。
3. **思考模型**：简述比 ChapterBrief 轻，思考压力小；但仍可能遇思考模型 token 耗尽。由需求2（token 截断处理）单独解决。
