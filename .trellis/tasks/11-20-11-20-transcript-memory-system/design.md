# 转写台伴读记忆系统技术设计

> 2026-11-20 用户实测后确认手动整理/提问工作流，并提出人工编辑、结果管理与录音可靠性要求。需求与交接见 [交互修订](interaction-revision.md)，默认停录行为以补充为准。增量技术设计由承接实施的 Agent 制订，录音修复路线仍待证据确认。

> 需求依据：`prd.md` v3（2026-11-20 终审合入）
>
> 上一轮终审：2026-11-20 已按 v2 评审裁定更新，P0 全收，P1 除四处微调外全收。
>
> 任务等级：M2（主进程 / IPC / 渲染层，多模块，垂直切片）
>
> 设计边界：认知记忆独立运行。Wiki 联动另分阶段，本期沿用 JSON 文件和现有依赖。
>
> 源码核对：2026-11-20；实际文件名为 `TranscriptPanel.tsx`、`transcriptStore.ts`，原子写公共工具为 `electron/utils/atomicWrite.ts`。
> **Build 前修订（2026-11-20）**：合入 v3 独立评审的存储、重试、演进和证据规则。以本文件修订后的正文、[PRD](prd.md) 和 [执行计划](implement.md) 为下一轮交接依据。

# 一、需求与存量功能关系分析

## 1.1 需求功能与存量功能对比

### 1.1.1 已实现功能（可直接复用的基础能力）

本任务没有已完整实现的 claim、记忆注入、整合遍或记忆面板；下表是可复用基础能力，不把“有转写分析”误记为“已有认知记忆”。全仓未发现 `memory-store`、`consolidation`、`transcript:memory:get` 或 `MemoryClaim` 实现。

| 需求功能 | 存量功能 | 代码位置 | 匹配度 |
|---|---|---|---|
| 停录分析完成后追加整合，且主分析产物独立落盘 | 已有段分析、小结/发现、`applyAnalysis` 落盘和进度事件，可在成功落盘后追加最佳努力阶段 | `electron/services/transcript-analysis.ts:95-218`；`electron/services/transcript-service.ts:300-323` | 100%（主分析基础） |
| user_stated 证据定位到评论/提问段 | 段模型已有 `rawText/correctedText/intent/chapterIndex`，intent 包含 comment/question | `src/global.d.ts:94-116`；`electron/services/transcript-analysis.ts:334-363` | 100%（输入数据） |
| quote 规范化后精确包含 | 已有小写、去空白和中英文标点的 `normalizeQuote`，以及精确包含后再模糊锚定的先例 | `electron/services/transcript-analysis.ts:378-433` | 100%（规范化思路；claim 禁止复用模糊兜底） |
| 整合调用 aux 辅助任务引擎 | `resolveEngine(settings, 'aux')` 与 `collectStreamText` 已用于转写分析。注意 aux 的 `'auto'` 默认跟随对话引擎，不是自动选最便宜档；用户需在设置里显式指定免费/低成本引擎 | `electron/main.ts:315-330`；`src/aiSettings.ts:375-391` | 100%（需显式配置低成本档） |
| 记忆文件原子写与 .bak | 转写会话已有唯一 tmp、rename、写前 .bak、按 session 串行队列；公共原子写只有 tmp+rename | `electron/services/transcript-service.ts:59-85,347-374`；`electron/utils/atomicWrite.ts:1-13` | 75%（需公共工具补备份选项） |
| 记忆面板嵌入转写台、Toast、证据跳转 | 右栏已有转写台/对话 Tab、App 级 Toast、转写段跳原文、会话 Store | `src/components/reader/AiReaderView.tsx:657-719,1796-1840`；`src/components/reader/TranscriptPanel.tsx:141-203` | 100%（交互基础） |
| 无旧记忆时分析行为不变 | 现有小结消息构造函数和输出契约固定，可保留为基线并仅在非空记忆块时包装 | `electron/services/transcript-analysis.ts:304-332` | 100%（回归基线） |
| 全局文件并发写不丢数据 | 已有 Promise 链串行模式，可按 memory 文件键复用，不需锁库 | `electron/services/transcript-service.ts:59,77-85` | 100%（模式复用） |

### 1.1.2 需要扩展的功能

| 需求功能 | 存量功能 | 差异说明 | 扩展方向 |
|---|---|---|---|
| 小结/发现注入旧记忆 | `buildSummaryMessages` 只接收本次会话、段和段分析结果 | 当前没有记忆输入；不能改变空记忆 prompt；注入发生在本次段分析之后 | 保持原函数为基线，由 `memory-injection` 接收本次 `segmentResults` 并对消息做非空块包装；空块返回原消息对象 |
| 停录后五动作整合 | `TranscriptAnalysisService.execute` 在主分析后直接发 done | 没有第二次 aux 调用、动作执行和结果通知 | 在 `applyAnalysis` 成功与主 done 之后调用整合；结果走独立 `transcript:memoryResult` 事件，不复用主分析状态机 |
| 证据 quote 程序校验 | `normalizeQuote` 是私有函数，原文锚定允许 bigram 模糊兜底 | claim 要求 comment/question 段内精确包含，模糊匹配会误背书 | 抽 `normalizeQuote`/bigram 工具；claim 只走精确包含；多段必须按 session 顺序连续相邻拼接 |
| 原子写、损坏隔离和串行 mutation | 公共 `atomicWriteFile` 固定 `.tmp` 且无 `.bak`；会话有私有增强实现 | 直接复用公共工具不满足备份；固定 tmp 不适合并发 | 向后兼容扩展公共工具为唯一 tmp + 可选备份；memory-store 统一读改写队列与损坏隔离 |
| 记忆 IPC | `transcriptHandlers` 只管会话/分析/导出，preload 与 `global.d.ts` 已有完整转写契约 | 没有 claim 读写通道 | 新增 `transcriptMemoryHandlers`；5 个 invoke 走 `transcript:memory:*`，preload、`Api` 类型同步，ID 白名单在主进程校验 |
| 记忆面板与证据跳段 | `TranscriptPanel` 只展示当前 session，右栏只有两种 Tab | 没有状态分组、全局视图、演进链、claim 操作和指定段聚焦；录音会话与查看会话未分离 | 新增第三 Tab「伴读记忆」和 `TranscriptMemoryPanel`；`AiReaderView` 拆分 activeSession/viewSession；扩展 App 的 `onOpenBookAt` 与 TranscriptPanel 段锚点 |
| 功能开关 | `settings.transcript` 只有音频保留策略，已有默认值深合并和设置 UI | 没有记忆开关；aux 默认跟随对话引擎 | 增加 `transcript.memoryEnabled`，默认 false；开启页显示实际 aux 引擎和“每次停录额外调用一次”提示；关闭保留磁盘数据 |
| 删书联动 | `file:deleteBook` 删除书架/进度/书签，UI 已有二次确认 | 不清理 `memory/<bookId>.json`；前端存在重复 `deleteBook` 调用 | 主进程书删除成功后 best-effort 删除书级记忆，失败只 warning；全局文件不动；前端去重并尊重失败结果 |
| contentHash 漂移 | session 已记录 `bookContentHash`，主分析只提示锚定可能不准 | claim 需要长期保留并标证据漂移 | 新证据由程序记录来源书/hash；后续分析比对并仅标 `possiblyStale`，不删 claim、不自动 needs_review |
| 重复分析幂等 | 每次 `transcriptRunAnalysis` 都会重跑整条分析链路 | 会重复调用整合、重复计费并可能扰动 claim | 每个目标文件同批记下 `{sessionId, inputFingerprint}` 的完成结果；相同输入默认只处理缺失侧，显式全量强制重跑提示费用 |

### 1.1.3 需要新增的功能或接口

**A. 持久化与领域内核**

- `memory-store.ts`：输入为 dataDir、bookId/null 和 mutation；输出为带版本的 MemoryFile。负责路径身份、schema 校验、原子写、健康备份、损坏隔离、每文件串行队列、用户删除、合并、漂移标记、删书后的 best-effort 清理和逐文件幂等记录。
- `consolidation.ts`：输入为已落盘的当前 session、本次段分析结果、当前书/全局紧凑旧记忆和模型动作；输出为经验证的文件 mutation 与逐项丢弃原因。负责五动作、origin/quote、confidence、冲突互斥、premises、CASCADE 与幂等判断。
- `memory-injection.ts`：输入为当前书、章节集合、本次 `segmentResults`、两份 MemoryFile；输出为有界 prompt 块。保持纯函数，只负责状态过滤、章节/文本相关性、本书优先、全局补充和预算。

**B. IPC 与主进程接线**

- 新增 `electron/ipc/transcriptMemoryHandlers.ts`：`transcript:memory:get/update/delete/changeStatus/merge`。输入输出均为判别联合 DTO，禁止字符串 Map 和 `any`。
- `TranscriptAnalysisService` 增加可选 memory 依赖；未装配或开关关闭时保持现有路径。
- 新增独立事件 `transcript:memoryResult`（`{ sessionId, status, applied, dropped, error? }`），不复用 `transcript:analysisProgress`，避免污染主分析的 `analysisBusy` 与 `analysisError`。

**C. 渲染层**

- 新增 `src/components/reader/TranscriptMemoryPanel.tsx`：书级/全局、状态分组、理解缺口、证据、演进链与用户操作。
- 扩展 `AiReaderView.tsx`：第三 Tab「伴读记忆」、记忆刷新、activeSession/viewSession 拆分、跨书证据打开和 Toast；扩展 `transcriptStore.ts`：待打开证据及一次性 focus 请求，不把 MemoryFile 复制进多个 Store。
- 扩展 `TranscriptPanel.tsx`：段 DOM 锚点、证据目标段滚动/高亮；证据跳转优先于“新段自动滚到底”，并用 requestId 保证同一段重复点击也能重新定位。
- 扩展 `App.tsx`：向 `AiReaderView` 传入 `onOpenBookAt(bookId, chapterIndex)`，跨书跳转复用 `loadFullBook + activateReadingBook`。

**D. 测试**

- 新增 `memoryStore.test.ts`、`consolidation.test.ts`、`memoryInjection.test.ts`、`transcriptMemoryIntegration.test.ts`、`memoryIpc.test.ts`。
- 扩展现有 `transcriptAnalysis.test.ts` 保留 normalizeQuote 回归；所有测试沿用 `tests/*.test.ts` + `tsx` + 临时目录，不引入测试框架。

## 1.2 存量功能详细分析

### 1.2.1 主分析契约与约束

- `TranscriptAnalysisService.run` 是“启动后立即返回 started”的后台任务，同书同 session 由 `controllers` 防重入；取消只 abort 当前主分析。
- `execute` 先消费书籍正文和段批次，再生成小结/发现，最后一次性 `applyAnalysis`。记忆整合必须放在这次成功落盘之后，不能参与主 analysis 的 status/error 计算。
- 主分析允许段批次或小结局部失败并以 done + `analysis.error` 收尾；因此整合输入必须使用**落盘后的 saved session**，而不是初始 session 或另一份模型中间态。
- `callText` 已从 main 注入， aux 引擎和传输路由不应在 memory 模块重新实现。整合单独设置输出上限并清空 `fallbackModel`，避免一次整合失败变成另一模型的第二次整合。
- `buildSummaryMessages` 当前为私有纯函数。新增包装层必须保持无记忆时 system 字符串、user 字符串、消息顺序和输出 schema 完全不变。

### 1.2.2 会话与证据约束

- `TranscriptService` 是 session 单写者，读会话会校验 ID 并修复上一进程残留；证据校验可复用 `getSession`，不得自行读任意路径。
- `getSession(bookId, sessionId)` 的同步返回契约足够证据跳段和 quote 校验使用；缺失 session 必须返回可见错误，不能伪造空证据。
- 当前 `TranscriptSegment.correctedText` 对 reading 可能替换为书原文，所以 user_stated 校验必须先限制 intent 为 comment/question，再检查 raw/corrected。comment/question 的 correctedText 是段分析模型清洗后的文本，不是逐字原话；quote 命中 correctedText 时给 evidence 记 `quoteSource='corrected'`，面板不得把它展示成逐字原话。
- 删除单个转写会话是既有用户操作。本任务不级联删除 claim evidence；面板在来源缺失时保留文字并提示“来源转写已删除”。

### 1.2.3 存储与并发约束

- 会话队列 `previous.then(task, task)` 保证前次失败不阻断后次，但返回给调用者的仍是本次真实 Promise；memory-store 沿用这一模式。
- 全局串行不足以防止同书“整合写入”和“面板编辑”互相覆盖，因此本设计对**每个 memory 文件**都串行执行完整“读最新文件→校验→变更→写回”。
- `atomicWriteFile` 目前被 settings/log 等调用，不能直接改变默认备份行为；新增可选参数必须保持既有调用签名和语义兼容。
- Atlas 的“损坏当空且不覆盖”不适用于不可重建的用户认知数据。记忆损坏必须先隔离保留原字节，再以空文件继续，禁止静默清库。

### 1.2.4 UI 与生命周期约束

- `AiChatPanel` 对任意非 chat Tab 都渲染同一个 `alternativeContent`，因此三 Tab 不需重写侧栏，只需由 AiReaderView 按当前 Tab 选择 TranscriptPanel 或 MemoryPanel。但现有 `onRightPanelTabChange` 把所有非 transcript tab 映射成 chat，必须同步改为显式三值联合，否则记忆 Tab 会被弹回对话。
- 换书 effect 会清空当前 transcript session 并关闭侧栏。跨书证据跳转必须用 transcriptStore 保存一次性 pending 请求，在目标书挂载后消费，不能依赖跳转前组件的临时 Promise。跨书打开动作由 App 的 `activateReadingBook` 执行，`AiReaderView` 通过新增 `onOpenBookAt` 回调触发。
- 录音会话与查看会话必须分离：`activeSession` 只服务录音/转写/分析进度匹配，`viewSession` 只服务面板展示。录音中或分析中禁止证据跳转，但这只是额外保护，不能替代拆分。
- 删除书已有 `ConfirmDialog`，满足二次确认入口；新增记忆删除不得另造绕过确认的入口。
- 所有新 UI 使用既有语义色、`Button`/`ConfirmDialog`/空态模式；不引入 graph 可视化库，演进链用缩进列表实现。

## 1.3 用真实伴读场景校准设计

以《纯粹理性批判》为例：

1. 第一轮在“先验演绎”章，用户在 comment 段说“我觉得康德这里就是在循环论证”。主分析照常落盘；整合模型建议 EXP 和 `origin=user_stated`，程序只有在 quote 能精确包含于该 comment 段时才接受该 origin，并写入书级 claim。
2. 第二轮在“客观演绎”章，用户说“这里他把先验统觉作为前提而非结论，我之前的判断不对”。小结 prompt 可因章节文本相关性注入旧 claim；整合输出 REV(targetId=旧 id) + 新 claim，程序把旧 claim 置 superseded，新 claim 的 predecessor 强制设为旧 id。
3. 若模型把 quote 写成原文没有的话，程序只将该条降级为 model_inferred；若模型编造 targetId，则丢弃 REV 并写日志；若 aux 超时，第一轮/第二轮主小结仍在，只有本轮记忆未更新并出现 Toast。
4. 若新 claim 的 premises 包含另一条 active claim，之后该前提被 REV/CON，依赖项只从 active 变为 needs_review；原文和用户编辑文本均不被自动改写。

# 二、增量设计方案

## 2.1 实现模型

### 2.1.1 上下文视图

```plantuml
@startuml
actor 用户

package "渲染进程" {
  [TranscriptPanel]
  [TranscriptMemoryPanel]
  [transcriptStore]
}

package "Electron 主进程" {
  [TranscriptAnalysisService]
  [ConsolidationService]
  [MemoryStore]
  [TranscriptMemoryHandlers]
  [FileHandlers]
}

package "本地数据 dataDir" {
  [transcripts会话]
  [memory书级与全局]
  [logs.json]
}

cloud "aux 模型引擎" as Aux

用户 --> [TranscriptMemoryPanel] : 查看/编辑/删除/合并
[TranscriptPanel] --> [TranscriptAnalysisService] : IPC 停录分析/重新分析
[TranscriptMemoryPanel] --> [TranscriptMemoryHandlers] : transcript:memory:*
[TranscriptMemoryHandlers] --> [MemoryStore] : 每文件串行 mutation
[TranscriptAnalysisService] --> [transcripts会话] : 先保存主分析
[TranscriptAnalysisService] --> [MemoryStore] : 分析前读取旧记忆
[TranscriptAnalysisService] --> [ConsolidationService] : 主分析成功后一次
[ConsolidationService] --> Aux : HTTPS 每次有效停录最多一次
[ConsolidationService] --> [MemoryStore] : 校验后的动作事务
[MemoryStore] --> [memory书级与全局] : tmp+rename / .bak
[ConsolidationService] --> [logs.json] : 丢弃/失败可见日志
[FileHandlers] --> [MemoryStore] : 书删除成功后 best-effort 清理
[TranscriptAnalysisService] --> [transcriptStore] : 独立 transcript:memoryResult 事件
@enduml
```

关键边界：

- 主分析与记忆整合共享同一次 aux 配置解析，但不共享“成功/失败”状态；主 analysis 先落盘、先发主 done。aux 的 `'auto'` 默认跟随对话引擎，不是自动选最便宜档。
- 整合只读取当前书和全局记忆，不遍历其它书文件，不做跨书自动综合。
- 记忆结果通过独立 `transcript:memoryResult` 事件回报，不修改主分析的 `analysisBusy`、`analysisError` 或 `session.analysis.status`。
- Wiki、nmem、atlas 都不是本系统运行时依赖；claim id/chapterKey 仅作为未来外部引用锚点保留。

### 2.1.2 服务/组件总体架构

```plantuml
@startuml
package "既有组件" {
  [TranscriptAnalysisService]
  [TranscriptService]
  [SettingsService]
  [LogService]
  [AiReaderView]
  [App]
  [TranscriptPanel]
  [atomicWrite]
}

package "新增认知记忆组件" {
  [MemoryStore]
  [ConsolidationService]
  [MemoryInjection]
  [TranscriptMemoryHandlers]
  [TranscriptMemoryPanel]
}

[TranscriptAnalysisService] --> [MemoryInjection] : 小结前一次（纯函数）
[TranscriptAnalysisService] --> [ConsolidationService] : 主分析落盘后一次
[ConsolidationService] --> [TranscriptService] : evidence 校验
[ConsolidationService] --> [MemoryStore] : 每文件事务
[TranscriptMemoryHandlers] --> [MemoryStore] : IPC 每次调用
[MemoryStore] --> [atomicWrite] : 每次写盘
[TranscriptAnalysisService] --> [SettingsService] : 每次运行读取开关
[ConsolidationService] --> [LogService] : 每动作/失败
[AiReaderView] --> [TranscriptMemoryPanel] : 伴读记忆 Tab
[AiReaderView] --> [TranscriptPanel] : 转写 Tab/证据聚焦
[TranscriptMemoryPanel] --> [TranscriptMemoryHandlers] : 5 个 invoke
[TranscriptMemoryPanel] --> [App] : onOpenBookAt 跨书跳转
@enduml
```

新增/修改文件单一职责：

| 文件 | 职责 | 明确不负责 |
|---|---|---|
| `electron/services/ai/memory-store.ts` | MemoryFile 生命周期、串行 mutation、备份/恢复、用户操作持久化、删书后 best-effort 清理 | 模型调用、动作语义推断 |
| `electron/services/ai/consolidation.ts` | prompt 契约、响应解析、五动作校验执行、confidence/CASCADE、幂等键判断 | 直接拼 UI、任意文件 IO |
| `electron/services/ai/memory-injection.ts` | 候选筛选、相关性排序、预算、消息包装（纯函数） | 读取 MemoryStore、修改 claim、向量检索 |
| `electron/ipc/transcriptMemoryHandlers.ts` | IPC 入参白名单、DTO 返回、错误映射 | 业务规则重复实现 |
| `src/components/reader/TranscriptMemoryPanel.tsx` | 视图与发操作意图 | 本地持久化、自行推导 confidence |
| `src/stores/transcriptStore.ts` | `activeSession` 与一次性证据跳转请求 | 长期保存 MemoryFile、保存 viewSession |
| `src/global.d.ts` | MemoryFile/Claim/Evidence/DTO/事件类型的共享契约 | 主进程领域实现 |

配置项集中在既有 `settings.transcript`：`memoryEnabled: boolean`，默认 false。预算常量分别只定义在 consolidation 与 memory-injection 模块，不跨层复制到 UI；Memory 类型只放 `src/global.d.ts`，主进程反向 import，不在三处各写一份。

### 2.1.3 核心流程与状态机

**主分析到整合的顺序：**

```plantuml
@startuml
start
:读取本次 session 与书籍;
:执行既有段分析/小结/发现;
:applyAnalysis 原子保存主产物;
:发送主分析 done;
if (memoryEnabled 且存在 comment/question 段或 summary 非空?) then (否)
  :memory=skipped;
else (是)
  :读取当前书+全局最新记忆;
  if (两个目标文件均记录该输入且未强制?) then (是)
    :memory=skipped（幂等）;
  else (否)
    :按允许写入的文件范围调用 aux 一次;
    if (调用/解析成功?) then (否)
      :不写记忆; 记日志; memory=failed;
    else (是)
      :逐动作校验并解决同目标冲突;
      :按文件队列重新读取并二次校验;
      :对最终 REV/CON 做直接前提 CASCADE;
      :每文件同次事务写入有效动作及完成记录;
      :memory=done/partial;
    endif
  endif
endif
:发送独立 transcript:memoryResult 事件;
stop
@enduml
```

**claim 状态机：**

```plantuml
@startuml
[*] --> active : EXP / REV 新条目
active --> needs_review : 前提被 REV/CON / 用户标记
needs_review --> active : 用户复核恢复
active --> superseded : REV / 用户改状态
needs_review --> superseded : REV / 用户改状态
active --> retracted : CON / 用户改状态
needs_review --> retracted : CON / 用户改状态
active --> resolved : RES（仅 confusion/question）/ 用户改状态
needs_review --> resolved : RES（仅 confusion/question）/ 用户改状态
resolved --> active : 用户重开
superseded --> active : 用户改状态
retracted --> active : 用户改状态
active --> [*] : 仅用户物理删除
needs_review --> [*] : 仅用户物理删除
resolved --> [*] : 仅用户物理删除
superseded --> [*] : 仅用户物理删除
retracted --> [*] : 仅用户物理删除
@enduml
```

约束：模型路径不存在到 `[*]` 的边；superseded/resolved/retracted 不再接受模型状态迁移。DUP 只刷新 active/needs_review 的 updatedAt，不改变图中状态。userEdited 只冻结文本，不冻结状态：模型仍可对 userEdited 条目 REV/CON/RES/DUP，CASCADE 也可把它标为 needs_review；这些操作都不改文本。

## 2.2 接口设计

### 2.2.1 总体设计

| 接口 | 类型 | 用途 | 稳定性 |
|---|---|---|---|
| `MemoryStore.load/mutate` | 主进程内部 | 唯一 MemoryFile 读改写入口 | 实验 |
| `ConsolidationService.run` | 主进程内部 | 一次模型整合及校验执行 | 实验 |
| `buildMemoryInjection/injectMemoryIntoSummaryMessages` | 纯函数 | 构造记忆块并无损包装小结消息 | 实验 |
| `transcript:memory:get` | IPC invoke | 读取书级或全局文件 | 实验 |
| `transcript:memory:update` | IPC invoke | 只编辑 claim.text | 实验 |
| `transcript:memory:delete` | IPC invoke | 用户物理删除单条 claim | 实验 |
| `transcript:memory:changeStatus` | IPC invoke | 用户手动状态迁移 | 实验 |
| `transcript:memory:merge` | IPC invoke | 同文件合并重复 claim | 实验 |
| `transcript:memoryResult` | 新 IPC event | 报告整合成功/跳过/失败，独立于主分析 | 稳定扩展 |

版本策略：MemoryFile 用 `schemaVersion`。IPC DTO 只加可选字段保持向后兼容，主进程白名单校验。未来版本只读报错。停录、重新分析与用户重试复用现有分析入口，行为见 §2.2.3。

### 2.2.2 主进程内部接口

```ts
interface MemoryStore {
  load(bookId: string | null): Promise<MemoryLoadResult>
  mutate(
    bookId: string | null,
    operation: (file: MemoryFile) => MemoryMutationOutcome
  ): Promise<MemoryMutationResult>
  markEvidenceDrift(bookId: string, currentContentHash: string): Promise<void>
  /** 书删除成功后的 best-effort 清理；文件不存在视为成功 */
  deleteBookMemory(bookId: string): Promise<MemoryDeletionResult>
}

interface ConsolidationService {
  run(input: ConsolidationInput): Promise<ConsolidationResult>
}

function buildMemoryInjection(input: MemoryInjectionInput): MemoryInjectionResult
function injectMemoryIntoSummaryMessages(
  messages: SummaryMessage[],
  block: string
): SummaryMessage[]

type MemoryMutationOutcome = {
  file: MemoryFile
  applied: number
  dropped: DroppedAction[]
  warning?: string
}
```

- `MemoryStore.mutate` 的 operation 在对应文件队列内执行，且总是基于队列中的最新文件；调用方不得先读一份旧 file 再整份覆盖。
- `ConsolidationService.run` 只对模型调用一次；解析失败抛分类错误，动作级非法不使整批抛错，而是计入 `dropped[]`。
- `MemoryLoadResult` 区分 `found/empty/recovered_corrupt/future_version/conflict/unreadable`。公共 `load` 进文件队列，`mutate` 在队列内调用私有读取，避免重复入队。`future_version` 和 `conflict` 保留原文件；读错一侧时该侧禁止写入，主分析继续。
- `injectMemoryIntoSummaryMessages` 在 block 为空时返回原 `messages` 引用；非空时只追加到最后一条 user 消息，不改 system 与既有 user 文本。
- `deleteBookMemory` 不参与书删除事务：书删除成功后才调用，失败只返回 warning，不回滚书籍删除。

### 2.2.3 IPC 清单与契约

以下方法同时加入 preload `api` 和 `src/global.d.ts` 的 `Api`；handler 入参先按 `unknown` 接收再校验，不能依赖渲染层类型代替运行时检查。

```ts
transcriptMemoryGet(bookId: string | null): Promise<MemoryGetResult>

transcriptMemoryUpdate(request: {
  bookId: string | null
  claimId: string
  text: string
}): Promise<MemoryMutationResult>

transcriptMemoryDelete(request: {
  bookId: string | null
  claimId: string
}): Promise<MemoryMutationResult>

transcriptMemoryChangeStatus(request: {
  bookId: string | null
  claimId: string
  status: MemoryClaimStatus
}): Promise<MemoryMutationResult>

transcriptMemoryMerge(request: {
  bookId: string | null
  keepId: string
  removeId: string
}): Promise<MemoryMutationResult>
```

IPC 通道依次为 `transcript:memory:get/update/delete/changeStatus/merge`；全局文件只能通过 `bookId=null` 访问，`global` / `__global__` 不得作为 bookId 传入。

`transcriptRunAnalysis` 增加可选第三参 `{ memoryConsolidation?: 'auto' | 'skip' | 'force' | 'retry'; expectedMemoryInputFingerprint?: string }`。省略为 `auto`。`skip` 只跑主分析，`force` 显式重分析并重跑两个范围，`retry` 仅用最近成功保存的输入补记忆，要求附输入指纹。开关关闭时 `retry` 返回可见的关闭结果，其余模式仍可运行主分析。沿用现有通道。

共同前置/后置条件：

| 接口 | 前置条件 | 后置条件与异常映射 |
|---|---|---|
| `transcript:memory:get` | bookId 为合法书籍 ID 或 null；null 表示全局；拒绝 `global`/`__global__` | 返回完整文件和可选恢复警告；路径非法返回 `invalid_request`，读取失败返回 `storage_error`；`future_version` 只读报错，不隔离、不写空文件 |
| `transcript:memory:update` | claim 存在；trim 后 text 为 1～500 字 | 只改 text/userEdited/updatedAt 并重算 confidence；text 写入前折叠换行/控制字符；成功返回最新 file；不存在返回 `not_found` |
| `transcript:memory:delete` | 用户已在 UI 二次确认；claim 存在 | 物理删除该条；后继的 `predecessor` 重接到被删条目的前驱，清理同文件 premises 引用；其它条目文本不动 |
| `transcript:memory:changeStatus` | claim 存在；status 为五态之一；resolved 仅允许 confusion/question | 改状态与 updatedAt；superseded/retracted 触发直接前提 CASCADE；userEdited 不阻塞状态迁移；非法 kind 返回 `invalid_transition` |
| `transcript:memory:merge` | keepId/removeId 不同且在同文件同时存在 | 保留 keep 文本/status/origin，合并证据和前提、重接线演进引用、重算 confidence，物理删除 remove，userEdited=true；不跨书/全局合并 |

错误返回采用判别联合，不让调用方猜字段：

```ts
type MemoryGetResult =
  | { success: true; file: MemoryFile; warning?: string }
  | { success: false; error: string; code: MemoryErrorCode }

type MemoryMutationResult =
  | { success: true; file: MemoryFile; warning?: string }
  | { success: false; error: string; code: MemoryErrorCode }
```

`MemoryErrorCode = invalid_request | not_found | invalid_transition | storage_corrupt | storage_error | conflict | future_version`。handler 同时写 `TranscriptMemory` 日志；可预期操作失败由面板 Toast，后台整合结果走独立 `transcript:memoryResult` 事件。

**独立记忆结果事件：**

```ts
interface TranscriptMemoryResult {
  sessionId: string
  inputFingerprint?: string
  status: 'skipped' | 'done' | 'partial' | 'failed'
  applied: number
  dropped: number
  outcomes?: Partial<Record<'book' | 'global', 'applied' | 'no_actions' | 'already_complete' | 'failed'>>
  error?: string
}

// preload
onTranscriptMemoryResult(callback: (result: TranscriptMemoryResult) => void): () => void
```

普通流程在主分析发出 done 后报告。`retry` 以既有成功结果为输入，只发记忆事件。两条路径均不改变 `analysisBusy`、`analysisError` 或 `session.analysis.status`。渲染层按会话判断结果是否适用，刷新记忆面板并按 `status` 提示。

**典型调用示例（实现后的真实渲染层调用形式）：**

```ts
const bookMemory = await window.api.transcriptMemoryGet(currentBook.id)
const globalMemory = await window.api.transcriptMemoryGet(null)
const edited = await window.api.transcriptMemoryUpdate({
  bookId: currentBook.id,
  claimId: claim.id,
  text: '我先前关于先验演绎的判断需要限定在客观演绎语境中。'
})
```

## 2.3 数据模型

### 2.3.1 设计目标

- claim 是用户认知，不与书正文事实混存；每条都能回到来源 session/segment。
- 书级与全局只用两个 JSON 文件路径规则，数百条规模内全量读取，无索引数据库。
- 所有模型不可信字段在程序侧重建：id/status/confidence/predecessor/userEdited/时间戳/来源书与 contentHash。
- 文件可向前兼容地增加可选字段，但首版写出的不变量只有一个校验出口；损坏数据不以“空成功”静默覆盖。

### 2.3.2 领域类型与关系

```ts
type MemoryClaimKind = 'understanding' | 'confusion' | 'stance' | 'question'
type MemoryClaimStatus = 'active' | 'superseded' | 'resolved' | 'retracted' | 'needs_review'
type MemoryClaimOrigin = 'user_stated' | 'model_inferred'

interface MemoryEvidence {
  bookId: string
  sessionId: string
  segmentIds: string[]
  chapterKey?: string
  chapterTitle?: string
  bookContentHash?: string
  quote?: string
  quoteSource?: 'raw' | 'corrected'
  note?: string
  possiblyStale?: boolean
}

interface MemoryClaim {
  id: string
  bookId: string | null
  chapterKey?: string
  kind: MemoryClaimKind
  text: string
  status: MemoryClaimStatus
  origin: MemoryClaimOrigin
  confidence: number
  evidence: MemoryEvidence[]
  premises: string[]
  predecessor?: string
  createdAt: string
  updatedAt: string
  userEdited: boolean
}

interface MemoryFile {
  schemaVersion: 1
  revision: number
  scope: 'book' | 'global'
  bookId: string | null
  updatedAt: string
  /** 本文件已处理的输入。与动作同一次原子写。 */
  consolidationReceipts?: Array<{
    sessionId: string
    inputFingerprint: string
    result: 'applied' | 'no_actions'
    at: string
  }>
  claims: MemoryClaim[]
}
```

`MemoryEvidence.bookId/bookContentHash/possiblyStale/chapterTitle/quoteSource` 是程序填写的溯源元数据：PRD 原字段全部保留。`bookId`/`bookContentHash` 让全局 claim 能跨书跳段并判断漂移；`chapterTitle` 是章节名快照，书删除后仍能显示来源；`quoteSource` 区分 quote 命中原文还是模型清洗文本。模型输出不接受这些字段。旧书若暂时没有 contentHash，evidence 仍允许创建，只是该证据暂不能做 hash 漂移比较。

所有 Memory 类型（`MemoryFile/MemoryClaim/MemoryEvidence/MemoryGetResult/TranscriptMemoryResult` 等）统一定义在 `src/global.d.ts`，主进程反向 import，preload 与渲染层不得另写一份。模型输出的 `claim.text` 最多 200 字，写入前折叠换行与控制字符；面板编辑允许 1～500 字，同样折叠换行，避免注入单行格式被伪造。

```plantuml
@startuml
class MemoryFile {
  scope
  revision
  consolidationReceipts
  claims
}
class MemoryClaim {
  kind
  text
  status
  origin
  confidence
  userEdited
}
class MemoryEvidence {
  chapterKey
  chapterTitle
  quote
  quoteSource
  note
  possiblyStale
}
MemoryFile "1" *-- "0..*" MemoryClaim
MemoryClaim "1" *-- "0..*" MemoryEvidence
MemoryClaim "0..1" --> "0..1" MemoryClaim : predecessor
MemoryClaim "0..*" --> "0..*" MemoryClaim : premises
@enduml
```

对象生命周期：EXP/REV 创建，REV/CON/RES 只改状态，用户编辑只改文本，用户删除/合并才物理移除。`userEdited` 只冻结文本，不冻结状态：模型仍可对 userEdited 条目做 REV/CON/RES/DUP，CASCADE 也可把它标为 needs_review。predecessor 只指向同文件历史 claim；premises 首版也只允许同文件 active/needs_review，避免跨文件事务和全库反向依赖扫描。

### 2.3.3 书级 JSON 示例

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "scope": "book",
  "bookId": "book-01",
  "updatedAt": "2026-11-20T10:00:00.000Z",
  "consolidationReceipts": [{
    "sessionId": "s-1763672400000-a1b2c3d4",
    "inputFingerprint": "f1e2d3c4b5a6",
    "result": "applied",
    "at": "2026-11-20T10:00:00.000Z"
  }],
  "claims": [
    {
      "id": "c-8d6f14e7-9d55-4e2c-a1b4-c10000000001",
      "bookId": "book-01",
      "chapterKey": "12:120:48",
      "kind": "stance",
      "text": "我觉得康德这里就是在循环论证",
      "status": "active",
      "origin": "user_stated",
      "confidence": 0.7,
      "evidence": [
        {
          "bookId": "book-01",
          "sessionId": "s-1763672400000-a1b2c3d4",
          "segmentIds": ["seg-7"],
          "chapterKey": "12:120:48",
          "chapterTitle": "先验演绎",
          "bookContentHash": "9f2a7c18d0e44b61",
          "quote": "康德这里就是在循环论证",
          "quoteSource": "raw",
          "note": "先验演绎章",
          "possiblyStale": false
        }
      ],
      "premises": [],
      "createdAt": "2026-11-20T09:50:00.000Z",
      "updatedAt": "2026-11-20T09:50:00.000Z",
      "userEdited": false
    }
  ]
}
```

REV 后旧条目仍在原文件中，status 改为 superseded；新条目为 active，`predecessor` 等于旧 id。演进关系不另存 successors，面板按全文件扫描派生，避免双写不一致。

### 2.3.4 全局 JSON 示例

```json
{
  "schemaVersion": 1,
  "revision": 1,
  "scope": "global",
  "bookId": null,
  "updatedAt": "2026-11-20T10:05:00.000Z",
  "claims": [
    {
      "id": "c-8d6f14e7-9d55-4e2c-a1b4-c10000000002",
      "bookId": null,
      "kind": "understanding",
      "text": "我倾向于先弄清一个概念在论证中的位置，再判断作者是否循环论证",
      "status": "active",
      "origin": "model_inferred",
      "confidence": 0.4,
      "evidence": [
        {
          "bookId": "book-01",
          "sessionId": "s-1763672400000-a1b2c3d4",
          "segmentIds": ["seg-9"],
          "chapterKey": "12:120:48",
          "chapterTitle": "先验演绎",
          "bookContentHash": "9f2a7c18d0e44b61",
          "note": "由本次评论归纳的阅读倾向",
          "possiblyStale": false
        }
      ],
      "premises": [],
      "createdAt": "2026-11-20T10:05:00.000Z",
      "updatedAt": "2026-11-20T10:05:00.000Z",
      "userEdited": false
    }
  ]
}
```

全局 claim 的 `bookId` 必须为 null 且不带 claim.chapterKey；来源章仍保存在 evidence 中。书级文件的 claim.bookId 必须与文件名一致。全局只接受当前会话明确表达的跨书/一般阅读倾向，不扫描其它书来自动升华。

### 2.3.5 路径、版本与原子写

- 书级：`<dataDir>/memory/<bookId>.json`；全局：`<dataDir>/memory/global.json`。
- dataDir 只从既有 `getDataDir()` 获取；开发版与日常版天然隔离，不新增路径配置、不搬运两版数据。
- bookId 先复用 `assertSafeBookId`，claimId/sessionId/segmentId 走同等白名单。`global`、`__global__` 的大小写变体一律拒绝。读、写、隔离和清理共用按 Windows 路径大小写规则归一后的队列键，文件里仍保留原始 ID。发现同一路径对应不同书 ID 或 scope 时返回 `conflict` 并保留原件。全局只由 `bookId=null` 访问。
- 新文件从 `schemaVersion=1, revision=1` 开始；每次成功 mutation 只增加一次 revision。读取时严格校验 scope/bookId、字段类型、五态/kind/origin 和 evidence 数组；未知可选字段忽略以保持向前兼容。
- 版本策略：`schemaVersion < 当前版本` 走迁移或明确报错；`schemaVersion > 当前版本` 视为未来版本，只读报错（`future_version`），不隔离、不覆盖、不写空文件。只有 JSON 损坏或当前版本 schema 校验失败才进入损坏恢复。
- 写流程：同目录唯一 `.<uuid>.tmp` → 完整写入 → 若目标存在先复制为 `<file>.bak` → rename → finally 清理 tmp。备份失败则不替换目标。
- 公共 `atomicWriteFile` 增加向后兼容的可选 backup/唯一 tmp 能力；默认旧调用行为不变。memory-store 不复制第三套原子写实现。
- 数据目录迁移在复制任何文件前对 `memory/` 做冲突预检。同名目标含大小写别名、备份和未来版本原件。存在冲突则返回具体路径，目标和源均保留，用户可用空目录或现有「仅切换」。S1 提供预检规则，S6 接既有迁移入口。

### 2.3.6 损坏恢复与串行写

1. JSON 解析或当前版本 schema 校验失败时，先验证普通 `.bak`。有健康副本则固定一份独立 `<file>.recovery-<epochMs>-<shortUuid>.bak`，成功后再隔离坏主文件到 `<file>.corrupt-<epochMs>-<shortUuid>.bak`。恢复副本不参加普通轮转或损坏副本自动清理。固定副本失败时停止本次恢复和 mutation，保留现有文件并报错。
2. 本次返回空 MemoryFile + `recovered_corrupt` 警告；不立即写空 JSON。只有后续有效 mutation 才创建新文件，损坏字节始终可人工恢复。
3. `schemaVersion > 当前版本` 不属于损坏：只读报 `future_version`，不重命名、不写空文件，避免降级版本把新数据覆盖成旧 schema。
4. 面板读取显示 Toast/警告条；后台路径写 `storage_corrupt` 日志并 Toast。普通 `.bak` 只保留最近一个有效前版本；损坏隔离副本不参与该单份清理，每书最多保留 3 份，超出按时间删最旧。
5. 每个文件一条 Promise 链，key 取 §2.3.5 的规范化文件身份。完整读改写、可能改变磁盘的损坏隔离及删书清理都在链内。前次失败不阻断后续，但本次错误必须返回并记录。
6. 只保证单主进程内串行；开发版/日常版数据隔离，不引入跨进程锁。若未来支持多进程共享 dataDir，需另开任务。

### 2.3.7 删书与 contentHash 漂移

**删书采用「书删除成功后 best-effort 清理」，不做暂存两阶段：**

- `file:deleteBook` 先完成书架/进度/书签删除；只有删除成功后才调用 `MemoryStore.deleteBookMemory(bookId)`。
- 记忆清理失败不回滚书删除、不阻塞成功返回；返回 warning 并写 WARN 日志，提示残留路径。
- 主文件、普通 `.bak`、健康恢复副本和损坏隔离副本一并清理。回写时在同一文件队列内重查书架身份，迟到的书级 EXP 不得复建已删除的书。全局文件不动，全局 claim 指向该书的 evidence 保留。
- 不引入 `memory/.deleting/` 暂存、token、启动恢复或跨进程事务；记忆删除不是书删除成功的必要条件。
- 前端删除链路去重：`useShelfBookOps` 与 `bookStore.removeBook` 只能有一处发 `deleteBook`；`deleteBookMemory` 对文件不存在视为成功，保证重复调用幂等。
- 批量删书逐本执行；单本失败不阻断其它本，UI 成功数按实际返回统计。来源书/会话不存在时只禁用证据跳转并说明，不删除全局认知。

**漂移策略：**每次有效停录分析读取到当前 contentHash 后，对当前书文件和 global.json 中 `evidence.bookId===当前书` 且证据 hash 与当前 hash 均存在的证据比较 hash。不同则只设 `possiblyStale=true` 和更新文件 revision；不删除 evidence、不修改 claim.status/text/confidence。该标记不自动清除，因为新正文不能证明旧 quote 仍有效。漂移检测采用下次分析时的懒标记，不做全库后台扫描。

### 2.3.8 confidence 的确定性程序规则

模型输出没有 confidence 字段；程序在 EXP/REV/RES/merge 后统一重算，DUP 不重算。

1. 先去除完全重复 evidence，再按 `bookId + sessionId + chapterKey` 分“独立来源组”。同 session 同章的多个段或重复表述只算一组；不同 session 或不同章可分别计组。
2. 组内只要有一条通过 quote 校验的 evidence，该组记为 D（直接原话组），否则记为 I（推断支持组）。
3. `D>0`：`confidence = min(0.95, 0.70 + 0.10×(D-1) + 0.05×I)`。
4. `D=0`：`confidence = min(0.70, 0.40 + 0.05×max(0, I-1))`；完全无有效证据的新 claim 不接受。
5. 结果保留两位小数。示例：1 条直接原话=0.70；2 个独立直接来源=0.80；1 直接+1 推断=0.75；1 个推断来源=0.40；推断来源最高 0.70。

DUP 不合 evidence、不增 confidence；REV 的新观点不继承旧观点证据，避免把“被修正的旧认知”当作新观点支持。旧证据仍可从 predecessor 链查看。

### 2.3.9 用户编辑后的 origin/userEdited 语义

- `transcript:memory:update` 只允许修改 text，并强制 `userEdited=true`；不允许渲染层提交 origin/confidence/evidence。
- **origin 不自动迁移。**“用户背书”由 userEdited 表达，不能把一次面板编辑伪造成 session 中的 user_stated 原话。
- 原 user_stated 编辑后仍保留已验证 evidence 和 origin，UI 同时显示“用户陈述 / 已编辑”，不再把当前文本宣称为逐字原话。
- 原 model_inferred 编辑后显示“模型推断 / 已人工背书”，origin 仍为 model_inferred，继续满足“所有 user_stated 都有程序验证 quote”的硬不变量。
- **文本冻结、状态可迁**：模型整合不得改写 userEdited 的 `text`；但 REV/CON/RES/DUP 可以改状态或刷新 `updatedAt`，CASCADE 也可以把 userEdited 依赖项标为 `needs_review`。所有这类操作只改 status/updatedAt/引用，不动文本。用户自己的状态操作不受此限制。

## 2.4 origin=user_stated 的 quote 程序校验

### 2.4.1 单一 normalizeQuote

将现有规范化函数抽为 `electron/utils/quoteText.ts`（名称可按现有工具目录约定微调），供原文锚定、记忆 quote 和注入文本 bigram 共用。规范化规则保持现状：转小写，去空白、常见中英文标点、括号、书名号、引号、破折号等；匹配与注入前额外折叠 `\s+` 与控制字符。原文锚定仍可有模糊兜底，claim origin 校验绝不调用该兜底。**存储的 `evidence.quote` 保留原文**，只在匹配/注入时规范化，避免证据展示被破坏。

### 2.4.2 校验算法

对每个 EXP/REV 新 claim 和 RES 附加 evidence：

1. **结构校验**：程序先强制写入 `evidence.bookId=当前书`，模型误传的来源书/hash 一律忽略；sessionId 必须等于当前已落盘 session.id；segmentIds 去重后非空，且每个 id 都在该 session 中存在。bookContentHash 有值时由程序重填，旧书缺失时不因此拒绝证据。
2. **章节校验**：chapterKey 优先取来源段的 `chapterRef`（录音时写入的导航章键）；缺失时再由程序按当前书派生。模型传入的 chapterKey 只在能对应 segmentRef 或当前书章节时采纳，非法值忽略，不因正文重构丢弃 evidence。
3. **文本候选**：只取该 evidence 自己 `segmentIds` 对应的段，去重后按 session 中段的原始顺序排序，且必须**连续相邻**；对 user_stated，每个来源段 intent 必须为 comment 或 question，reading/unknown/缺失 intent 不可背书。
4. **精确包含**：`normalizedQuote = normalizeQuote(evidence.quote)`，其不能为空；把上述连续段按原顺序拼接后规范化，先匹配 rawText 拼接，再匹配 correctedText 拼接。命中 raw 记 `quoteSource='raw'`，仅命中 corrected 记 `quoteSource='corrected'`；不得借用其它 evidence 或非连续段的原文。
5. **失败清理**：quote 不匹配时删除该 evidence 的 `quote/quoteSource`，保留已通过结构校验的段引用和 note，并写 `quote_downgraded` 日志（含 actionIndex/segmentIds/失败原因）。若同一 claim 没有任何直接原话 evidence，强制 `origin=model_inferred`。
6. **最低证据**：EXP/REV 至少保留一条结构有效的 evidence，否则丢弃动作。origin=user_stated 至少有一条直接原话 evidence；绝不仅凭模型声明接受。

该算法不比较 claim.text 与 quote 是否逐字相等：claim 可以是用户原话的短摘要，但 origin=user_stated 的语义必须有可定位原话支撑。quote 最长 500 字，note 最长 200 字，claim.text 最长 200 字；超长部分按头尾保真截断或拒绝该动作，避免异常响应撑爆文件/prompt。多段 quote 只允许同一 evidence 内连续相邻的段，防止模型挑几段拼接后冒充原话。

### 2.4.3 边界结果

| 情况 | 结果 |
|---|---|
| quote 仅标点/空白，normalize 后为空 | 校验失败，移除 quote |
| quote 只在 reading 段出现 | 不可证明用户主张，降级 model_inferred |
| quote 是 ASR 近似但非规范化后精确包含 | 不走 bigram，降级 model_inferred |
| quote 命中 evidence 之外的段 | 不采纳，降级 model_inferred |
| 多段 segmentIds 在 session 中不连续 | 不拼接匹配，降级 model_inferred |
| quote 仅在 correctedText 命中 | 接受，记 quoteSource='corrected'；UI 不标成“逐字原话” |
| 多 evidence 只有一条通过 | 保留所有结构有效证据，origin 可为用户陈述；confidence 仅一组记 D |
| session/segment 编造或来自别的书 | 该 evidence 无效；无其它有效 evidence 时丢弃动作 |
| 用户面板编辑模型 claim | userEdited=true，不伪造 quote，不自动改 origin |

## 2.5 整合遍（consolidation pass）

### 2.5.1 输入与预算

整合消费**主分析已落盘的 saved session**，包括 summary/findings、comment/question 段的 id/rawText/correctedText/intent/chapter，以及 navLog/bookContentHash；不重新执行 intent、校对或锚定。

模型上下文分三块：

1. 本次发现：summary 与 findings 全量（findings 本身 1～4 条），相关 comment/question 段按原顺序，合计最多 8,000 字符。
2. 当前书 active/needs_review 紧凑列表：`id/kind/status/userEdited/updatedAt日期/chapterKey/text`。
3. 全局 active/needs_review 紧凑列表，仅作补充，不包含其它书文件。

旧记忆总共最多 80 条、12,000 字符，每条 text 最多 160 字。先保当前章、文本相关项及 §2.6.2 的显式回指候选，再按 updatedAt 新近排序。书级先最多 60 条，全局最多 20 条，未用名额可由另一方补足。超预算记录 `memory_context_truncated`。执行端用发送候选快照限定可操作目标，再对完整文件进行状态、引用与去重校验。

整合请求复用 aux 引擎的 `timeoutMs`，`maxTokens=3000`；每次响应最多接受 8～12 个 actions（首版取 12），超出部分按顺序丢弃并写 `action_budget_exceeded` 日志。该预算只由 consolidation 模块持有，不新增价格计算器或引擎路由。

**幂等：**两个目标文件各自保存 `consolidationReceipts`。键仍为 `{sessionId, inputFingerprint}`。用固定顺序 JSON 编码 saved session 的 id、summary、findings 的 kind/text/锚点，以及按会话顺序的 comment/question 段 id/rawText/correctedText/intent 后算 SHA-256。排除生成型 finding ID、存笔记状态、时间戳和文件 revision。两侧均完成即 `skipped`。单侧已完成时仅请求缺失侧范围的动作，已完成侧可做参考，执行端拒绝写入。空 actions 可记 `no_actions`，解析失败、文件失败或仅有被拒动作的范围保持未完成。每文件重新进入队列后再查键，动作和结果同一次原子提交。

**重新分析入口：**在启动前提供「仅重新分析」（默认 `skip`）与「强制重新整合」（`force`，费用提示）。用户从部分失败反馈选择「重试未完成的记忆」（`retry`）时传失败结果关联的输入指纹。主进程比对最近成功保存的输入指纹，匹配后跳过主分析，只补未完成侧并发独立结果事件。输入已变则提示「这次结果已更新，请以最新分析为准」。强制重跑同键时保留每侧上次成功记录，直至该侧新写入成功。强制重跑部分失败时，回报明确哪些范围此次未更新，用户可再次显式强制重跑。

### 2.5.2 五动作输出契约

```json
{
  "actions": [
    {
      "op": "EXP",
      "claim": {
        "bookId": "book-01",
        "chapterKey": "12:120:48",
        "kind": "stance",
        "text": "原子主张",
        "origin": "user_stated",
        "evidence": [
          {
            "sessionId": "s-1763672400000-a1b2c3d4",
            "segmentIds": ["seg-7"],
            "chapterKey": "12:120:48",
            "quote": "必须来自评论段",
            "note": "可选"
          }
        ],
        "premises": []
      }
    },
    {
      "op": "REV",
      "targetId": "c-old",
      "claim": {
        "bookId": "book-01",
        "kind": "understanding",
        "text": "修正后的新主张",
        "origin": "user_stated",
        "evidence": [
          {
            "sessionId": "s-1763672400000-a1b2c3d4",
            "segmentIds": ["seg-9"],
            "chapterKey": "12:120:48",
            "quote": "先验统觉是前提而非结论"
          }
        ],
        "premises": []
      }
    },
    { "op": "CON", "targetId": "c-old", "evidence": [{ "sessionId": "s-1763672400000-a1b2c3d4", "segmentIds": ["seg-9"] }] },
    {
      "op": "RES",
      "targetId": "c-question",
      "evidence": [
        {
          "sessionId": "s-1763672400000-a1b2c3d4",
          "segmentIds": ["seg-8"],
          "quote": "现在明白了"
        }
      ]
    },
    { "op": "DUP", "targetId": "c-duplicate" }
  ]
}
```

示例仅说明形状。REV、CON、RES 都须提供本轮有效口述段。CON 的 evidence 用于验证，RES 的解答 evidence 可随条目保留。模型禁止输出 id/status/confidence/predecessor/userEdited/createdAt/updatedAt/source book/hash/possiblyStale；解析器忽略未知字段并记录。

解析接受代码块和前后少量解释文字，但根对象必须是对象且 actions 必须为数组，单动作 op 必须在五值内。空 actions 是合法“无变化”；根 JSON 损坏、actions 缺失或不是数组都是 parse_error，整轮不写记忆。

### 2.5.3 动作语义与硬校验

| 动作 | 允许目标/输入 | 执行结果 |
|---|---|---|
| EXP | claim.bookId 只能当前书或 null；全局不得带 chapterKey；text 1～200 字；至少一有效 evidence | 程序生成新 id、active、时间戳、confidence，写入对应文件 |
| REV | target 在书级或全局文件存在且 active/needs_review；新 claim 与 target 同 scope（target 为全局则新 claim 也必须全局）；至少一有效 evidence | 旧条目 superseded；新条目 active，程序强制 predecessor=targetId |
| CON | target 在允许文件存在且 active/needs_review，并有本轮有效口述段支持撤回 | 旧条目 retracted，不新建、不附文本修改 |
| RES | target 在允许文件存在且 active/needs_review，kind 只能 confusion/question，且有本轮有效口述段支持解答 | 旧条目 resolved，合并有效解答 evidence 并重算 confidence；understanding/stance 的 RES 丢弃 |
| DUP | target 在允许文件存在且 active/needs_review；userEdited 允许 | 只刷新 updatedAt；不合 evidence、不增 confidence、不新建 |

共同规则：

- REV/CON/RES/DUP 的 targetId 幻觉、已 superseded/resolved/retracted 都丢弃并写日志，包含 actionIndex/targetId/原因。目标须出现在模型本轮可见的候选中，且属于当前允许写入的书／全局范围。REV、CON、RES 要提供本轮有效评论/提问段支撑，只有小结或旧记忆时保留原状态。CON 使用单独的 evidence 字段作验证，RES 可附解答证据；引用须保留否定、转述或修正所需语境。
- REV 的新 claim 必须与 target 同 scope；scope 不一致时丢弃。CON/RES/DUP 只操作 target 所在文件，不因“文件不同”误杀合法的全局动作。
- userEdited 条目在紧凑列表中带 `userEdited:true` 并明确“文本只读”；执行端禁止用模型 text 覆盖它，但允许 REV/CON/RES/DUP 改状态与刷新时间，也允许 CASCADE 标 `needs_review`。
- REV 的 predecessor 不采用模型字段，直接等于 targetId；其它动作不得设置 predecessor。
- 模型路径永无物理删除，未知 op（包括 DELETE/CASCADE）直接丢弃。CASCADE 是程序后处理，不是模型第六动作。
- EXP 若与 target 所在文件 active/needs_review 条目的 `kind + normalizeQuote(text)` 完全相同，则按 DUP 处理；若该旧条目 userEdited，仍按 DUP 刷新 updatedAt，但绝不改其文本。

### 2.5.4 同目标冲突互斥

在写文件前按 targetId 分组，优先级固定为：

**REV > CON > RES > DUP**。

理由：REV 同时保留“修正后的新认知 + 演进链”，信息量最大；CON 只收回旧认知，若与 REV 同时出现应以 REV 为准，避免丢掉用户刚表达的新判断；其次是旧问题已解答；DUP 最弱。每组只执行最高优先级的一条，同优先级取模型数组中第一条，其余写 `conflict_dropped` 日志。EXP 无 target 不参与该分组，但仍受精确重复保护。

在文件队列内重新读取最新数据。对比模型所见目标的 text、status、kind 与当前值，任一决策依据已变化就丢弃对应动作。按目标在仍有效的动作中执行已裁定优先级，避免失效 REV 压住合法动作。跨范围重试时按 §2.5.1 验证当前写入范围。

### 2.5.5 premises 建立与校验

- 只有 EXP/REV 可声明 premises；CON/RES/DUP 中该字段忽略并告警。
- 目标必须位于新 claim 同一 MemoryFile，存在且为 active/needs_review；允许引用 userEdited 条目，因为这里只建立依赖，不修改它。
- 空 id、幻觉 id、重复 id、跨文件 id、已终止状态 id、等于 REV targetId 的冗余自依赖全部剔除并记录；剩余合法 premises 宁缺毋滥，不因单个非法 premise 丢弃整个 claim。
- 新 claim 尚无外部依赖，故不会产生既有图环；用户 merge 时必须重新检查并排除 keepId 自引用和 predecessor 环。

### 2.5.6 CASCADE 与文件事务

1. 同一文件本批有效动作一次性应用，再收集最终被 REV→superseded、CON→retracted 的 id 集合。
2. 只扫描该文件中 `status===active` 且 premises 直接包含这些 id 的 claim，将其改为 needs_review；原本 needs_review 不变，RES 不触发。
3. 模型整合与用户手动改状态使用同一套 CASCADE：userEdited 依赖项也可以从 active 标为 needs_review，但只改状态，不改文本；不再记 `cascade_skipped_user_edited`。
4. 只处理直接依赖，不递归、不自动改文本、不删除。needs_review 不产生新的终止状态，因此没有第二轮级联。
5. 书级与全局分别一次原子写，包含各自的完成记录。REV 同 scope。单侧失败保留成功侧，在 memory.status=partial 和日志/Toast 标出属书级还是全局。后续同键用户重试只提交未完成侧。

## 2.6 记忆注入策略

### 2.6.1 触发点与硬过滤

- 在小结/发现 aux 调用前，基于本次已完成的段分析结果（`segmentResults` 中的 intent/correctedText）构造查询；不得使用分析前的 `analyzed` 旧字段，也不额外调用模型判断相关性。
- 开关关闭、MemoryFile 不存在或筛选结果为空，都视为无旧记忆。
- 候选只含当前书文件的 active/needs_review 和 global.json 的 active/needs_review。superseded/resolved/retracted 永不注入，只能在面板演进链查看。
- active 正常列出；needs_review 的同一行必须带 `[待复核]`，prompt 明确“这是历史认知线索，不是书内容事实，也不是用户本轮新陈述”。

### 2.6.2 无 embedding 的章节/文本相关性

查询文本取本次 `segmentResults` 中 `intent=comment/question` 段的 correctedText（缺失用 rawText），折叠 `\s+`/控制字符后最多 4,000 字；章节集合取这些段的 `chapterRef`（缺失回退 navLog/chapterIndex 对应的 chapterKey）。没有本次段分析结果时不构造查询。

候选按以下确定性规则入选：

1. **A 类：本章书级**——claim.chapterKey 命中本次章节集合，直接入选。
2. **B 类：书级未分章**——当前书且 chapterKey 为空，作为全书背景入选，最多补 2 条，避免挤掉 A/C。
3. **C 类：文本相关**——其它章书级或全局 claim，需与本次查询文本的字符 bigram 覆盖度达到 0.20，且 claim 的有效 bigram 数不少于 6（短 claim 不参与相关性筛选）。
4. 全局条目只走 C 类，不因“全局”无条件占用上下文；没有评论/提问文本时全局不注入。

bigram 集合复用 quoteText 的 normalizeQuote；覆盖度为 `交集大小 / min(claim.bigram数, 查询.bigram数)`，分母为 0 或 claim bigram 少于 6 时相似度为 0。它只用于排序/筛选，不用于 user_stated 证据判定。

排序：A 类优先，其后按覆盖度降序、updatedAt 降序、id 字典序保证稳定。选择采用“本书最多 8 条 + 全局最多 4 条，空余名额互补”的两遍填充，总计最多 12 条。

本轮有效评论/提问明确回指过去的判断时，例如「我之前的判断不对」，在本书配额内预留至多两条旧 active/needs_review 候选。按同类观点／语境相关度后按新近排序，标「可能对应，待核对」，由小结依据本轮陈述核实关联。无可信候选可以不关联。

### 2.6.3 预算与消息格式

| 项目 | 上限 |
|---|---|
| 总 claim 数 | 12 |
| 记忆块总字符 | 4,000（含标记，超出按排序末尾裁掉） |
| 单条 text | 200 字，复用 `clipTextHeadTail` 头尾保真 |
| 单行固定信息 | id、kind、status、chapterKey、updatedAt 日期、userEdited、text |

单行形态约定为：`[id][kind][active|needs_review待复核][chapterKey][日期][userEdited?] text`。id 和状态标记永不截断，预算只裁剪 text 或丢弃整条低优先项。写入文件与拼入 prompt 前都把 text 中的换行、制表符与控制字符折叠为空格；否则一条含换行的 claim 可以伪造出第二行 `[id][status]` 结构。

选中的 active 条目存在同文件且可核实的 predecessor 时，在同一行附一条有界的历史修正说明。终止态历史仅作为该条修正背景，不单独参加选择，仍计入 4,000 字符总预算。循环、缺失或跨文件引用时省略说明。

非空块追加到既有小结消息最后一条 user 内容末尾，system 与原有 user 前缀逐字不动。**无旧记忆时直接返回原消息数组引用**，因此提示词、消息数量、主分析输出 schema 与现状逐字一致；这一行为必须有深相等和字符串快照双重测试。

## 2.7 面板与证据交互

### 2.7.1 信息架构

右栏变为「转写台｜伴读记忆｜对话」。memoryEnabled=false 时不渲染伴读记忆 Tab；已有数据保留，开关重新打开后可继续读取。Tab id 使用 `'transcript' | 'memory' | 'chat'`，`onRightPanelTabChange` 必须显式三值映射，不能再把非 transcript 一律归为 chat。

`TranscriptMemoryPanel` 内部两层视图：

- **范围**：本书 / 全局。本书传当前 bookId，全局传 null；切书时取消旧请求并以最新 bookId 重载，防止慢响应覆盖新书。
- **主视图**：按 active → needs_review → resolved → superseded → retracted 固定顺序分组，可单状态过滤；空文件显示“完成一次停录分析后，这里会沉淀你的理解与疑问”。
- **理解缺口**：独立可折叠清单，规则严格为 `(active && (confusion||question)) || needs_review`，按 chapterKey 聚合；空 chapterKey 书级归“未分章”，全局归“跨书/一般倾向”。点击组只筛选既有 claim，不创建新数据。

### 2.7.2 claim 卡片与演进链

卡片显示 kind 中文标签、五态徽章、origin、两位小数 confidence、userEdited、证据漂移标记和 updatedAt。origin/userEdited 组合文案遵循 2.3.9，避免把编辑后的文本仍标成“逐字原话”。

证据区默认收起，展开显示来源章、quote/note、session 日期和“跳到原段”。possiblyStale=true 时显示“正文已变化，原段可能漂移”；来源书或 session 不存在时保留文本、禁用跳转并给出原因。

演进链不引入图库：沿 predecessor 向前找祖先，再反向展示“旧 → 新”，并扫描 claims 找直接后继；visited Set 防损坏数据环导致死循环。每个节点显示 kind/status/text 摘要，当前节点高亮，superseded/retracted/resolved 也可点开查看，但不会因此进入 prompt。

### 2.7.3 用户操作

- **编辑**：行内文本框，1～500 字；保存调 `transcript:memory:update`，写入前折叠换行/控制字符，成功后以返回 file 替换本地状态，失败保留草稿并 Toast。
- **删除**：ConfirmDialog 明示“物理删除此条；后继节点会自动接到它的前驱，并移除其它条目对它的前提引用；不删除其它条目”，确认后调 `transcript:memory:delete`。
- **改状态**：五态下拉；resolved 对 understanding/stance 禁用并解释。needs_review 提供一键恢复 active；superseded/retracted 触发与模型相同的直接前提复核规则。userEdited 不阻塞状态操作。
- **合并**：只允许当前文件内两条不同 claim；用户选择保留方。保留方文本/status/origin 不变，evidence 去重合并，premises 取并集并去除 keep/remove 自引用，其它条目的 premises/predecessor 中 removeId 重接为 keepId，重算 confidence，userEdited=true。对拟提交的整条演进链验环，成环返回 `conflict`，原链完全保留。
- 所有写操作进行中禁用重复提交；成功/失败均 Toast，不能先乐观显示成功再静默失败。

### 2.7.4 证据跳到原段

- 同书：调既有 `transcriptGetSession`，把结果载入 `viewSession`（**不得覆盖 `activeSession` / `sessionRef`**），打开右栏并切到转写台，写入一次性 focus 请求 `{segmentId, requestId}`；TranscriptPanel 用 `data-transcript-segment-id` 滚动居中并临时高亮。requestId 保证同一段连续点击也能重新定位，消费后清除。
- 录音中或 `analysisBusy` 时禁止证据跳转，Toast“录音/分析中无法查看旧段”；这只是额外保护，不能替代 activeSession/viewSession 拆分。
- 跨书全局证据：transcriptStore 保存一次性 `pendingEvidence {bookId,sessionId,segmentId,requestId,chapterKey?}`；App 通过 `onOpenBookAt(bookId, chapterIndex)` 复用 `loadFullBook + activateReadingBook` 打开来源章。换书 effect 不清除该 pending 请求，目标书挂载后消费并执行同书流程。
- 跳转失败：pending 与 focus 请求必须消费清除，Toast“来源转写已删除/来源书不存在”，不能留下每次切书都重试的脏状态。
- 证据点击时即比较保存版本与当前书。仍可打开保存的转写段。原文锚点只有重新核实后才可跳到句子，否则按章名/章键降级到章或提示正文已变化。章节名可辅助定位，重复章名时保留书级入口。
- 证据跳段只跳“用户说的原段”，若用户另点段内原文锚点，仍走现有 `onJumpToSentence`，两种定位语义不混淆。

## 2.8 失败降级、日志、开关与回滚

### 2.8.1 错误分类与可见性

| 类别 | 检测点 | 记忆侧动作 | 主分析与用户提示 |
|---|---|---|---|
| `disabled` | memoryEnabled=false | 不注入、不整合，不写文件 | 主分析原样，无 Toast |
| `engine_unavailable` | aux baseUrl/model 未配置或请求前失败 | 跳过本次整合，不重试、不回退 chat | 主产物保留；warn 日志 + Toast |
| `timeout/network/model_error` | collectStreamText 抛分类错误 | 本轮无写入；清空 fallbackModel，禁止第二模型整合 | 主产物保留；日志含分类/模型名 + Toast |
| `parse_error` | 根 JSON/actions 无效 | 整轮无写入 | 主产物保留；rawPreview ≤300 字日志 + Toast |
| `validation_dropped` | 幻觉 id、非法状态、quote 失败、RES kind 等 | 仅丢对应动作/字段，其它合法动作继续 | 逐项 warn 日志；全部丢弃时 memory=partial 并提示 |
| `storage_corrupt` | 当前版本 JSON/schema 损坏 | 隔离原文件后空记忆继续 | 不覆盖损坏字节；警告日志 + Toast |
| `future_version` | `schemaVersion > 当前版本` | 只读报错，不隔离、不写空文件 | 面板提示“记忆由更新版本写入”，主分析原样 |
| `storage_error` | 备份/rename/写入失败 | 当前文件事务失败，不伪装成功 | 主产物保留；ERROR 日志 + Toast |
| `partial_apply` | 书级/全局一成一败或部分动作丢弃 | 保留已成功文件，不自动重放失败方 | memory=partial，日志列成功/失败范围 + Toast |
| `book_memory_delete_failed` | 书删除成功但书级记忆清理失败 | 不回滚书删除，残留文件可人工清理 | 成功结果带 warning；WARN 日志 + Toast |
| `not_found/invalid_request` | IPC 用户操作 | 不写文件 | 操作面板 Toast，后台不反复重试 |

日志 source 统一 `TranscriptMemory`，context 包含 bookId/sessionId/actionIndex/targetId/errorCode/applied/dropped；不记录 API Key，不默认记录完整 claim 或完整模型响应，文本预览最长 80 字、解析响应预览最长 300 字。

底层 proxy↔direct 的既有传输降级保持不变；本设计的“不自动重试”指不重新跑整合遍，并额外清除 aux `fallbackModel`，避免换模型再次整合。主分析自己的局部重试/传输策略不改。

### 2.8.2 功能开关

- `settings.transcript.memoryEnabled` **默认 false**，由 SettingsService 默认值深合并，旧设置无需迁移；用户手动开启后才注入、整合和显示 Tab。
- 设置入口复用「模型 → 语音识别/朗读伴读」区域，不新增第 8 个设置页；开启区显示当前 `resolveEngine(settings,'aux')` 实际解析到的引擎名/模型，并明确“每次有效停录会额外调用一次该引擎；aux 为 auto 时跟随对话引擎，建议指定免费/低成本引擎”。
- `AsrSettingsPanel.saveRetention` 必须先展开 `...settings.transcript` 再写入音频字段，否则改音频保留会抹掉 `memoryEnabled`；补一条回归测试。
- 关闭：旧记忆不进入 prompt、停录后不发起整合、隐藏伴读记忆 Tab；主录音/ASR/分析完全保持现状。
- 开启/关闭均不删除 memory 目录，不写空文件；运行中的本次整合若在开关关闭前已发出请求，可让其自然结束，但不发起下一轮。

### 2.8.3 回滚

1. **运行时回滚**：关闭 memoryEnabled（默认即关闭）即恢复现有分析与 UI 路径，数据留待以后启用。
2. **数据回滚**：正常 `.bak` 是最近一个写前版本；损坏隔离文件包含原始坏字节。恢复前关闭应用，将当前文件另存，再把所选 `.bak` 恢复为原文件名，不能同时让两个文件竞争写队列。`future_version` 文件不得强行降级恢复，需先升级应用。
3. **完整退出本功能**：用户确认后删除 dataDir 下 `memory/` 即可，transcripts、书库、书签和主分析产物不受影响；本任务不自动替用户删除该目录。
4. **代码回滚**：新增模块与 IPC 均为可选依赖，主分析在 memory 依赖缺省时应走原路径；切片提交可按逆序回退，存储切片最后回退。

## 2.9 垂直切片清单（顺序即未来 commit 切分）

每片完成后当场定向验证并独立 commit；本 Design 阶段不执行这些实现或 commit。

| 顺序 | 切片与范围 | 独立验收出口 | 建议提交主题 |
|---|---|---|---|
| S1 | **可靠存储与领域类型**：MemoryFile/Claim/Evidence、逐文件整合记录、MemoryStore、原子写、健康恢复副本、Windows 路径身份、迁移预检、未来版本只读、清理与队列 | 临时目录验证恢复后连续写两次仍有健康副本、路径别名、目标冲突、两方向局部提交、并发和删除幂等 | `feat(transcript-memory): 增加可靠的双层记忆存储` |
| S2 | **整合执行内核**：quoteText、五动作解析与校验、连续段 quote、confidence、冲突 REV>CON>RES>DUP、premises、CASCADE、userEdited 文本冻结/状态可迁、用户编辑/合并/删除领域规则 | consolidation 测试覆盖五动作、连续段拼接、降级、幻觉 id、互斥、级联、userEdited 状态迁移、confidence；无需真实 aux | `feat(transcript-memory): 实现认知整合校验内核` |
| S3 | **停录三轮核心闭环**：memory-injection、主分析后一次 aux、后端开关、四种分析选项、逐文件结果和独立 `transcript:memoryResult` | 康德原句跨章三轮。第二轮 prompt 命中旧判断且生成 REV，第三轮 prompt 表达修正。A→B→A、部分失败重试、显式跳过及空记忆逐字一致 | `feat(transcript-memory): 接入停录记忆注入与整合` |
| S4 | **只读面板与证据链**：`transcript:memory:get` 三方契约、第三 Tab「伴读记忆」、书级/全局、状态/缺口/演进链、active/view session 拆分、同书及跨书跳段（App `onOpenBookAt`） | 真实 IPC 读到 S3 数据；状态与缺口正确；证据定位到具体 segment；录音中跳转被阻止；类型检查三方一致 | `feat(transcript-memory): 增加只读记忆面板与证据跳转` |
| S5 | **用户主权写操作**：其余 4 个 IPC、编辑/删除/状态/合并、ConfirmDialog、userEdited 文本冻结、删除重接 predecessor | 面板操作落盘并可重载；编辑后下轮整合只改状态不改文本；删除中间节点后演进链仍连通；合并重接引用；模型无物理删除而用户可删 | `feat(transcript-memory): 支持记忆编辑状态与合并` |
| S6 | **生命周期与发布前串联**：删书清理与去重、设置开关 UI、`AsrSettingsPanel` 回归、漂移和迁移预检接线、全量门禁与真实 Electron 三轮验收 | 删书仅清书级记忆且全局保留，迟到任务不复建。迁移冲突停止复制，改音频保留不丢开关。开发版真实路径 AC 全过，typecheck/lint/test/build 全绿 | `feat(transcript-memory): 完成删书联动与功能开关` |

切片依赖不得跳序：S2 不提前写主进程接线，S3 不做面板，S4 不偷带写 IPC，S5 不改删书，S6 只收尾不引入新需求。

## 2.10 测试计划与验收映射

### 2.10.1 自动化测试

**`tests/memoryStore.test.ts`**

- 书级/全局创建、schema/revision、非法 ID、`global`/`__global__` 拒绝、读改写回环。
- 第二次写产生普通 .bak，tmp 不残留；模拟写失败时旧文件仍可读。
- 损坏文件被 rename 为 `<file>.corrupt-<epochMs>-<shortUuid>.bak`（文件名无冒号），原坏字节一致，未立即创建空新文件，返回警告后可继续有效 mutation。
- `schemaVersion > 当前版本` 返回 `future_version`，不重命名、不覆盖、不写空文件；后续 mutation 被拒绝。
- 对 global 并发执行多次“读→追加→写”，最终 claim 数/revision 无丢失；前次 rejection 不阻断后次。
- 用户删除的引用清理、后继 predecessor 重接、合并去重/重接线、漂移只标 evidence；`deleteBookMemory` 在文件不存在时成功，重复调用幂等。

**`tests/consolidation.test.ts`**

- normalizeQuote 标点/大小写/空白；空 quote、reading 段、模糊相似、伪造 session/segment 均不能成为 user_stated；失败降级而非相信模型。
- quote 只能用 evidence 自己的 segmentIds；非连续多段不拼接；仅命中 correctedText 时 quoteSource='corrected'。
- EXP 字段程序重建；REV predecessor 正确且旧条目 superseded；CON retracted；RES resolved；DUP 只改 updatedAt。
- RES 对 understanding/stance 丢弃；目标不存在、终止状态丢弃；target 所在文件决定写入文件，global CON/DUP 不被误杀；REV scope 不一致丢弃。
- userEdited 目标文本不变，但 REV/CON/RES/DUP 可改状态；CASCADE 可把 userEdited 依赖项标 needs_review。
- 同目标 CON/REV/RES/DUP 混合验证 **REV > CON > RES > DUP** 与同 op 稳定取第一条。
- premises 幻觉/重复/跨文件剔除，合法前提保留；A 被 REV 后 B(active,premises=[A])→needs_review，RES 不级联、无递归、无物理删除。
- confidence 的同 session 同章去重、不同 session/章计组、D/I 公式与封顶；DUP 不提升。
- 根 JSON 无效整轮不写；actions=[] 合法；超过 12 个 actions 截断并记日志；未知字段不进入 MemoryFile。
- 同 `{sessionId, inputFingerprint}` 两侧已完成才跳过。覆盖 A→B→A、finding ID 变而业务字段相同、两种单侧失败、保存记录后重启再补缺失侧与显式重跑。

**`tests/memoryInjection.test.ts`**

- active 与 needs_review 注入，后者带待复核；三种终止状态排除。
- 本书优先、全局按需、当前章/未分章/文本相关、阈值边界、稳定排序；短 claim（bigram<6）不参与相关性；B 类最多 2 条。
- 12 条/4,000 字/单条 200 字预算，id/status 不被截断；text 含换行/控制字符时被折叠为单行。
- 无文件、无匹配、开关关闭时返回空块；消息对象与既有 prompt 字符串逐字一致。
- 查询只使用传入的本次 `segmentResults`，不读取 analyzed 旧 intent。

**`tests/transcriptMemoryIntegration.test.ts`**

- 用临时 dataDir 和可编程 callText stub 跑真实 TranscriptAnalysisService，使用 PRD 康德原句、不同章键。首轮 EXP。第二轮小结的实际 prompt 包含旧 ID，落盘确为 REV 并设 predecessor。第三轮被选中的后继带修正上下文。另测事实无关的回指可以不关联。
- 整合结果只发 `transcript:memoryResult`；aux 第二次调用抛 timeout/返回坏 JSON：saved.analysis.status 仍 done，summary/findings 可读，memory=failed 且有日志，主分析 busy/error 不被改动。
- `skip` 在小结改变时仍不发整合。`retry` 跳过主分析、只写未完成文件，指纹已变可见报错。`force` 才允许同键再处理已完成文件。
- 无旧记忆的第一轮主分析消息与现有基线完全一致；memoryEnabled=false（默认）时第二次 aux 不发生。
- 主分析取消/失败不触发整合；主分析局部 error 但 done 时只消费 saved session 中有效发现。
- 只有 findings 为空但存在 comment/question 段时仍会整合；两者都空才 skipped。

**`tests/memoryIpc.test.ts` 与面板测试**

- 5 个 `transcript:memory:*` 通道参数校验、not_found/invalid_transition/storage_error/future_version 映射，preload 方法名和 global.d.ts 签名一致由 typecheck 把关。
- 证据跳转走 active/view 分离：载入历史 session 不覆盖 `sessionRef`；录音中跳转被阻止。
- 面板分组/缺口聚合/演进链抽纯函数单测；面板本身用 SSR 断言关键属性。仓库无 jsdom/testing-library，证据点击链用真实 Electron 亲测，不假设交互测试框架。

### 2.10.2 PRD 验收标准映射

| PRD AC | 主要验证 |
|---|---|
| 1 claim 字段与 quote 降级 | consolidation + 三轮 integration |
| 2 损坏不覆盖、有 .bak、有提示；未来版本只读 | memoryStore + `transcript:memory:get`/后台 Toast 测试 |
| 3 三轮演进与无记忆一致，历史重跑和单侧重试 | integration + memoryInjection |
| 4 五动作与非法目标 | consolidation 全动作矩阵 |
| 5 CASCADE/删除权限/删除重接 | consolidation + memoryStore |
| 6 userEdited 文本冻结、状态可迁 | memoryIpc + 下一轮 consolidation |
| 7 面板/跳段/演进链/缺口 | 纯函数 + SSR 断言 + 真实 Electron 亲测 |
| 8 双层分流/全局串行 | memoryStore + integration |
| 9 整合失败降级/prompt 一致 | integration + memoryInjection |
| 10 全门禁 | 下述命令全绿 |

### 2.10.3 门禁与真实路径

定向命令：`npm run test:one -- tests/memoryStore.test.ts`、`npm run test:one -- tests/consolidation.test.ts`、`npm run test:one -- tests/memoryInjection.test.ts`、`npm run test:one -- tests/memoryIpc.test.ts`、`npm run test:one -- tests/transcriptMemoryIntegration.test.ts`。

最终依次执行 `npm run typecheck` → `npm run lint` → `npm test` → `npm run build`。在**开发版**用一本测试书做三轮真实停录，检查旧判断、跨章修正与第三轮引用修正，核对 JSON、prompt、Toast 和证据跳段。模拟 aux 不可用、坏文件、未来版本、迁移冲突、删书记忆清理失败和改音频保留。测试配置与数据仅使用开发版。

验收时逐条 AC 能指到具体实现与具体测试；不接受只渲染静态 claim、用 Mock 冒充真实模型成功或只测中间组件的假完成。DevTools console 不允许有未解释 error。

## 2.11 明确不做

- LLM Wiki 应用集成、书源导出、Wiki 检索读回、读者快照或双写；只保留 claim id/chapterKey 可供未来 Markdown 引用。
- embedding/向量索引、图数据库、独立知识图谱服务；claim 不做向量，相关性与整合均用 JSON + 确定性文本规则。
- 中医或其他学科专用字段、特化提示词和“答题技巧”框架。
- 自动定时整合、启动回填全库、跨书自动升华；只有停录/手动重新分析触发，且只读当前书+全局。
- Agent 自主改写、自我编辑或物理删除用户记忆；模型只能建议五动作，所有写操作由程序校验。
- 遗忘/衰减、分享、多用户、跨进程锁、多设备同步。
- 通用后台整合命令或独立 IPC。仅从停录、重新分析或该会话的部分失败反馈发起。
- `memory/.deleting/` 暂存、删书 token、启动崩溃恢复；删书改为成功后 best-effort 清理。
- 新重型依赖、新设置页、新图可视化库；不修改 nmem/atlas 的既有角色与数据。

## 2.12 已确认决议（2026-11-20）

1. **证据溯源字段**：认可。evidence 在 PRD 字段外增加程序填写的 `bookId/bookContentHash/possiblyStale`，并补 `chapterTitle` 快照与 `quoteSource`；模型输出不接受这些字段。
2. **同文件依赖边界**：认可首版简化。但 target 所在文件决定写入文件；REV 新旧 claim 必须同 scope，合法的 global CON/DUP 不得按“跨文件”误杀。
3. **默认开关与成本**：`memoryEnabled` **默认关闭**。开启页显示实际解析到的 aux 引擎，并明确“每次有效停录额外调用一次；aux=auto 时跟随对话引擎”。PRD 的“自动选最便宜档”描述一并修正。
4. **备份保留**：认可单份 `.bak`；损坏副本用 `corrupt-<epochMs>-<shortUuid>.bak`，每书最多 3 份。`schemaVersion > 当前版本` 只读报错，不隔离、不覆盖。
5. **origin 与人工背书**：认可 origin 不迁移，编辑后 `userEdited=true`。但 **userEdited 是文本冻结，不是整条冻结**：REV/CON/RES/DUP 可改状态，CASCADE 可标 needs_review，均不得改文本。

## 2.13 与转写台、LLM Wiki 的下一阶段

- S1/S2 可先做独立存储和领域验证。S3 真实停录接线以前，需要 [转写台设计 §15](../11-18-read-aloud-companion/design.md) 的 R1–R3 尾段收尾、历史独立查看及口述/书文出处在开发版通过。若没有真实入口，测试只算内核通过。
- 本期保留 `claimId`、原会话段 ID、书章键与正文版本等可验证标识。录音、转写、用户观点与 claim 的权威留在听伴。在独立 Wiki 中可先手工配置项目和模型，导入用户选定的已读章做试用。
- 后续联动先从手动按章导出和按需只读查询开始，用户确认选材，Wiki 引用校验后可回到书章，口述仍回听伴。后续的读者快照与可选分析参考单列，Wiki 结果不能直接改 claim。Wiki 的配置进度不阻塞本期任务。 [Wiki 联动方案](../../spec/wiki-companion-integration.md)
