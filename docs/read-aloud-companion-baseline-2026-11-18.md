# 朗读伴读・转写台 前期基线

日期：2026-11-18
状态：**前期基线（已知事实 + 已定决策 + 待定点），不是获批设计。** 设计获批前不写代码（brainstorming HARD-GATE）。
配套：随声 PRD（`C:\Users\21886\DoubaoWork\chats\2026-11-18\new-chat-2\随声_需求文档_v0.1.md`，参考不全信）、`CONTEXT.md`（架构真理源）、`.trellis/spec/two-editions.md`（双版本）。

## 标签约定

- 【已核实】= 查过官方文档 / 源码 / grep，事实成立。
- 【已定】= 用户本轮明确拍板。
- 【已澄清】= 对话中纠正 / 重构后达成的共识理解。
- 【待定】= 我提议或研究顶出，**仍需用户拍板，不得自行定**。
- 【参照】= 开源 / 产品参照，存在与能力已核实，是否采用待定。

---

## 0. 一句话定位

在听伴已有书内，新增一条**口述输入通道**：用户对着电脑朗读已入库的书 + 夹带自己的评论 / 提问 → 分段准实时转写 → 区分朗读与评论 → 朗读段对齐原文校对、评论段锚定原文 → 停录自动小结发现 → 按需喂给现有 agent 深挖。**目的是伴读 / 理解，不是把书数字化（成书）。**

---

## 1. 已定决策（用户本轮明确）

1. 【已定】要做**转写台**，且要**实时转写**（后细化为分段准实时，见 3）。
2. 【已定】语音引擎用**硅基流动免费「星辰」**（= `TeleAI/TeleSpeechASR`）。
3. 【已定】实时形态 = **分段准实时**（MediaRecorder 连续录 + VAD 切段 + 批量上传，逐段出字；不是逐字流式）。
4. 【已定】首版边界 = **脊柱闭环**（最小可用闭环，不铺全量功能）。
5. 【已定】朗读对象 = **已上传听伴的书**；用户对着电脑读，无纸书。→ 转写不是成书，是伴读。
6. 【已定】发现时机 = **停录自动小结 + 按需深挖**（寻找方法 / 对比各方观点 / 搜集资料，可多次迭代）。
7. 【已定】转写内容性质 = **朗读原文 + 口述评论 / 提问，两者混合**（最难路径，需意图区分）。
8. 【已定】模式合并时**听书功能不能被取消**（可合并 / 新增形态，但听书能力保留）。
9. 【已定】**拒绝「音频会话结束即被动删除」**（用户质疑后推翻我原提议）。具体保留策略见 6.10。
10. 【已定・长期规矩】重要设计点必须及时问用户，不能自行胡乱定；本文件【待定】项均须用户拍板。

---

## 2. 已澄清的理解重构（对话共识）

- 【已澄清】**伴读非成书**：书已数字化，转写服务于理解，「导出成书」不再是终点（降级为可选）。
- 【已澄清】**原文 as ground truth**：朗读段可对齐原文做校对，中医同音字 / 术语误识风险大幅消解；评论段**不可**强行对齐原文。
- 【已澄清】**意图区分是新核心难点**（随声 FR-05）：必须分「朗读原文 / 自己的评论 / 提问」，不确定时归「用户在想」，不贴作者标签，不把朗读当用户观点反驳。
- 【已澄清】**锚定回归核心**：因为屏幕已有原文，转写必须绑回书名 / 章节 / 段落 / 原句；绑不上标「待锚定」，不猜最近一段。
- 【已澄清】**模式归属 = 书内第三形态**（朗读伴读），不是无书独立页；可增量加模式，不必一上来全合并 AI 阅读 + 听书。
- 【已澄清】**被动选取重定义**：不是实时在转写上打标记（屏幕已有原文、朗读余光看不到、会 clutter），而是**停录后小结里的发现**。
- 【已澄清】**自动化映射到现有机器**：自动小结 = aux 结构化生成（大纲 / 章节名范式）；深挖 = 把发现喂给**现有 agent**（不新造研究管线）；迭代 = 现有追问 / 重新生成 / 版本回看；半自动（用户驱动跨轮）。

---

## 3. 已核实技术事实

### 3.1 硅基流动 ASR API（官方文档核实）

- 端点：`POST https://api.siliconflow.cn/v1/audio/transcriptions`。
- 入参：multipart `file`（≤1 小时 / ≤50MB）+ `model`（枚举 `FunAudioLLM/SenseVoiceSmall` | `TeleAI/TeleSpeechASR`）。
- 返回：`{ text }`。
- **无流式、无热词、无 language / prompt 参数**。
- 错误码：400（code 20012）/ 401 / 403 / 404 / 429（TPM 限）/ 503（code 50505 过载）/ 504；trace 头 `X-Trace-Id` / `x-siliconcloud-trace-id`。
- 星辰 = `TeleAI/TeleSpeechASR`（电信星辰超多方言语音识别大模型），免费档；`SenseVoiceSmall` 也免费。

### 3.2 Electron 语音能力

- 【已核实】`MediaRecorder` / `getUserMedia` 可用。
- 【已核实】**无内置语音识别**（`webkitSpeechRecognition` 不可用）→ 必须走外部 ASR。
- 【已核实】听伴源码现无 `whisper / SpeechRecognition / getUserMedia / MediaRecorder`（grep）→ 语音输入是绿地。

### 3.3 听伴可复用资产（CONTEXT.md + 源码核实）

- aux 引擎：`taskAssignment.aux` / `resolveEngine(settings,'aux')`（大纲 / AI 章节名 / 追问 / 标题精修在用）→ 自动小结 / 意图判断可复用。
- 外部校对通道：`proofreadHandlers.ts` / `stripProofreadMarkup` / `diffSentenceStats` / `mapChaptersToNewSentences` / `EditRecord.type='external'` 备份 → 二次校对可复用。
- 入库流水线：`splitSentences` / `buildChaptersByMode` / structure / `contentHash`（SHA-256 前 16）/ library-storage 原子写 + `.bak` → 转写 / 小结落盘范式。
- agent 工具：`search_book` / `web_search` / `academic_search` / `nmem` / `maxToolRounds` / 全书全库对话 / `retrieveGlobal` RRF → 深挖直接复用。
- UI 范式：`React.lazy`、SideNav Tab（`currentView`）、`ConfirmDialog`、`shortcuts.ts` + `ShortcutHelpDialog`、沉浸模式、ContentCards JS 虚拟列表 + zoom 测量、语义色 token / 太古蓝 `#4F6EF7`。
- 数据层：readerMode 共享；AI 阅读播放控件 `AiPlaybackCapsule`；听书模式才显示完整 ProgressBar + ControlBar。

### 3.4 引擎约束推论

- 【已核实推论】星辰 API **不返回置信度分数** → 随声「低置信度逐词标存疑」在此引擎**不可行**；改由**校对 diff** 承载改动可见性（原则不变，手段替换）。
- 【已核实推论】热词进不了 ASR 层（无参数）→ 术语缓解只能在**校对层**；更强解是**原文 as GT 对齐**（朗读段）。
- 【已核实推论】真・逐字流式此 API 做不到 → 分段准实时是诚实形态；要真流式需换本地（sherpa-onnx / FunASR）或阿里 / 讯飞实时 ASR。

---

## 4. 随声 PRD 筛选基线【待定・需 ratify】

> 以下是我按「前期 + 脊柱闭环」提的取舍，方向与已定决策一致，但**逐条尚未由用户正式批准**，列为待定基线。

吸收（原则层）：
- 原始转写与清洗**分层保存，不覆盖原话**（FR-04）。
- ASR 不确定规则：低置信度不静默改写、术语 / 方名 / 人名不自动纠正、**优先匹配原文不重写原文**、待锚定不猜。
- 意图区分原则（朗读 ≠ 用户观点，FR-05）。
- 轻回应 / 不抢话 / 最小够用；错误可见、可恢复、可撤回。

筛除（前期不做，听伴已有更强底座或超出脊柱）：
- 完整 IA（阅读台 / 书库 / 摘记三类）——听伴已有书架 / 阅读 / 选区引用。
- 意图六分类全量——首版简化（见 6.1）。
- 回应预算三模式（只陪读 / 轻回应 / 可讨论）全量。
- 三条上限、跨天边注。
- 复习队列 / 打卡 / 成就 / 排行榜（随声 P2，明确不做）。

纠正（不照搬）：
- 随声「音频默认不长期保存」→ **不听伴适用**：朗读音频是书的源（重转 / 回听 / 可回源），隐私敏感度低（公开书），改为默认保留倾向（见 6.10）。

---

## 5. 开源参照映射【参照・采用待定】

> 结论：**没有现成「书内朗读 → 转写 → 锚定原文 → 伴读发现」整机**；每个支柱有成熟参照可拼装。

支柱 1 转写引擎（ASR + VAD + 热词 + 流式）：
- **FunASR**（modelscope/FunASR，代码 MIT / 模型权重单独许可）：ASR + FSMN-VAD + ct-punc 标点 + cam++ 说话人 + **热词 SeACo-Paraformer** + 流式 paraformer-zh-streaming（2pass / WebSocket 浏览器示例）+ OpenAI 兼容服务 + **SenseVoiceSmall 开源本体**。补星辰云 API「无热词 / 无流式」缺口。坑：Python sidecar / 本地服务，首版工程量大。
- **RealtimeSTT**（KoljaB，MIT，~9.8k★）：WebRTC + Silero 双 VAD 端点检测 + faster-whisper + 唤醒词。借「自然停顿分段 / 不抢话」端点思路。
- whisper_streaming(UFAL) / WhisperLiveKit / WhisperLive：Local Agreement 边说边出字（~3.3s），真流式升级参照。

支柱 2 朗读原文对齐 / 锚定：
- **WhisperX**（m-bain/whisperX，BSD 系以仓库为准）：faster-whisper + wav2vec2 CTC 词级强制对齐，有中文模型；**可把已知原文 GT 喂入对齐到音频**。最贴切「朗读段对齐原文」参照。坑：Python + 模型，sidecar；夹杂评论 / 噪声需实测。
- **aeneas**（readbeyond/aeneas，AGPL）：DTW + MFCC 已知文本 ↔ 音频，38 语含中文。坑：eSpeak 合成参考音频，中文质量一般；AGPL 打包注意；为干净朗读设计。
- syncabook / Storyteller / ReadAlong Studio：有声书 ↔ 电子书对齐 → 跟读高亮产品形态参照（假设干净音频，我们更难）。
- 备选：MMS_FA / torchaudio.forced_align、whisper-timestamped（DTW，AGPL）、MFA（音素级）。
- **关键提示**：锚定两条路——(a) 音频 ↔ 原文强制对齐（准但重，sidecar）；(b) **转写文本 ↔ 原文文本模糊匹配**（轻，纯 JS，复用听伴分句 / 相似度）。(b) 更契合首版。→ 见 6.3。

支柱 3 误读 / 卡壳检测：
- **Azure Pronunciation Assessment**（闭源，借框架不接入）：`EnableMiscue` = Omission 漏读 / Insertion 增读 / Substitution 误读 + reference-text 朗读评测。taxonomy 直接可借作「被动选取」信号源。
- Qwen3-ASR 教育评测 / 专利 CN105845134A：印证「ASR + 原文对齐 + 规则差异分类」可行，无需专用发音引擎。
- 百词斩跟读模式（商业）：播原句 → 留白 → 跟读 → 波形 + 评分，UX 参照。

支柱 4 录 → 实时转写 → 自动小结产品形态：
- **Meetily**（MIT，Tauri + Rust + Next.js）：本地实时转写 + 说话人分离 + Ollama 自动纪要 / 待办，ASR → summarization → action extraction 三层可换引擎 = 我们「转写 → 小结 → 发现」直参照。坑：会议域非书内朗读。
- Vexa（会议实时转写 API）/ Whishper / Scriberr（自托管转写 UI）/ OpenWhispr（听写 local/cloud/BYOK + MCP）/ 说点啥 BiBiKeyboard（硅基流动 ASR + LLM 后处理）/ Speaker・TovoType（macOS 语音输入 + 本地词库 + 润色，个人词库 = 后处理层热词等价）。

支柱 5 同类阅读器（非 ASR，仅 UX 对照）：
- Readest（AGPL，Tauri）：EPUB/PDF + TTS + 高亮笔记 + 分屏 + 云同步，无口述转写伴读。
- Read Along（Obsidian 插件）/ Voicepaper：TTS 逐句 + 读到哪句高亮哪句（方向相反：应用读 vs 用户读）。
- **伴读书童 ReadBuddy**（硅基流动案例，开源扩展）：**更正**——是外语学习 / 沉浸式翻译 / 划词 / FSRS 复习扩展，用免费**翻译**模型，**不是朗读转写伴读**；仅 BYOK + 免费公益集成模式可参照，其复习队列是我们明确不做的。

落地判断（映射听伴资产）：
- 转写首版走星辰云端批量（复用 api-adapters）；FunASR 作「要热词 / 真流式 / 离线」升级备选。
- VAD 首版渲染层 AudioContext 能量 VAD（无新依赖），借 RealtimeSTT/FSMN-VAD 阈值思路调参。
- 锚定 / 校对首版走轻量文本匹配（纯 JS，复用分句）；WhisperX/aeneas 作精度升级参照。
- 误读信号借 Azure 漏 / 增 / 误 taxonomy，用转写与原文差异实现。
- 小结 + 发现复用 aux + agent（Meetily 三层形状），不新造管线。

---

## 6. 待定设计点（需用户拍板，不自行定）

> **2026-11-18 续：①③⑤（入口）⑨（骨架）⑪ 已收敛，见 §9。下列对应项以 §9 为准。**

1. **意图区分手段**：~~显式切换 vs 相似度自动判 vs aux vs 不确定归评论~~ → **已定，见 §9.1**（不实时区分，停录后分析喂 aux/agent）。
2. **校对分流**：朗读段对齐原文 vs 评论段 LLM + 术语表，两条管线如何分。
3. **锚定路线**：~~轻量文本匹配 vs 音频强制对齐~~ → **已定，见 §9.3**（停录后 LLM 文本对齐；章靠导航时间戳确定性关联，句靠 aux 对齐；不用音频强制对齐）。
4. **原文与转写同屏布局**：原文视觉中心 + 转写侧栏？双栏对照？专注模式如何留最小开口入口。
5. **模式归属与合并关系**：入口已定（见 §9.5，挂现有 AI 阅读、复用选章、增量第三形态、听书保留）；「全合并 AI 阅读+听书」与否仍待定。
6. **转写 / 小结 / 发现归宿**：会话留存 + 挂回书 + 深挖进对话；导出成书降级可选；导出 Markdown（随声待确认 7，首版应允许）。
7. **小结发现锚定到原句**：发现如何绑回段落 / 原句，可回源。
8. **深挖接线与成本护栏**：喂给现有 agent 的入口、轮次 / token 护栏、半自动跨轮。
9. **首版脊柱闭环具体环节重确认**：骨架已定（见 §9.9）；「停录分析这一刀含哪些环节（校对 diff 是否进首版）」仍待 ratify。
10. **音频保留策略**：已拒绝被动删除；待定 = 默认保留 + 段级持久化绑转写（`transcripts/{id}/audio/`）+ 显式 ConfirmDialog 删除 + 设置保留开关（默认保留 / 结束即删 / 仅留最近 N）+ 存储护栏（WAV~2MB/min，opus~1/10）。
11. **ASR 引擎首版**：**已定云端星辰**（§1.2 已定引擎；见 §9.11），FunASR 作热词/真流式/离线升级备选。
12. **随声筛选清单 ratify**：第 4 节吸收 / 筛除 / 纠正逐条批准。
13. **分段 VAD 参数**：静音阈值（~800ms？）/ 最长段（~30s？）待 spike 实测。
14. **转写延迟目标**：停说后出字延迟，待真机实测后定。
15. **开口方式**：按键说话 vs 短唤醒词（随声待确认 2，倾向按键，隐私 / 误触可控）。
16. **默认回应模式记忆**：是否记忆上次模式（随声待确认 1）。
17. **风险分级确认**：提议 **M2**（>4 IPC / 多模块需切片），等级变动须用户本轮确认。

---

## 7. 强制约束与红线（长期有效，不可违反）

双版本（`.trellis/spec/two-editions.md` 为真理源）：
- 代码只改仓库源码，**绝不改 `win-unpacked\` 打包文件**。
- 源码改动默认**只对开发版生效**；日常版需用户**本轮明确要求**才 `npm run package:daily`。
- 两版数据 / 配置 / Key **互不搬运**（`sync:dev-data` 已停用）。
- 测试性导入 / 删书 / 改配置**只在开发版**。
- 不得靠窗口标题区分版本（两版都显示「听伴」）。
- 报告改动**必须写明生效范围**，不得把「开发版正常」说成「日常版已更新」。

工程门禁：
- 密钥不入库（API Key 走设置存储，不入 Git）；不提交密钥 / 本机数据 / `out/` / `dist/` / 日志 / 缓存 / `*-main.zip`。
- **PUSH-GATE**：任何 `git push` / 发布须用户本轮明确授权。
- 错误可见，禁止静默吞错（`except: return []` / `.catch(()=>[])`）；写盘原子写 + 备份；IPC 三方契约一致（preload ↔ global.d.ts ↔ handler）。
- 等级变动须用户本轮确认；brainstorming HARD-GATE：设计获批前不写代码 / 不实现。
- 验证命令：`npm run typecheck` / `npm run lint` / `npm test` / `npm run build`；改清洗 / 分句后必须 `npm test`，改 IPC 后必须 `npm run typecheck`。

---

## 8. 下一步

1. 用户就第 6 节【待定】项拍板（优先 1/3/5/9/11，它们决定架构骨架）。
2. 待定收敛后 → 走 Trellis Open：`task.py create` → 写 `prd.md`（需求 / 例子 / 验收 / 不做项 / 影响范围 / 风险回滚）→ 用户确认 → `task.py start`。
3. M2 → 写 `design.md`（架构 / 契约 / 数据模型 / 回滚 / 切片清单 = commit 切分）→ 用户确认后才进 Build。
4. 本基线随决策更新；归档时按触发条件同步 `CONTEXT.md`。

---

## 9. 本轮拍板进展（2026-11-18 续，覆盖 §6 对应项）

### 9.1 意图区分【已定】
- **转写阶段不做实时意图区分/锚定同步**。录音时只 VAD 切段 → 星辰出字，转写流是「生」文本段，不实时贴朗读/评论标签、不实时对齐原文。
- **区分朗读/评论 + 锚定，挪到停录后分析阶段**，把转写喂给 aux/agent 做（批量，非逐段实时）。
- 不确定归评论/「用户在想」，不贴作者标签，不把朗读当用户观点反驳（沿用 §2）。

### 9.3 锚定路线【已定】
- **停录后「转写文本 ↔ 原文文本」LLM 辅助对齐**；不用音频强制对齐（WhisperX/aeneas 重、sidecar，仅作精度升级参照）。
- **章 = 确定性关联**：录制期间记录「章节导航事件 + 时间戳」（AI 阅读本就知道当前章）；每段转写带 VAD 时间戳；分析时按段的时间窗取「当时屏幕上的那一章」原文做对齐窗口。→ 跨章、向前/向后跳读自然覆盖，不猜方向。
- **句 = aux/agent 在该章原文内文本对齐**；对齐不上标「待锚定」，不猜最近一段。
- **400 句 = 单批对齐软批量上限，不是「可读范围」硬上限**；超了滚动分批，总成本随实际朗读长度线性。
- 评论段不推进对齐游标，就地锚到「当时屏幕章」上下文或标待锚定，不强行对齐原文。
- 【提议机制・待 design 确认】导航时间戳关联的具体数据结构与段-章映射边界（段跨越切章时刻的处理）。

### 9.5 入口与模式归属【入口已定】
- **入口挂在现有 AI 阅读界面，复用其已有的选章**：AI 阅读先选章，那个章 = 朗读伴读起始范畴。零新选章 UI，直接配合当前 AI 阅读。
- **增量「书内第三形态」**（朗读伴读口述通道），听书能力保留不动（§1.8 红线）。
- 「是否全合并 AI 阅读+听书」仍待定（§6.5）。

### 9.9 脊柱闭环骨架【已定，环节待 ratify】
- 闭环变形为：`录（连续，切章不停录）→ 转（生文本，分段准实时）→ 停录 → 分析（分意图 + 锚定 + 校对 + 小结发现）→ 按需深挖（喂现有 agent，半自动跨轮）`。
- **实时部分极薄，智能全在停录后那一刀**；与「被动选取 = 停录后小结发现」一致，读时屏幕 = 原文 + 最小生转写，无实时标签 clutter。
- 待 ratify：停录「分析」这一刀首版含哪些环节（尤其**校对 diff / 误读漏读检测是否进首版**——用户最初意图含「二次校对」）。

### 9.11 ASR 引擎首版【已定】
- **云端星辰**（`TeleAI/TeleSpeechASR`，免费，§1.2）。复用 api-adapters 批量上传。
- FunASR（热词 + 真流式 + 离线，Python sidecar）作升级备选，首版不做。

### 9.13 ASR 引擎可插拔 + 设置栏【已定】
- 【已定・用户要求】ASR 引擎**可插拔、设置选择栏提前设计、支持本地/其他模型调换**；首版仍星辰。
- 【已定・首版范围】**完整镜像现有 TTS 引擎范式，local 预留**（已核实 TTS 范式成熟）：`ITTSAdapter`/`EngineManager`/`engines.json`(getDataDir)/内置+自定义 CRUD/测试/一键部署(curl·Python·JSON)/导出/URL 探测/`type` 含 `local`；IPC `tts:*`；`TtsSettingsPanel`。
  - ASR 对称件：`IASRAdapter`（`transcribe(audio)→{text}` + `testConnection` + **capabilities 声明**：热词/流式/语言，因星辰无热词无流式、FunASR 有，UI 按能力提示）；`AsrEngineManager` + `asr-engines.json`；内置星辰 adapter（SiliconFlow `/v1/audio/transcriptions`）+ 自定义(openai 兼容/http) + `local` 类型预留（**首版不实现 local adapter**，FunASR sidecar 升级）；对称 IPC `asr:*`；**`AsrSettingsPanel`「语音识别/转写引擎」挂模型页，与「朗读引擎」并列**（模型页 = LLM 对话/辅助 + TTS 朗读输出 + ASR 语音输入）。
  - 首版只星辰一个内置引擎可用，但接口/管理器/设置面板/自定义/local 预留全在 → 后续换本地或别的云 = 加 adapter + 配置。
- 影响：ASR 引擎子系统本身 ~10 IPC + 多模块 → 强化 §6.17 的 M2 分级。

### 9.12 仍待定（已由 §9.19 批量收敛）
②校对分流细节 ④原文与转写同屏布局 ⑥转写/小结/发现归宿 + Markdown 导出 ⑦发现锚回原句 ⑧深挖接线与成本护栏 ⑩音频保留策略 ⑫随声筛选 ratify ⑬VAD 参数 spike ⑭延迟真机实测 ⑮开口方式（按键 vs 唤醒词）⑯默认模式记忆 ⑰风险分级 M2 确认。

### 9.14 转写呈现 UX 北极星 = 飞书「两遍」【已核实参照，校对时机待定】
- 【已核实】用户理想 UX = 飞书妙记：初版 ASR 先出字（可能错）→ 稍后/句尾回头校对前段 → 回填修正 → **呈现校对后的文字**。飞书自研 ASR（Seed-ASR）内部闭源，但同形态在 **FunASR 开源 2pass** 有精确文档：
  - online 流式：FSMN-VAD 每 ~600ms 端点检测 → Paraformer-online 边听边出字 → 立即上屏（初稿）。
  - offline 句尾纠错：VAD 尾点触发 → Paraformer-offline 整句重识别 + CT-Transformer 标点 + ITN → 修正回填实时流（`2pass-online` 初稿 / `2pass-offline` 终稿）。
  - 飞书另有热词/术语库、实时编辑修正、会后智能纪要。来源：funasr.com/quickstart、FunASR 2pass 部署文档、飞书妙记百科/官网。
- 【已核实约束】**星辰是批量 API（上传段→{text}），无流式无 2pass** → 做不到 FunASR 600ms 流式初稿+句尾 offline 回填。但分段准实时下，**星辰每段输出本身已是「整段离线识别」质量**（非流式草稿），录制中文字已较准。
- 【提议映射】我们的「两遍」= ① VAD 段→星辰→准实时出字 ② 校对回填（aux + 原文 GT + 术语）修 ASR 错/对齐原文。**原文 GT 终校必须在停录后**（锚定在停录后）。
- 【待定・校对回填时机】(A) 停录后一次性校对回填（脊柱省成本，录制中看星辰初稿）vs (B) 录制中滚动 aux 校对前段 + 停录后 GT 终校（最贴飞书，但每段 aux LLM 成本/延迟，超脊柱）。本地 FunASR 真 2pass = 升级（local 预留，首版不做）。
  - **2026-11-18 续：用户未认真看选项即选 A，随后收回重议；指示「留足后门」。→ 时机改为可插拔策略，不 hardwire；首版默认 A（脊柱），后门通向 B/原生流式。见 §9.15。**
- 【已定・前提】校对必然需要（用户明确）：因人读得随意（略读/读错/故意漏读/夹评论），转写与原文必然有出入；原文 GT 是朗读段校对的强武器（飞书无 GT，我们有）；评论段无 GT，靠 aux + 术语清理。

### 9.15 留足后门：可插拔架构 + 流式模型行情 + 星辰假装方案【已定方向】
- 【已定・用户指示】**「留足后门」**：引擎/校对策略/实时形态/呈现层全部可插拔，换流式模型或改校对时机 = 加 adapter + 配置，不重构。
- 【已核实・星辰批量也能「假装」飞书式滚动回填】三法（首版可选其一或不做，留后门）：
  1. 短段快出 + 长窗重转：VAD 短段(~2-5s)→星辰快出字；攒长窗整窗重转(上下文更全→更准)→回填覆盖前段。星辰免费，成本=调用次数/TPM。**需 spike 验证长窗更准**。
  2. aux 滚动校对：星辰段→aux 上下文/术语修前段→回填。成本=aux token(可指免费档)。
  3. 原文 GT 滚动匹配：纯 JS 模糊匹配当前章原文修同音错→回填。零 LLM 成本，只修朗读段。
- 【已核实・云端真流式 2pass 行情（无 sidecar，便宜，可换）】来源：阿里百炼/火山引擎/讯飞官方文档与定价页（2026 口径，签前以官网为准）：
  - **火山豆包流式 Seed-ASR 2.0**：双向流式 WebSocket，**边说边逐字出+随语义持续修正**（=飞书同源，字节自家），热词，延迟 150-250ms，**~1 元/小时**(资源包 0.9)，新客免费额度。**最贴用户飞书理想**。
  - **阿里百炼 paraformer-realtime-v2 / fun-asr-realtime**：流式 WebSocket，句尾纠错+**即时纠错词表**，热词，中文+方言，~0.29–0.86 元/小时，新用户每月送 10 小时(36000s)，RPM 1200。
  - **讯飞实时语音听写(流式版)**：WebSocket，**动态修正(免费开放,仅中文)**=追加或替换前文、小颗粒回填，热词，免费包个人 1 万次/企业 10 万次(3 月)，套餐 ~4.9-9.9 元/小时。
  - 阶跃 step-2.5-asr(流式 SSE)、ElevenLabs Scribe v2 Realtime(~150ms,多语) 亦可选；本地 FunASR 2pass(免费,sidecar)已 local 预留。
- 【已定・后门清单（架构扩展点）】
  1. **引擎适配器 capabilities 驱动**：`IASRAdapter` 声明 `{ mode: batch|streaming, twoPass, dynamicCorrection, hotwords, languages }`；接口容纳批量 `transcribe(audio)→{text}` + 流式会话(`onPartial/onFinal`)。转写台读 capabilities 决定行为，换流式引擎自动启用原生滚动修正。
  2. **转写呈现层 = 段存储（核心后门）**：每段 `{ id, audioRef, timeRange, chapterRef, rawText, correctedText, status: draft|corrected|final, intent, anchor }`；**UI 永远渲染 correctedText(最新)**，任何校对遍(引擎原生/aux/GT/重转)只更新存储→自动回填。呈现与引擎/策略解耦。
  3. **校对策略可插拔**：`stop-batch / rolling-aux / rolling-reASR / engine-native / GT-align`，不 hardwire 时机；首版默认 stop-batch，后门通向 rolling/native。
  4. **原文 GT 校对独立成遍**：引擎无关，停录后或滚动皆可挂。
  5. **引擎配置容纳 batch HTTP(星辰) + streaming WebSocket(阿里/火山/讯飞) + local(FunASR 预留)**；设置面板镜像 TTS + 显示 capabilities。
  6. VAD/分段参数、意图区分/锚定/小结分析遍，各自可配可换。
- 【首版打底不变】星辰 batch + 停录后校对 + GT 对齐 + 分意图/锚定/小结（脊柱）；每层留后门。用户后续研究流式模型，成本/效果合适则换 adapter+配置切真·飞书式滚动修正，不重构。

### 9.16 ④同屏布局【已定】
- 【已定】**方案1·右栏转写台**：复用现有右栏槽位（`AiChatPanel` 所在），转写台与 AI 对话 **tab 切换**；原文中心不变；录音入口放**底部条/右栏内**（顶栏已 8 按钮挤，不塞）；录制中可收起右栏让原文沉浸 + 最小录音指示，停录后展开看分析。发现与对话深挖天然相邻。
- 【已核实・现有 AI 阅读结构】`AiReaderContent` 三栏：左 `ChapterOutlinePanel`(默认收起)+`ChapterEntitiesPanel`(默认展开) / 中 `reader-stage` 正文舞台(`ContentCards` 按句渲染，`data-sentence-index`，毛玻璃+fontSize 缩放) / 右 `AiChatPanel`(顶栏开关，默认关、懒挂载，宽度可调)。顶栏右 8 按钮(全书大纲/AI 章节名/版本/重选范围/搜索/AI 对话 + 播放 capsule + 书名)。沉浸 `immersive` 隐藏左/右/底部条。底部条 = 上下章导航 + `ScaleSlider` 缩放 + 字数。来源：`src/components/reader/AiReaderView.tsx`。
- 【已核实・可复用锚定基建】`scrollToSentence`(点句居中定位)、选区存笔记 `saveSelectionNote`(句锚+章锚)、`sentenceRange` 预选范围、`activeChapter` 由 `currentSentenceIndex` 派生、`chapterKey` 同源。
- 【音字对应双向】点转写段 → `scrollToSentence` 跳原句；原文被读句 → 高亮作注意力标记。复用现有基建，不新造。

### 9.17 ⑮开口方式【已定】
- 【已定】**按钮 + 全局快捷键 toggle**（复用 `shortcuts.ts` + `ShortcutHelpDialog`）。右栏/底部录音按钮点击开始/停止 + 可配全局快捷键。**连续会话**（开始 → 跨章读 → 主动停，切章不停录），非 hold-to-talk。**开始后才听麦克风**（隐私可控、误触低）。沉浸时快捷键不用摸鼠标。
- 纠正：原 §6.15「按键说话 vs 唤醒词」framing 不贴切——连续朗读非短听写，是 toggle 触发非按住说话。

### 9.18 ⑥归宿+导出 / ⑦发现锚原句【已定】
- 【已定】**混合**：会话独立存 `transcripts/<bookId>/<sessionId>.json`（段存储 + 导航时间戳 + 小结 + 发现 + status），按书挂回，与 outlines/atlas 同级同范式（contentHash / 原子写+.bak / getDataDir）。**发现可一键「存为笔记」推进 bookmarks**（复用书签页 / 导出 Markdown / 对话证据层 `<my-notes>` `[M1]`）。
- 【已定】音频 `transcripts/<bookId>/<sessionId>/audio/` 段级持久化绑转写（⑩默认保留倾向）。
- 【已定】⑦发现锚原句复用 `sentenceIndex + chapterKey + quote` 锚点（bookmark 范式，句子索引漂移可按内容找回）。
- 【已定】导出 Markdown 复用 `notesMarkdown.ts` 范式（首版允许；导出成书降级可选，伴读非成书）。
- 【已定】深挖喂现有 agent 对话（`ai-history.json`），发现作证据层（⑧护栏待定）。
- 【已核实・落盘范式】按书 json：`outlines/<bookId>.json`、`atlas/<bookId>.json`；`bookmarks.json` 笔记(addNote 幂等/回滚)；`notesMarkdown.ts` 导出；`ai-history.json` 对话；原子写 tmp+rename + `.bak` + 空数组覆盖保护；`getDataDir()` 统一；临时书不落盘(进程内存)。来源：CONTEXT.md:219/257、fileHandlers.ts、bookmarkHandlers.ts。

### 9.19 剩余待定点批量收敛【已定・用户授权「按推荐走」2026-11-18】
用户明示剩余点无重要分歧，授权按推荐定。以下为透明列出供复核：
- **⑩音频保留【已定】** 默认保留（拒绝被动删除 §1.9）；段级持久化 `transcripts/<bookId>/<sessionId>/audio/` 绑转写；**opus 压缩默认**（~0.2MB/min，约 WAV 1/10，够回听/可回源，原文 GT 校对兜底重转质量），可选 WAV 原始；设置保留开关三档（默认保留 / 结束即删 / 仅留最近 N）；删除走 ConfirmDialog；存储护栏（容量上限 + 清理提示）。
- **⑧深挖护栏【已定】** 发现「深挖」按钮 → 预填发现 + 锚定原文进现有 agent 对话（复用 search_book/web_search/academic_search/nmem/retrieveGlobal）；护栏复用 `maxToolRounds` + token 预算（参照推荐追问成本下调范式）；**半自动用户驱动跨轮**，首版不做自动多轮迭代研究。
- **②校对分流【已定】** 朗读段以原文 GT 为准（锚定后直接用原文，转写丢弃）；评论段 aux LLM + 术语清理（无 GT，不强行对齐）；校对策略 pluggable，首版默认停录后（§9.14/9.15）。
- **⑫随声筛选【已定 ratify】** 吸收：分层保存不覆盖原话 / ASR 不确定规则（不静默改写、术语方名人名不自动纠正、优先匹配原文不重写、待锚定不猜）/ 意图区分原则 / 轻回应不抢话最小够用 / 错误可见可恢复可撤回。筛除：完整 IA / 意图六分类全量 / 回应预算三模式全量 / 三条上限 / 跨天边注 / 复习队列打卡成就排行榜。纠正：音频默认保留。
- **⑯模式记忆【已定】** 记忆上次回应模式（复用 settings 轻量持久化）；首版回应简化为轻回应/不抢话（§4 筛除三模式全量），默认轻回应。
- **⑰风险分级【已定 M2】** ASR 引擎子系统 ~10 IPC + 转写会话/段/分析/音频 IPC + 多模块（引擎层/转写台 UI/段存储/分析遍/音频/设置面板）→ **M2，需切片**。用户本轮批量授权确认。
- **⑤全合并【已定】** 首版增量「书内第三形态」，不全合并 AI 阅读+听书；听书能力保留（§1.8）；全合并留后续后门。
- **⑬VAD 参数 / ⑭延迟【待 spike・不阻塞 design】** 首版倾向：静音 ~800ms 切段 / 最长 ~30s / 停说后秒级出字（星辰 batch）；真机实测后调，列为实现期 spike。
- **至此 §6 全部待定点收敛**（①③④⑤⑥⑦⑧⑨⑩⑪⑫⑮⑯⑰ + ASR 可插拔/留后门）。⑬⑭ 为实现期 spike。下一步：Trellis Open → prd.md → 用户确认 → design.md（M2 切片）→ 用户确认 → Build。