# PRD · AI 封面支持多生图引擎（可设默认）

来源：2026-11-23 用户「别又只能选一个……跟其他模型选择一样，支持多模型选择，只是这个会有一个默认的选择」。

## 问题

上一轮 `11-23-ai-book-cover` 把封面配置做成了**单张** `ai.coverImage`：切换生图源会把地址/模型/尺寸覆盖掉，
用户在 SenseNova / 硅基 / 智谱之间来回切就得反复重填 Key。对话引擎和嵌入引擎都是卡片列表 + 选中 id，
封面配置应该一致。

## 需求

| 编号 | 需求 |
|---|---|
| R1 | 新增 `AiCoverEngine extends AiCoverImageSettings { id, name }`；`AiSettings.coverEngines: AiCoverEngine[]`、`AiSettings.coverActiveId: string` |
| R2 | 旧 `ai.coverImage`（上一版已发布的日常版可能已填 Key）**懒迁移**成第一张卡，新字段优先、旧字段只填空；不丢 Key。迁移幂等 |
| R3 | `resolveCoverEngine(ai)` 单点解析当前生效卡：按 `coverActiveId` 找 → 找不到回落第一张 → 再找不到回落默认卡；`AiSettingsInput` 保留 `coverImage?` 仅作迁移入口 |
| R4 | 主进程 `cover:aiGenerate` 和设置页批量校验都改用 `resolveCoverEngine`，不再直接读 `settings.ai.coverImage` |
| R5 | 设置页「封面插画」改成卡片列表：标题旁「添加生图引擎」；每张卡显示 名称/源/模型/maskKey/尺寸/文字策略/「默认」标记/启用状态；每卡可 编辑 / 设为默认 / 删除（至少留一张） |
| R6 | 编辑态沿用当前完整表单（源、地址、Key、模型、尺寸、文字策略、风格提示词、测试生成预览），增加「引擎名称」输入与「返回列表」；同时间只能展开一张卡 |
| R7 | 默认卡的 `enabled` 决定书架 AI 封面入口是否可用；切默认 = 切生效配置。其他卡保存备用 |
| R8 | `testAiCover(draft)` 契约不变：设置页传**当前编辑的那张卡**的草稿，不要求先设为默认 |
| R9 | 测试覆盖：旧配置迁移成卡、activeId 非法回落、删默认卡后回落第一张、多卡互不串配置、`resolveCoverEngine` 优先级 |

## 验收标准

1. 旧配置（只有 `coverImage` 且有 Key）加载后 `coverEngines.length === 1`，Key、模型、风格提示词原样保留。
2. 添加三张卡（SenseNova / 硅基 / 智谱），各填不同 Key；设第二张为默认 → 书架点「AI 生成封面」用的是第二张的配置（日志 `provider=siliconflow`）。
3. 删除当前默认卡 → 自动落到剩余第一张，设置页「默认」标记跟随更新，不发空请求。
4. 只剩一张卡时删除按钮消失/禁用。
5. 编辑非默认卡并「测试生成」→ 用该卡草稿，不改变当前默认。
6. `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿。
7. 发布到日常版后重启可看到多卡 UI（真实 Key 生图仍待用户实测）。

## 不做项

- 不做按书绑定不同生图引擎（默认卡是全局的）。
- 不做引擎健康探测/自动故障切换（免费档额度耗尽时由用户手动换默认）。
- 不改 `cover:aiGenerate` / `cover:aiTest` 的 IPC 形状（仍收单份配置，调用方负责解析）。
- 不改背景缓存结构（缓存键已含 model/size/style/textMode，换默认卡自然不会串图）。

## 影响范围

`src/global.d.ts`、`src/aiSettings.ts`、`electron/ipc/coverAiHandlers.ts`、
`src/components/settings/ai/ModelsSection.tsx`、`src/components/settings/SystemSettingsPage.tsx`、
`tests/aiCover.test.ts`、`.trellis/spec/cover-generation.md`、`CONTEXT.md`。

## 风险与回滚

- **迁移丢 Key** 是最大风险：必须新字段优先、旧字段只填空缺；加专门单测守住。
- 默认 id 指向已删卡：解析层回落第一张，不让界面空白/发空请求。
- 回滚：新字段可选，删掉多卡 UI 后旧 `coverImage` 迁移仍可工作；IPC 契约不变。
