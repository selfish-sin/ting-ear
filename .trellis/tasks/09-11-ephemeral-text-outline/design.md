# Design：临时文本大纲（ephemeral outline）

> 一页纸。对应 PRD：09-11-ephemeral-text-outline。等级 M1，无需切片。

## 1. 契约（preload 透传 unknown 不动，只改 global.d.ts）

```ts
// ChapterOutlineGenerateRequest 增可选字段
ephemeralText?: { chapterTitle: string; sentences: string[] }
// BookData 增可选标记（仅内存临时书为 true，不入库不持久化）
ephemeral?: boolean
```

不变量：ephemeralText **只在主进程书架查无此书时**作为正文来源；书架命中时一律忽略
（渲染层无法用包内文本伪造/污染书架书简述）。

## 2. 主进程

### outline-input.ts（唯一解析出口）

- `CanonicalOutlineInput` 增 `ephemeral: boolean`。
- `resolveCanonicalOutlineInput(dataDir, request)`：
  1. `loadSingleBook`：抛错 → `book data is invalid`（维持，**不**回退包内文本）；
  2. 命中书架 → canonical input，`ephemeral=false`，忽略 request.ephemeralText（维持 key 校验）；
  3. book=null 且 request.ephemeralText 通过校验 → `ephemeral=true` input：
     - `chapterTitle`：非空 string trim，否则回退「临时文本」；
     - `sentences`：Array、每项 string、长度 1..100000、join trim 非空；
     - chapterIndex/key 沿用请求（临时书无 canonical 可比对，key 仅作缓存键，须非空 string）；
  4. 其余 → `book not found` / `ephemeral text is invalid`。

### outline-batch.ts（有界内存缓存，不落盘）

- 模块级 `Map<string, ChapterOutlineRecord>`，key=`${bookId}|${chapterKey}|${contentHash}`，
  上限 64，插入超限删最旧（FIFO）；应用重启即空。
- 导出 `getEphemeralOutline(bookId, chapterKey, contentHash)`（含 schema/status 判定由调用方复用 record 即可）。
- `generateChapterOutlineRecord(..., overrideLength?, options?: { ephemeral?: boolean })`：
  ephemeral=true 时读/写内存 Map（hit/miss/force 日志照常），**不** new Repository、**不**落盘；
  LLM 调用、short_chapter 判定、record(schema=3) 构造与正式路径完全一致。
- 批量 `runOutlineBatch` 不传 ephemeral（只扫书架，行为不变）。

### aiHandlers.ts

- `normalizeOutlineRequest` 放行并透传 `ephemeralText`（类型 Pick 扩展；严格校验仍在 outline-input）。
- `ai:outline:get`：`input.ephemeral` → getEphemeralOutline；否则 repo.load（维持）。
- `ai:outline:generate`：generateChapterOutlineRecord 末参传 `{ ephemeral: input.ephemeral }`。

## 3. 渲染层

- `App.tsx#startReadingText`：tempBook 字面量加 `ephemeral: true`
  （剪贴板热键/悬浮球/OCR/快速文本面板全部经此唯一入口，自动覆盖）。
- 实现检查点：`normalizeBookData` / `healBookLayoutForReading` 若白名单重建对象会丢
  ephemeral 字段 → 二选一：把 ephemeral 加入拷贝白名单（推荐，字段随 currentBook 自然流动）；
  若两处都透传未知字段则无需改。写代码前先跑 codegraph/读源码确认。
- `AiReaderView.tsx`：
  - `request` memo 在 `currentBook.ephemeral` 时携带
    `ephemeralText: { chapterTitle, sentences: sentences.slice(rangeStart, rangeEnd) }`
    （句子与当前展示章/伪结构同源；memo 依赖加 rangeStart/rangeEnd/chapterTitle/sentences）。
  - `aiOutlineGet` 调用点改为展开 request（自动带 ephemeralText）。
  - 全书手动循环（get/generate 两处理论路径）：临时书 currentBook.chapters 恒单章，
    ephemeral 时按 chapter meta 切片带 ephemeralText；非临时书维持原载荷。

## 4. 测试（npm test）

- 扩展 tests/outlineIpc.test.ts（或新建 outlineEphemeral.test.ts）：
  - 查无书 + 合法 ephemeralText → ephemeral input、句子/标题正确；
  - 查无书 + 无/非法 payload（空数组、非 string、超上限、空白文本、key 空）→ 各自 error；
  - 书架空文件损坏 + ephemeralText → 仍报 book data is invalid；
  - 书架命中 + ephemeralText → 仍返回库内句子（防伪造回归）。
- outline-batch：stub generator（计数）→ ephemeral 首次 write、二次 hit 且 generator 仅 1 次；
  断言 outlines/ 目录无写入。
- 既有 outline* 用例全绿。

## 5. 实现顺序（commit 切分）

1. `feat(outline)`：契约类型 + outline-input 回退/校验 + outline-batch 内存缓存 + aiHandlers 接线 + 测试
   → typecheck + test:one 当场提交。
2. `feat(reader)`：App 临时书标记 + AiReaderView 携带 ephemeralText（含 normalize/heal 透传处理）
   → typecheck + lint + 全量 test + build，提交。
3. Verify 门禁全绿后交用户亲测；通过后 Archive（spec 回写 + CONTEXT.md）。

## 6. 回滚

纯增量分支（新字段可选、新缓存独立、正式路径行为不变）；revert 上述 2 个提交即恢复。
