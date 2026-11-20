# 伴读记忆系统设计评审与修订建议

> 评审对象：`design.md` v2（2026-11-20）
> 终审：2026-11-20 已合入 `design.md` v3 与 `prd.md` v3。P0 全收；P1 除四处微调外全收。
> 四处微调：① userEdited 改为文本冻结、状态可迁，CASCADE 允许标 needs_review；② quote 仅限 evidence 自身 segmentIds 且多段必须连续相邻；③ 删书放弃 `.deleting` 两阶段，改删书成功后 best-effort 清理；④ 幂等 key 用 `{sessionId,inputFingerprint}`，不用 MemoryFile.revision。
> 代码核对：2026-11-20。对照 `transcript-analysis.ts`、`transcript-service.ts`、`atomicWrite.ts`、`AiReaderView.tsx`、`TranscriptPanel.tsx`、`transcriptStore.ts`、`AsrSettingsPanel.tsx`、`bookStore.ts`、`useShelfBookOps.ts`、`fileHandlers.ts`、`settings-service.ts`。
> 结论：方案与现有 Electron 架构同构，S1-S6 可执行。本文保留评审记录，实际修订以 `design.md` v3 / `prd.md` v3 为准。

## 0. 核对结论

设计成立的部分：

- 主进程服务、IPC 三方契约、右栏 Tab、`dataDir` JSON、aux 调用、原子写、每文件串行队列，均与现有实现同构，没有引入新依赖。
- 代码引用抽查基本准确：`transcript-analysis.ts:95-218` 主分析、`:304-332` 小结构造、`:378-433` 锚定/规范化、`main.ts:315-330` aux 接线、`transcript-service.ts:59-85,347-374` 串行与 `.bak`、`atomicWrite.ts:1-13` 仅 tmp+rename。
- 设计对 PRD 的两处纠正正确：实际文件是 `TranscriptPanel.tsx` / `transcriptStore.ts`（不存在 `TranscriptView.tsx`）；整合遍应挂在 `transcript-analysis.execute` 而不是 `transcript-service`。建议同步修 PRD 的「影响范围」，避免后续按错文件开工。

## 1. P0：必须先改（会出真实 bug / 丢数据）

### P0-1 记忆结果不要复用 `transcript:analysisProgress`

现状：该事件的 handler 对任何非 `running` 状态都会结束忙碌态；`done` 时用 `progress.session?.analysis?.error` 覆盖错误显示，非 `done` 时直接弹「分析未完成」Toast。

```665:689:src/components/reader/AiReaderView.tsx
setAnalysisBusy(false)
if (progress.status === 'done') {
  setAnalysisError(progress.session?.analysis?.error)
} else {
  setAnalysisError(progress.error)
  if (progress.error) showToast?.('error', `分析未完成：${progress.error}`)
}
```

影响：

- 记忆事件不带 `session` 会把主分析已有的 `analysis.error` 清掉。
- 若用 `status:'failed'` 表达记忆失败，handler 会再次 `setAnalysisBusy(false)`、写 `analysisError` 并误弹「分析未完成」；不会重新置忙，但会污染主分析错误态。
- 设计说「不改 analysisBusy / analysisError / session.analysis.status」，复用现有事件时做不到。

建议改法：

- 新增独立事件 `transcript:memoryResult`，payload 只含 `{ sessionId, status, applied, dropped, error? }`，与主分析状态机解耦；或
- 保留同一事件但 handler 第一行判断 `progress.memory`，命中即只刷新记忆面板/Toast 后 `return`，不执行忙碌态与 `analysisError` 分支。
- 记忆失败只用 `memory.status` 表达，绝不把主事件置为 `failed`。

涉及设计：2.2.3「既有进度事件扩展」、2.1.3 时序图。

### P0-2 证据跳转不能覆盖 `sessionRef` / `transcriptStore.session`

现状：`sessionRef` 是当前唯一录音会话，录制中每段都往它追加，进度事件也用它过滤 `sessionId`。

```472:504:src/components/reader/AiReaderView.tsx
const activeSession = sessionRef.current
...
let next = await window.api.transcriptAppendSegment(book.id, activeSession.id, draft)
```

影响：记忆面板把旧会话写进 store/sessionRef 后，后续录音会写进旧会话，分析进度也会因 `progress.sessionId !== current.id` 被全部过滤。

建议改法：

- 录音中或 `analysisBusy` 时禁止证据跳转，Toast「录音/分析中无法查看旧段」；或
- 拆分 `viewSession`（面板查看）与 `activeSession`（录音写入），存储与进度始终只认 `activeSession`。

另有三处接线必须补进设计：

1. 跨书跳转缺出口。`AiReaderView` 的 props 没有 `onOpenBook`，`activateReadingBook` 在 `App.tsx`；需要新增 `onOpenBookAt(bookId, chapterIndex)` 或 App 级导航 store，由 App 执行 `loadFullBook + activateReadingBook`。
2. 第三 Tab 会被强制映射回对话。当前回调把非 `transcript` 的 tab 全部变成 `chat`：

```1807:1815:src/components/reader/AiReaderView.tsx
rightPanelTabs={[
  { id: 'transcript', label: '转写台' },
  { id: 'chat', label: '对话' }
]}
onRightPanelTabChange={(tab) =>
  setRightPanelTab(tab === 'transcript' ? 'transcript' : 'chat')
}
```

3. 聚焦请求要带一次性 requestId。同一段连续点两次、或面板从关闭到打开时，单纯 `focusSegmentId` 不会重新触发滚动；`AiChatPanel` 的 `alternativeContent` 只在非 chat Tab 渲染，面板打开/挂载完成后再滚动，否则对 `hidden` 容器 `scrollIntoView` 无效。

涉及设计：2.7.4、1.1.3 C、2.1.2。

### P0-3 删书：现有前端是「双删 + 乐观移除」

书架先 `await deleteBook` 再 `removeBook`：

```74:116:src/components/bookshelf/useShelfBookOps.ts
await window.api?.deleteBook(book.id)
removeBook(book.id)
```

而 `bookStore.removeBook` 无论结果都先移除内存，再排队调一次 `deleteBook`：

```388:404:src/stores/bookStore.ts
void queueBookWrite(bookId, async () => {
  const result = await window.api?.deleteBook(bookId)
  if (!result?.success) throw new Error(result?.error || '删除书籍失败')
  return true
})
```

影响：

- 书的删除请求实际发两次；第一次成功、第二次走记忆 prepare 时文件已不存在，若 prepare 把「缺失」当失败，`removeBook` 会报持久化错误，用户看到删除失败但书已没了。
- 设计里「只有 `deleteBook` 返回 success 才从书架移除」与现状不符，S6 的验收不能按这句话写。

> 终审裁定：放弃 `.deleting` 两阶段，改为「书删除成功后 best-effort 删记忆，失败只 warning」；删除幂等，前端去双删。以下两阶段建议仅作评审记录，不再实施。

建议改法：

- 记忆删除幂等：主文件与 `.bak` 都不存在时直接视为成功。
- 二选一理顺删除链路：要么让 `useShelfBookOps` 只调 `removeBook`（由 store 单点删），要么让 `removeBook` 不再自己调 IPC；不要保留双删。
- 两阶段 `prepare` 必须有崩溃恢复：启动时扫描 `memory/.deleting/`，书仍在 `library/index.json` 则 restore，否则 commit 清理。否则进程在 prepare 与 commit 之间退出，记忆会被永久藏进隐藏目录，书却还在书架。
- 简化选项：记忆删除不是删书成功的必要条件，可改为「库删除成功后再删记忆，失败只记 warning」，避免两阶段复杂度；若保留两阶段，必须加上述恢复。

涉及设计：2.3.7、2.9 S6、1.1.2「删书联动」。

### P0-4 损坏隔离文件名不能用 UTC ISO 字符串

设计写的是 `<file>.corrupt-<UTC时间>-<短uuid>.bak`。若用 `new Date().toISOString()`，文件名会含 `:`，Windows 直接非法。

建议改法：用 epoch 毫秒（`Date.now()`）或把 `:` 替换为 `-`；同时明确损坏副本不参与「普通 `.bak` 只留最近一份」的清理。

涉及设计：2.3.6。

### P0-5 `AsrSettingsPanel.saveRetention` 会抹掉 `memoryEnabled`

现状只重建两个字段：

```218:227:src/components/settings/AsrSettingsPanel.tsx
transcript: {
  audioRetention: settings.transcript?.audioRetention || 'keep',
  recentSessions: settings.transcript?.recentSessions || 10,
  ...patch
}
```

影响：用户一改音频保留策略，`memoryEnabled` 就丢失（回落到默认值），开关表现为「自己变回去」。

建议改法：

```ts
transcript: {
  ...settings.transcript,
  audioRetention: settings.transcript?.audioRetention || 'keep',
  recentSessions: settings.transcript?.recentSessions || 10,
  ...patch
}
```

并补一条测试：改音频保留后 `memoryEnabled` 仍为原值。把 `AsrSettingsPanel.tsx` 加入设计的「修改文件」清单。

涉及设计：2.8.2、2.9 S6、影响范围。

### P0-6 保留路径值 `global` / `__global__`

`isBookId` 只拦 `\` `/`，`assertSafeBookId` 允许 `global`；全库对话哨兵 `__global__` 也是合法字符串。

影响：

- 书 id=`global` 会与 `memory/global.json` 撞路径。
- 渲染层若把 `__global__` 当 bookId 传入，会生成 `memory/__global__.json`，与真正的全局文件分叉。

建议改法：`MemoryStore` 的 path 解析入口显式拒绝 `global` / `__global__` / 空串；IPC 层 `bookId` 只接受 `null`（全局）或合法书 id。

涉及设计：2.3.5。

## 2. P1：建议同批处理（功能语义 / 可维护性）

| # | 问题 | 建议 | 设计位置 |
|---|---|---|---|
| 1 | `userEdited` 冻结过宽：模型对 userEdited 的 REV/CON/RES/DUP 全跳过。用户改一个错字，confusion 就永远不能自动 resolved，直接打断核心用户故事 | 改为「文本永不可改；只改状态的 REV/CON/RES 允许；DUP 不计证据；CASCADE 跳过」。或提供「恢复 AI 可维护」开关 | 2.3.9、2.5.3 |
| 2 | 整合入口用 `findings` 判断，可能 0 条发现但用户明确说了话，与 PRD「分析完成后」不一致 | gate 改为「存在 comment/question 段或 summary 非空」 | 2.1.3 |
| 3 | 注入查询取 `analyzed` 的 intent/correctedText 时序错误：首轮分析前这些字段为空，会把朗读段也当查询文本 | 显式接收本次 `segmentResults`；`buildSegmentPatches` 在小结之后才生成，不能复用 | 2.6.2 |
| 4 | quote 校验范围模糊：可能用别的段原文为证据 A 背书 | 必须限定在 evidence 自己的 `segmentIds` 内；长句支持按 segmentIds 顺序拼接后匹配，避免 VAD 切段导致降级 | 2.4.2 |
| 5 | `correctedText` 对 comment 段是模型清洗文本，不是逐字原话 | 校验通过时记录 `quoteSource: raw / corrected`；UI 对 corrected 来源仍显示「用户原话」需谨慎 | 2.4.2、2.7.2 |
| 6 | claim.text 无长度上限，且模型/用户文本可含换行；注入是单行格式，换行可伪造 `[id][status]` 行 | 写入时 `\s+` 归一化为空格，模型输出 text 限 200 字且拒空；quote/note 同样去换行 | 2.3.2、2.5.3、2.6.3 |
| 7 | 冲突优先级 `CON > REV` 会丢掉修正后的新认知 | 建议 `REV > CON`；或把「旧 retracted + 新 claim」合并处理 | 2.5.4 |
| 8 | 「跨文件目标丢弃」语义模糊：本书会话对 global claim 做 CON/DUP 是合法的 | 改为「target 所在文件决定写入文件；REV 新 claim 必须与 target 同 scope」 | 2.5.3 |
| 9 | 删除 claim 会清掉后继的 `predecessor`，演进链断裂 | 删除时把后继的 `predecessor` 重接到被删条目的 `predecessor`，与 merge 重接规则一致 | 2.2.3、2.7.3 |
| 10 | 同一 session 重新分析会重复跑整合，产生额外费用与模型抖动 | 记录 `lastConsolidated: { sessionId, revision }`，相同 key 默认跳过；UI 明确「重新分析会再次整合」 | 2.5、2.9 |
| 11 | 成本：`resolveEngine('aux')` 在 `auto` 时跟随对话引擎，不是 PRD 说的「最便宜档」；默认开=每次停录都多花一次对话模型的钱 | 默认关闭；或要求用户显式指定 aux 为免费/低成本引擎后才允许开启；设置文案写明 token 成本 | 2.8.2、2.12-3 |
| 12 | 测试能力被高估：仓库只有 `react-dom/server` 的 SSR 测试，无 jsdom/testing-library | 分组/缺口/演进链抽纯函数测；面板用 `renderToStaticMarkup` 断言关键属性；点击链交给真实 Electron 亲测 | 2.10.1、2.10.3 |
| 13 | 命名冲突：项目已把「记忆库」改叫「知识库（NMEM）」，`AiSourceRef.memoryId` 又指向量记忆 | UI 叫「伴读记忆 / 理解」，IPC 用 `transcript:memory:*`，避免裸 `memory:*` | 2.2.1、2.7.1 |
| 14 | 未来 `schemaVersion` 被当损坏处理：降级版本会把 v2 文件改名后写 v1，数据不可恢复 | 区分「损坏」与「未来版本」：`schemaVersion > 1` 只读报错，不隔离、不覆盖、不写空文件 | 2.3.5、2.3.6 |
| 15 | `maxTokens=2000` 装 16 个带 quote 的 actions，容易截断成半截 JSON | 降到 8-12 条或提高输出上限；把动作数预算写进测试 | 2.5.1 |
| 16 | `chapterKey` 派生用 `chapterIndex` 在当前书重算，正文重构后会指错章 | 优先用 segment 已记录的 `chapterRef`（录音时写入的导航章键），缺失时再回退按当前书派生 | 2.4.2 |
| 17 | 注入 bigram 覆盖度分母取 `min(claim, query)`，2 字 claim 可轻易 1.0 | 增加最小 bigram 数（如 ≥6）或最小 claim 长度；B 类「未分章」限制条数，防止挤掉 A/C | 2.6.2 |
| 18 | `memory-injection` 一处说纯函数（1.1.3），一处画箭头读 `MemoryStore`（2.1.2） | 统一为纯函数：输入两份 MemoryFile，由 `TranscriptAnalysisService` 读取后传入 | 1.1.3、2.1.2 |
| 19 | `MemoryMutationOutcome` 只有名字没有形状 | 在 2.2.2 明确 `{ actions, dropped, warning? }` 与错误传播方式 | 2.2.2 |
| 20 | 启动时 `.deleting/` 残留与损坏副本无清理策略 | 明确启动恢复 + 清理上限；或按 P0-3 简化删除流程 | 2.3.6、2.3.7 |

## 3. 对 2.12「待用户确认」的回复

1. **evidence 增加 `bookId/bookContentHash/possiblyStale`**：认可，这是全局 claim 跨书跳段与漂移判断的必要字段。建议再存 `chapterTitle` 快照，书删除后仍能显示来源章名。
2. **同文件依赖边界**：v1 可以接受。但必须写清「target 所在文件决定写入文件」，否则实现会把合法的 global CON/DUP 误杀；`premises/predecessor` 同文件限制保持不变。
3. **默认开关**：建议默认关闭，或只在用户显式指定 aux 为免费/低成本引擎后允许默认开。当前 aux 默认跟随对话引擎，默认开的风险高于设计描述。
4. **备份保留**：单份 `.bak` + 时间戳损坏副本可以。补充「未来版本只读」与损坏副本清理上限即可。
5. **origin 不迁移**：认可，UI 用「用户陈述/已编辑」「模型推断/已人工背书」区分。但请把「userEdited 只读」放宽为「文本只读、状态可迁」，否则一次编辑会冻死整条演进链。

## 4. 文档与类型

- PRD「影响范围」已过时：`TranscriptView.tsx` 不存在；整合触发点写着 `transcript-service.ts`，实际应在 `transcript-analysis.execute`。建议修 PRD 或在文首注明以 design 为准。
- Memory 类型位置未定。渲染层也要用 `MemoryFile/MemoryClaim`，按现有做法放 `src/global.d.ts`（Electron 侧反向 import），不要在 preload 与主进程各写一份。
- 归档时把「五态状态机、origin 不变量、注入单行格式、损坏/未来版本处理」写进 `.trellis/spec/`，并在 `CONTEXT.md` 增加 `memory/` 数据目录与文件索引。
- 设计的影响文件清单漏了：`AsrSettingsPanel.tsx`（P0-5）、`bookStore.ts` / `useShelfBookOps.ts`（P0-3）、`App.tsx`（跨书跳转）、`preload.ts`（5 个新方法）。

## 5. 合并清单（2026-11-20 已全部合入 design.md v3 / prd.md v3，以下保留原始评审记录）

- [ ] P0-1：2.2.3 改为独立 `transcript:memoryResult`，或 handler 先判 `memory`
- [ ] P0-2：2.7.4 增加录音/分析中禁止跳转、`viewSession` 或 `onOpenBookAt`、tab 映射、一次性 focus requestId
- [ ] P0-3：2.3.7 增加 `.deleting/` 启动恢复或简化为删除后清理；删除链路去双删；删除幂等
- [ ] P0-4：2.3.6 损坏文件名改 epoch/去冒号
- [ ] P0-5：2.8.2 / S6 增加 `AsrSettingsPanel` 展开 `settings.transcript` 并补测试
- [ ] P0-6：2.3.5 拒绝 `global` / `__global__`
- [ ] P1-1：2.3.9 / 2.5.3 放宽 userEdited 状态迁移
- [ ] P1-2：2.1.3 整合 gate 改 comment/question 段
- [ ] P1-3：2.6.2 注入改用本次 `segmentResults`
- [ ] P1-4/5/16：2.4.2 quote 限定 segmentIds、跨段拼接、优先 `chapterRef`、记录 quote 来源
- [ ] P1-6：2.3.2 / 2.5.3 text 长度与换行清洗
- [ ] P1-7/8/9：2.5.3/2.5.4/2.2.3 冲突优先级、跨文件语义、删除重接 predecessor
- [ ] P1-10/11：2.5 / 2.8.2 重新分析幂等、默认关闭或显式 aux
- [ ] P1-12：2.10.1 面板测试降级为 SSR/纯函数 + 真实 Electron
- [ ] P1-13/14/15/17/18/19/20：命名、未来版本、maxTokens、bigram、注入纯函数、outcome 形状、残留清理
- [ ] 第 4 节：PRD、类型位置、CONTEXT/spec、影响文件清单

> 代码未改动；`design.md` 保持原样。确认后可按本清单合并，再进入 S1。
