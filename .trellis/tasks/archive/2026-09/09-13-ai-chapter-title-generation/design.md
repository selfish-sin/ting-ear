# Design：AI 章节名生成（阅读页手动触发）

## 数据流

```
ChapterOutlinePanel 头部「AI 章节名」按钮
 → ConfirmDialog（列出全书命中章节 N 个，确认）
 → 渲染层 classify 过滤 + 切样本（sentences 按 startIndex 切前 ~400 字）
 → window.api.aiChapterTitleGenerate({ bookId, bookTitle, items })
    → aiHandlers 校验（isBookId、items≤500、字段类型）
    → resolveEngine(settings,'aux')
    → chapter-title.ts 并发 2 逐章 collectStreamText 生成
 → { results: [{index, title?, error?}] }
 → bookStore.renameChaptersBatch(bookId, map)（一次 updateBookAndPersist）
 → Toast「已命名 X 章 · 失败 Y 章」（失败原因 logs.json）
```

## 契约（三方一致）

```ts
// global.d.ts
interface AiChapterTitleItem { index: number; title: string; sampleText: string; sentenceCount: number }
interface AiChapterTitleGenerateRequest { bookId: string; bookTitle: string; items: AiChapterTitleItem[] }
interface AiChapterTitleGenerateResult { results: Array<{ index: number; title?: string; error?: string }> }
// preload
aiChapterTitleGenerate(request) => invoke('ai:chapter-title:generate', request)
```

## 核心纯函数（`chapterBuilder.ts`，与 P2/P3 命名产物同文件互为反向）

```ts
type ChapterTitleKind = 'original' | 'pseudo' | 'part-suffix' | 'merged-join' | 'placeholder'
classifyChapterTitle(t): placeholder(未命名/全文/正文/全书、空) → pseudo(^第X部分$) →
  part-suffix(（第X部分）$) → merged-join(split(' · ') 非空段≥2) → original
isAiRenamableTitle(t) = kind ∈ {part-suffix, merged-join, placeholder}
```

## 生成（`electron/services/ai/chapter-title.ts`，handler 薄接线）

- prompt 参照 `polishConversationTitle`（ai-service.ts:1305）：
  system「你是书籍章节标题生成器…生成 2-16 字标题，概括本章内容」；
  user「书名：X\n本章开头内容：\n{sample}\n只输出标题本身，不要引号、编号、解释。」
- maxTokens=48；解析：trim → 剥首尾引号 → 剥「第X章/节/部分」+分隔前缀 → 截 16 字 → <2 字算失败
- 并发 2（有界 worker 池），单章失败不拖垮批次；全书 0 命中时直接返回空 results

## 渲染层落库（`bookStore.renameChaptersBatch`）

- 一次 map 出全部 chapters/structure 改动（AI 名→customTitle，title/originalTitle 不动，structure[i].title 同步）
- 单次 `updateBookAndPersist`；bookId 校验、越界 index 跳过

## UI（`ChapterOutlinePanel` 头部，收起态也可见）

- Sparkles 按钮「AI 章节名」：点击→统计全书命中数（0 命中 Toast 提示）→ConfirmDialog→执行
- 执行中按钮禁用+loading；完成 Toast 汇总；ephemeral 临时书不渲染按钮
- showToast 由 AiReaderView 既有可选 prop 透传（若无则补）

## 实现顺序（= commit 切分）

1. `feat(chapter-title): classifyChapterTitle 形态分类`（chapterBuilder + tests）
2. `feat(chapter-title): IPC 契约 + 主进程生成服务`（global.d.ts/preload/aiHandlers/chapter-title.ts + tests）
3. `feat(chapter-title): bookStore 批量改名`（bookStore + tests）
4. `feat(chapter-title): 阅读页入口 UI`（ChapterOutlinePanel/AiReaderView）

## 回滚

单任务 4 个提交，逐个可 revert；数据层只动 customTitle（既有可回退字段），无 schema 变更。
