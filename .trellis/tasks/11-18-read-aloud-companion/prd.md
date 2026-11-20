# 朗读伴读・转写台

## Goal

在听伴已有书内新增一条**口述输入通道**：用户对着电脑朗读已入库的书 + 夹带自己的评论/提问 → 分段准实时转写 → 停录后分析（分意图 / 锚定原文 GT / 校对 / 小结发现）→ 按需喂现有 agent 深挖。**目的是伴读/理解，不是成书。** ASR 引擎可插拔（镜像 TTS 范式，首版星辰、local 预留、留足后门）。入口挂 AI 阅读复用选章，右栏转写台。M2 需切片。

**决策真理源**：`docs/read-aloud-companion-baseline-2026-11-18.md`（§9 全部已定决策；本 prd 是其需求化，冲突以基线 §9 为准并回写）。

## 背景与定位

- 伴读非成书：书已数字化，转写服务于理解；原文 as ground truth。
- 朗读 = 给 agent 的**注意力标记**（内容本身不重要，原文才是 GT）；评论/提问 = **理解素材**（重要内容）。
- 人读得随意（略读/读错/故意漏读/夹评论），故**校对必然需要**；朗读段以原文 GT 为准，评论段无 GT 靠 aux+术语。
- 转写呈现 UX 北极星 = 飞书「两遍」（先出字→校对回填→呈现校对后文字）；星辰批量 API 下首版默认停录后校对，**留足后门**通向滚动/原生流式。

## Requirements

- **FR-1 入口与模式**：挂现有 AI 阅读界面，复用其选章作起始范畴；增量「书内第三形态」；听书能力保留不动。
- **FR-2 录音会话**：按钮 + 全局快捷键 toggle 开始/停止（复用 shortcuts.ts）；连续会话**切章不停录**；**开始后才听麦克风**；记录章节导航事件 + 时间戳。
- **FR-3 分段准实时转写**：MediaRecorder + AudioContext 能量 VAD 切段（首版倾向静音 ~800ms / 最长 ~30s，spike 调）→ ASR 批量出字 → 右栏转写台准实时显示生文本段。
- **FR-4 ASR 引擎可插拔**：镜像 TTS EngineManager 范式；`IASRAdapter` capabilities 驱动（`mode: batch|streaming` / twoPass / hotwords / dynamicCorrection / languages），接口容纳批量 `transcribe(audio)→{text}` + 流式会话（onPartial/onFinal）；`AsrEngineManager` + `asr-engines.json`；内置星辰 adapter（SiliconFlow `/v1/audio/transcriptions`，`TeleAI/TeleSpeechASR`）；自定义 openai 兼容/http；**local 类型预留（首版不实现 adapter）**；对称 IPC `asr:*`；`AsrSettingsPanel`「语音识别/转写引擎」挂模型页与朗读对称；一键部署/测试/探测复用。
- **FR-5 转写呈现层（段存储・核心后门）**：每段 `{ id, audioRef, timeRange, chapterRef, rawText, correctedText, status: draft|corrected|final, intent, anchor }`；**UI 永远渲染最新 correctedText**；任何校对遍（引擎原生/aux/GT/重转）只更新存储→自动回填；呈现与引擎/策略解耦。
- **FR-6 停录后分析**：① 分意图（朗读=标记 / 评论=内容，不确定归评论，不贴作者标签）② 朗读段锚定原文（**章靠导航时间戳确定性关联**，句靠 aux 文本对齐，400 句软批量滚动，跨章/前后跳读自然覆盖，对齐不上标「待锚定」不猜）③ 校对（朗读段以原文 GT 为准、锚定后直接用原文；评论段 aux+术语清理）④ 小结发现（aux 结构化生成）。校对策略 pluggable，首版默认停录后。
- **FR-7 音字对应双向**：点转写段 → `scrollToSentence` 跳原句居中；原文被读句 → 高亮作注意力标记。
- **FR-8 归宿与导出**：会话存 `transcripts/<bookId>/<sessionId>.json`（按书挂回，outlines/atlas 同范式：contentHash / 原子写+.bak / getDataDir）；发现锚原句复用 `sentenceIndex+chapterKey+quote`；**发现可一键「存为笔记」推 bookmarks**（复用书签页/导出/对话证据层 `<my-notes>` `[M1]`）；导出 Markdown 复用 `notesMarkdown.ts` 范式。
- **FR-9 音频保留**：默认保留（拒绝被动删除）；段级持久化 `transcripts/<bookId>/<sessionId>/audio/` 绑转写，**opus 压缩默认**（~0.2MB/min，可选 WAV 原始）；设置三档（默认保留/结束即删/仅留最近 N）；删除走 ConfirmDialog；存储护栏（容量上限+清理提示）。
- **FR-10 按需深挖**：发现「深挖」按钮预填发现+锚定原文进现有 agent 对话（复用 search_book/web_search/academic_search/nmem/retrieveGlobal）；护栏复用 `maxToolRounds` + token 预算；**半自动用户驱动跨轮**。
- **FR-11 沉浸与回应**：录制中可收起右栏让原文沉浸 + 最小录音指示；停录后展开分析；轻回应/不抢话/最小够用；记忆上次模式，默认轻回应。
- **FR-12 错误可见可恢复**：ASR/分析失败分类+保留原因+用户可见（Toast/logs.json），禁静默吞错；分层保存不覆盖原话；待锚定不猜；术语/方名/人名不自动纠正。

## 例子（用户故事）

用户在 AI 阅读选《伤寒论》某章 → 点录音（或快捷键）→ 对着电脑朗读条文，夹带「这条桂枝汤证和我之前理解的不一样的」→ 右栏准实时出字 → 点「下一章」继续读（**录制不停**）→ 主动停 → 分析：朗读段锚回原文条文（以原文为准），评论「桂枝汤证理解不一样」标为评论、锚到当时屏幕章 → 小结发现「用户对桂枝汤证有疑惑」→ 点发现「深挖」进 agent 对话对比各方观点 → 发现一键存为笔记，书签页可见、可导出 Markdown。

## Acceptance Criteria

- [ ] **AC-1 入口**：AI 阅读界面有转写台入口，复用当前选章作起始范畴；听书模式功能不受影响。
- [ ] **AC-2 录音**：按钮+全局快捷键可开始/停止；切章录制不中断；未开始时不听麦克风；章节导航时间戳被记录。
- [ ] **AC-3 转写**：朗读后右栏准实时显示文本段（停说后秒级，真机 spike 实测）；VAD 切段参数可配。
- [ ] **AC-4 引擎可插拔**：模型页有「语音识别/转写引擎」面板与朗读对称；内置星辰可用；可添加自定义 openai 兼容/http 引擎并测试连接；local 类型预留可见但首版不实现；capabilities 声明驱动 UI 提示。
- [ ] **AC-5 段存储回填**：段有 rawText/correctedText/status；校对后 UI 显示 correctedText；呈现与引擎解耦。
- [ ] **AC-6 分析**：停录后产出分意图（朗读/评论）+ 朗读段锚定原句（待锚定不猜）+ 校对（朗读以原文为准/评论 aux 清理）+ 小结发现；跨章/跳读段正确关联当时屏幕章。
- [ ] **AC-7 音字对应**：点转写段跳原句居中；原文被读句高亮。
- [ ] **AC-8 归宿**：会话按书存 transcripts/ 原子写+.bak；音频段级 opus 默认保留；发现可存为笔记进 bookmarks 并在书签页可见；导出 Markdown 成功。
- [ ] **AC-9 音频保留**：默认保留；设置三档生效；删除走 ConfirmDialog；存储护栏提示。
- [ ] **AC-10 深挖**：发现「深挖」预填进现有 agent 对话并能检索/回答；轮次/token 护栏生效；半自动跨轮。
- [ ] **AC-11 错误可见**：ASR/分析失败有分类+原因+Toast/日志，无静默吞错。
- [ ] **AC-12 门禁**：`npm run typecheck`/`lint`/`test`/`build` 绿；改 IPC 后 typecheck；IPC 三方契约一致（preload↔global.d.ts↔handler）。
- [ ] **AC-13 核心路径亲测**：从真实 AI 阅读入口走通 录→转→停录分析→锚定→小结→深挖→存笔记 全闭环（**开发版**）。

## 下一轮验收补充（2026-11-20）

- **R-AC1**：开发版同一本书切章继续录。最后一段 ASR 人为延迟时，停止一次即可等到尾段后自动分析，结果覆盖停前问题。收尾期间不会另起会话或重复分析。短噪声后仍能正确开始下一段。
- **R-AC2**：录音中发起换书、切听书、切正文版本或离开阅读，当前录音收尾并释放麦克风。迟到回填不串会话。一次取消或失败的重分析仍可看到上次成功结果。
- **R-AC3**：重开同书能打开上一场、回听指定段或查看音频已清理的提示，再返回原阅读位置。失败段在音频可用时能重转。
- **R-AC4**：发现的口述出处和书文出处分别可回查。没有精确书文句位的有效问题仍可存笔记或深挖。长会话尾部的问题进入小结，书文漂移时不误跳旧句。

## 不做项（首版脊柱边界）

- 不做真·逐字流式（星辰 batch 无流式）；滚动校对回填留后门，首版默认停录后。
- 不实现 local FunASR adapter（类型预留）；不做音频强制对齐（WhisperX/aeneas）。
- 不做误读/漏读/增读语义分类（校对以原文 GT 为准，差异分类作升级）。
- 不做自动多轮迭代研究（深挖半自动用户驱动）。
- 不做全合并 AI 阅读+听书（增量第三形态，听书保留）。
- 不做随声完整 IA / 意图六分类全量 / 回应预算三模式 / 三条上限 / 跨天边注 / 复习队列打卡成就排行榜。
- 不做导出成书（降级可选，伴读非成书）；首版允许导出 Markdown。
- 不做说话人分离 / 多引擎并行对照（留后门）。

## 影响范围

- **新增**：ASR 引擎子系统（adapter/manager/asr-engines.json/IPC `asr:*`/AsrSettingsPanel）；转写台 UI（右栏面板/录音控件/段列表/分析视图）；段存储+会话持久化（transcripts/）；录音+VAD（MediaRecorder/AudioContext）；停录分析遍（分意图/锚定/校对/小结，复用 aux）；深挖接线（复用 agent）。
- **改动**：`AiReaderView`（右栏 tab 转写台/对话、录音入口底部条/右栏、原文被读句高亮）；`ModelsSettingsPage`（挂 AsrSettingsPanel）；`shortcuts.ts`（录音快捷键）；`App.tsx`（模式/状态）；`preload`/`global.d.ts`（新 IPC 契约）。
- **复用不动**：听书 PlayerView/ProgressBar/ControlBar；ContentCards/scrollToSentence；bookmarkStore/notesMarkdown；ai-service/agent 工具；outlines/atlas 范式；library-storage 原子写。
- **模块**：渲染层 UI + 主进程 ASR/转写/分析服务 + IPC 契约 + 设置 + 数据落盘 → 跨多模块，**M2**。

## 风险与回滚

- **风险**：① ASR 子系统 ~10 IPC + 多模块工程量大 → M2 切片逐片验证。② 星辰无置信度/无热词/无流式 → 原文 GT 校对兜底、热词在校对层、流式留后门。③ 麦克风权限/隐私 → 开始后才听、显式 toggle、音频默认保留但可设结束即删。④ 分析 LLM 成本 → 400 句软批量 + maxToolRounds + token 预算 + aux 免费档。⑤ 锚定误判 → 待锚定不猜 + 手动改标兜底。⑥ 段/音频落盘 → 原子写+.bak+空数组保护+存储护栏。⑦ 双版本红线 → 只改仓库源码、开发版验证、日常版需用户明确要求才 package:daily。
- **回滚**：增量第三形态，转写台为新增面板/服务，不改听书与现有阅读核心路径；每切片独立 commit 可回退；新 IPC/设置/数据均新增，关闭转写台入口即回到现有 AI 阅读；transcripts/ 新增目录不影响现有书数据；ASR 配置独立 asr-engines.json 不影响 engines.json（TTS）。

## 约束红线（沿用基线 §7）

- 双版本：只改仓库源码绝不改 win-unpacked；源码改动默认只开发版生效，日常版需用户本轮明确要求才 package:daily；两版数据/配置/Key 互不搬运；测试性导入/删书/改配置只开发版；不靠窗口标题区分版本；报告改动写明生效范围。
- 密钥不入库（API Key 走设置存储）；不提交密钥/本机数据/out/dist/日志/缓存/*-main.zip。
- PUSH-GATE：git push/发布须用户本轮明确授权。
- 错误可见禁静默吞错；写盘原子写+备份；IPC 三方契约一致。
- brainstorming HARD-GATE：设计获批前不写代码；等级变动须用户本轮确认。
- 验证：typecheck/lint/test/build；改清洗/分句后必 npm test；改 IPC 后必 typecheck。

## 下一步

prd 用户确认 → `task.py start` → `design.md`（M2 架构/契约/数据模型/回滚/切片清单=commit 切分）→ 用户确认 → Build 逐切片。
