# PRD · 任务分档：对话 / 小任务 / 深度任务

来源：用户 2026-11-23 反馈——「辅助模型以及主模型的职责可能要变一下……根据关闭思考和不关闭思考重新分一下主模型和辅助模型，或者说再加一档」。
现状：「关闭思考」已下沉到每台引擎（`AiEngine.disableThinking`），但它对所有任务一刀切：引擎卡一开，连大纲/索引/转写分析这些需要推理的长任务也一起关掉；反过来，引擎开关关着时，推荐追问（max_tokens=200）、AI 章节名（48）这类小任务又会被 reasoning 吃光预算，返回「成功但为空」。任务和引擎是两维，目前只有一维可配。

## 目标

把「引擎分配」与「思考策略」拆成两个正交维度：**引擎按任务档位可选（三档），思考按档位有默认策略**。

| 档位 | 名称 | 任务清单 | 思考策略 | 默认 |
|---|---|---|---|---|
| `chat` | 主对话 | AI 对话、agent/工具调用、整本/全库问答 | 会话级「思考 关」pill ∪ 引擎卡开关 | `taskAssignment.chat` |
| `aux` | 小任务（速答） | 推荐追问 200、追问重生成、AI 章节名 48、对话标题精修 40、网页综合 3s、封面意象 2000/40s | **总是关**（对已适配厂商下发禁用参数；未适配厂商 no-op，不冒险发未知字段） | `auto` = 跟随对话 |
| `deep` | 深度任务 | 章节大纲（≥1024）、书籍索引 atlas（1600）、朗读转写分析（2400）、伴读记忆整理（2400） | **默认允许思考**（尊重引擎卡开关，不强关） | `auto` = 跟随小任务 |

## 需求

1. `resolveEngine(settings, task)` 支持 `'deep'`；deep 的 `auto` = 先按 aux 解析（aux 的 auto 再跟随 chat），即旧配置行为完全不变。
2. `aux` 档解析出的引擎配置强制带 `disableThinking: true`（单一落点，新增小任务不会漏关）。
3. 深度任务调用点改走 `'deep'`：大纲、atlas、转写分析/记忆整合/记忆 Dream；并给思考留 token 余量（`max_tokens` 是上限，非思考型模型出完就停，抬上限不增加实际消耗）。
4. 设置 → 模型：任务分配从 2 个下拉变 3 个（对话 / 小任务 / 深度任务），第三个默认「跟随小任务」；引擎缩略卡角色徽标补「深度」；删引擎时把指向它的 deep 归零到 auto。
5. 引擎卡「关闭模型思考」文案更新：对对话与深度任务生效；小任务档总是关思考。
6. 设置搜索关键词补「深度 / 大纲 / 索引 / 转写 / 记忆」。
7. 旧配置兼容：无 `taskAssignment.deep` → 读成 `'auto'`；无「全局 disableThinking」的历史键沿用上轮迁移逻辑。

## 验收标准

1. `resolveEngine(settings,'deep')`：未配置时为 `'auto'` 并落到 aux 解析结果；显式指定引擎时用它；指定空引擎时按既有规则降级到可用引擎。
2. `resolveEngine(settings,'aux').disableThinking === true`（无论引擎卡开关）；`resolveEngine(settings,'deep')` 与 `'chat'` 不强制注入，只带引擎卡自己的值。
3. 大纲 / atlas / 转写分析 / 记忆 Dream 拿到的引擎来自 deep 档（临时把 deep 指到 A、aux 指到 B，请求应打到 A）。
4. 设置页三档下拉可保存、可回读；角色徽标正确显示「深度」；删除被引用的引擎后 deep 变 `auto`。
5. 旧 `settings.json`（只有 chat/aux/embedding）升级后行为不变：小任务仍用原 aux 引擎，深度任务也落到同一台。
6. `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿；`tests/settingsDeepMerge.test.ts` 覆盖第 1、2 条。

## 不做项

- 不做「每个任务单独指定引擎」的细粒度矩阵（只分三档）。
- 不改会话级「思考 关」pill 的交互与持久化。
- 不新增 IPC（沿用设置保存链路）。
- 本轮不打包日常版（用户未在本轮要求）。

## 影响范围

- `src/global.d.ts`（`taskAssignment.deep`、`AiLlmSettings.disableThinking` 注释）
- `src/aiSettings.ts`（默认值、`resolveEngine` 三档+aux 强制关、合并白名单）
- `src/components/settings/ai/ModelsSection.tsx`、`src/components/settings/catalog.ts`
- `electron/ipc/aiHandlers.ts`、`electron/ipc/atlasHandlers.ts`、`electron/main.ts`
- `src/components/settings/MemorySettingsPage.tsx`（显示当前深度模型）
- `tests/settingsDeepMerge.test.ts`、`CONTEXT.md`

## 风险与回滚

- 风险：aux 强制关思考会让「中转站上 qwen3 类模型」的行为变化——已适配厂商才下发，未适配厂商 no-op；从前用户开引擎开关才关，现在小任务无条件关，属于预期收紧。
- 风险：deep 档默认跟随 aux，若用户 aux 设了很便宜的模型，深层任务质量与之前相同（无回退）。
- 回滚：`resolveEngine` 恢复两档签名、删除 `taskAssignment.deep`、调用点改回 `'aux'`；数据字段忽略即可，无迁移破坏。
