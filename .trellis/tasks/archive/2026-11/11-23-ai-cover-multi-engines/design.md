# Design · AI 封面多生图引擎

**等级 M1**（跨模块数据模型 + IPC 调用方 + 设置页 UI，方案照搬现有对话/嵌入引擎模式）。

## 数据模型

```ts
export interface AiCoverEngine extends AiCoverImageSettings {
  id: string
  name: string
}

// AiSettings（输出，必有值）
coverEngines: AiCoverEngine[]
coverActiveId: string

// AiSettingsInput（输入，可选）
coverEngines?: Partial<AiCoverEngine>[]
coverActiveId?: string
/** @deprecated 仅作旧配置迁移入口 */
coverImage?: Partial<AiCoverImageSettings>
```

`AI_DEFAULTS.coverEngines = [{ id: 'cover-default', name: '默认生图', ...默认单卡配置 }]`，
`AI_DEFAULTS.coverActiveId = 'cover-default'`。

## 归一化（src/aiSettings.ts）

```
normalizeCoverEngines(input)：
  新列表非空? → 逐卡 normalizeCoverImageSettings + id/name 兜底
  : 旧 coverImage 有非默认内容? → [{ id:'cover-default', name:'默认生图', ...legacy }]
  : → AI_DEFAULTS.coverEngines 的拷贝

coverActiveId = 合法且存在于列表 ? 值 : coverEngines[0].id

resolveCoverEngine(ai)：
  coverEngines.find(id === coverActiveId) || coverEngines[0] || AI_DEFAULTS.coverEngines[0]
```

`normalizeCoverImageSettings` 保留并继续做**单卡**字段归一化（注册表默认回落、textMode 白名单），
多卡列表复用它，避免两套规则。

## 调用方

- `electron/ipc/coverAiHandlers.ts`：`currentConfig()` 改 `resolveCoverEngine(mergeAiSettings(...))`。
- `src/components/settings/SystemSettingsPage.tsx`：批量前校验改 `resolveCoverEngine(settings.ai)`。
- `testAiCover(draft)` IPC 形状不变：设置页传当前编辑卡的草稿。

## UI（ModelsSection 封面插画区块）

照搬对话引擎卡片：标题旁「添加生图引擎」→ 缩略卡网格（名称 / 源 · 模型 · maskKey · 尺寸 · 策略，
「默认」徽标 + 启用状态）→ 每卡 编辑 / 设为默认 / 删除（>1 张才可删）。
编辑态复用现有完整表单 + 引擎名称 + 返回列表；同时只展开一张。
默认卡的 `enabled` 决定入口是否可用；切默认即切生效配置。

## 提交切分

1. `feat(cover): 多生图引擎数据模型与旧配置迁移`
2. `feat(settings): 封面插画卡片列表与默认引擎切换`
3. `test(cover): 多引擎迁移/回落/隔离测试` + 文档回写

## 验证

新增单测 + 既有 138 测试全绿 + typecheck/lint/build；随后按用户要求重新 `package:daily`（仍被占用则走 staging 降级成对覆盖）。
