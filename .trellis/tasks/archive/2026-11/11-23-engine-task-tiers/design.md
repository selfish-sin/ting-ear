# Design · 任务分档：对话 / 小任务 / 深度任务

## 为什么是三档而不是「两档 + 一组强制关」

- 只做「aux 内部分类强制关思考」：能修空正文，但大纲/索引/转写分析仍被迫和追问、章节名共用一台引擎。用户为了追问省钱选 flash，深度任务质量就被牺牲；为了大纲选强模型，追问又变贵变慢。**引擎选择和思考策略是两维**，两档只能压一维。
- 三档的切分标准不是「重要性」，而是**输出预算与等待容忍度**：
  - 小任务：输出几十~几百 token、要求秒级 → reasoning 是纯损耗，必须关。
  - 深度任务：输出上千 token、用户本来就在等（大纲/索引/转写分析/后台记忆）→ reasoning 可能有帮助，不强制关。
- 把「思考策略」做成档位的**默认值**而不是又一个开关：用户不需要理解 5 个厂商的 thinking 参数差异，只要把任务放进正确档位。

## 架构

### 解析（单点）

`src/aiSettings.ts`

```ts
export type EngineTask = 'chat' | 'aux' | 'deep'

// 1) 先解析「该用哪台引擎」——只做 id 路由，不掺思考策略
function resolveTaskEngineId(settings, task): string
  chat : taskAssignment.chat || 'default'
  aux  : raw==='auto'/空 ? resolveTaskEngineId(chat) : raw
  deep : raw==='auto'/空 ? resolveTaskEngineId(aux)  : raw

// 2) 再取引擎（沿用既有降级链：指定 → 首个可用 → llm）
// 3) 最后按档位盖思考策略
export function resolveEngine(settings, task): AiLlmSettings {
  const engine = pick(resolveTaskEngineId(settings, task))
  return task === 'aux' ? { ...engine, disableThinking: true } : engine
}
```

- `aux` 强制 `disableThinking: true` 是**唯一落点**：新增小任务只要走 `'aux'` 就自动关，不依赖调用点记得传参。
- 不给 `deep` 强制 false：`llm-caller` 里是 `options.disableThinking || config.disableThinking`，引擎卡开关仍能整体关掉（有些网关的 thinking 会吐坏 JSON，用户需要能关）。
- 递归路由避免「deep→aux 直接复用已盖章对象」导致 aux 的强制关泄漏到 deep。

### 档位与任务对照（代码即文档）

| 档 | 调用点 | 预算/超时 |
|---|---|---|
| chat | `ai-service` 主对话/agent | 不限/流式 |
| aux | `ai-service` 推荐追问（200）、追问重生成、标题精修（40） | 小、秒级 |
| aux | `chapter-title`（48） | 小 |
| aux | `web-synthesis`（3s 硬超时） | 必须快 |
| aux | `cover-concept`（2000 / 40s，显式 `disableThinking: true`） | 保持显式 |
| deep | `outline-generator`（目标字数×2.5，≥1024） | 长 |
| deep | `atlasHandlers`（1600 → **3000**） | 结构化长输出，留推理余量 |
| deep | `main.ts` callAuxText（转写分析 + 记忆整合 + Dream，2400 → **3600**） | 长 |

`max_tokens` 是上限不是计费单位：非思考型模型出完即停，抬上限只服务思考型模型，不增加实际消耗。

### 数据模型

```ts
taskAssignment: { chat: string; embedding: string; aux: string; deep: string } // deep 默认 'auto'
```

- 合并：`deep: typeof input.taskAssignment?.deep === 'string' ? input.taskAssignment.deep : 'auto'`。
- 旧配置无该键 → `'auto'` → 跟随 aux → 与旧行为完全一致。
- `removeEngine`：`if (taskAssignment.deep === id) taskAssignment.deep = 'auto'`（与 aux 同规则）。

### UI

- 任务分配三列（`grid-cols-1 sm:grid-cols-3`）：
  - AI 对话使用
  - 小任务使用（追问 / 章节名 / 封面 / 网页综合）· 跟随对话引擎
  - 深度任务使用（大纲 / 索引 / 转写分析 / 记忆整理）· 跟随小任务
- 每档下方一行灰字说明思考策略：「小任务固定关思考，避免推理吃光预算」「深度任务保留思考，可用更强模型」。
- 缩略卡角色徽标补「深度」（按解析后的实际 id，而不是原始配置值，auto 也能显示正确）；「已关思考」徽标保留，表示引擎卡开关。
- 引擎卡开关文案：「对对话与深度任务生效；小任务档总是关思考」。

## 实现顺序（= commit 切分）

1. `feat(ai)` 数据层：`EngineTask`/`resolveEngine` 三档 + aux 盖章 + 合并白名单 + 默认值 + 测试。
2. `refactor(ai)` 调用点迁移到 deep + 抬预算（outline/atlas/transcript/dream）+ 记忆页显示深度模型。
3. `feat(settings)` 三档下拉 + 角色徽标 + 文案/搜索关键词。
4. `docs(context)` 文档与验收记录；`npm run verify` 全量。

## 回滚

- 数据层：把 `resolveEngine` 收回两档、删 `deep` 字段；配置里的 `deep` 键被合并白名单丢弃即可。
- 调用点：`'deep'` → `'aux'`，预算回原值。
