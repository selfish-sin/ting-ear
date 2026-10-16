# Design：网页外部搜索豆包渠道 + 渠道可管理性

> 等级 M2 · 切片顺序即 commit 顺序 · 实现依据见 `prd.md` 与本目录同级实测文档

## 1. 数据模型变更

### 1.1 `src/searchProviders.ts`（注册表，渲染层/主进程共用）

```ts
export type SearchProviderId = … | 'doubao'

export interface SearchProviderConfig {
  apiKey?: string
  baseUrl?: string
  enabled?: boolean
  /** 用户自定义排序权重（覆盖 meta.defaultPriority）。缺省=跟随注册表默认顺序 */
  priority?: number
}

/** 声明式插槽：下拉（子渠道/模型/档位）——UI 按 settingKey 动态读写，无按源硬编码 */
engineSelect?: { label: string; settingKey: SelectSettingKey; options: {value,label}[] }
/** 同上，第二个下拉（豆包用：调用档位 fast/deep） */
modeSelect?:   { label: string; settingKey: SelectSettingKey; options: {value,label}[] }
export type SelectSettingKey = 'zhipuEngine' | 'doubaoModel' | 'doubaoMode'
```

新增 `doubao` 元数据：`auth:'bearer'`、`defaultBaseUrl:'https://ark.cn-beijing.volces.com/api/v3'`、
`needsBaseUrl:true`、`timeoutMs:20_000`、`defaultPriority:15`（Tavily 10 与 Firecrawl 20 之间）、
`lang:'zh'`、`capability:{maxResults:10}`。

### 1.2 顺序单点（修复现状「chain 自己 filter」的分叉）

```ts
/** 顺序唯一出口：按 config.priority ?? meta.defaultPriority 升序（stable） */
export function resolveProviderOrder(configs?: SearchProviderConfigs): SearchProviderMeta[]

/** 可用子集（渲染层展示用） = resolveProviderOrder + providerAvailability 过滤 */
export function orderedProviders(configs?, health?, now?)   // 继续导出，内部改调 resolveProviderOrder

// chain.resolveCandidates 改为：resolveProviderOrder(configs).map(meta => ({meta, availability}))
// → 与 UI、编排层共用同一份顺序，消除「注释说单点、实际两处排序」的隐患
```

### 1.3 `AiSettings.webSearch` 新增字段（`src/global.d.ts` + `src/aiSettings.ts`）

```ts
doubaoModel?: string    // 默认 'doubao-seed-2-1-lite-260915'
doubaoMode?: 'fast' | 'deep'   // 默认 'fast'
```

`normalizeMerge.d` 无需改（`webSearch` 整体深合并）；默认值进 `AI_DEFAULTS.webSearch`。

## 2. 豆包适配器（`electron/services/search/providers/doubao.ts`）

四件套契约同 `types.ts`。**核心实现约束（来自实测，勿凭印象改）**：

| 项 | 实现 |
|---|---|
| URL | `${baseUrl}/responses`，POST，`Authorization: Bearer <key>` |
| fast 档 | `tools:[{type:'web_search', max_keyword:2}]` + `thinking:{type:'disabled'}` + `max_output_tokens:2048` |
| deep 档 | `tools:[{type:'web_search', sources:['doubao']}]`，**不得**带 thinking（同发必 403） |
| input | `[{role:'user',content:[{type:'input_text',text: prompt}]}]`，prompt 要求「只列 N 条来源清单（标题+链接+一句话摘要）」 |
| parse | `output[]→type==='message'→content[]→type==='output_text'→annotations[]`，只收 `type==='url_citation'`，**按 url 去重**后按 maxResults 截断；`title/url`；snippet = `summary` 截断 + `[site_name · publish_time]` 后缀；`listFound` = 命中 `output` 数组 |
| creditsUsed | `usage.tool_usage.web_search` → 回退 `usage.tool_usage_details.web_search` 各值求和（实测键名是 `search_engine`） |
| classifyError | HTTP + `error.code` 双通道，映射见实测报告 §3.3；`AccessDenied`(web search) → param + 「到方舟控制台确认搜索组件开通」 |

`chain.ts`：`PROVIDER_ADAPTERS.doubao = doubaoAdapter`（编排层唯一改动）。
`config.ts`：`webSearchProviderOptions` 透传 `{ doubao: { model, deep } }`。

## 3. 新增 IPC 契约（preload ↔ global.d.ts ↔ handler 三方一致）

| IPC | 方向 | 载荷 | 返回 |
|---|---|---|---|
| `ai:search:health` | invoke() | — | `{ ok, health: Partial<Record<id, ProviderHealth>>, order: id[] }` |
| `ai:search:health:reset` | invoke(id?: SearchProviderId) | 省略=全部 | `{ ok, cleared: id[] }` |
| `settings:export-web-search` | invoke() | — | 弹保存框写 JSON → `{ success, path? , error? }` |
| `settings:import-web-search` | invoke() | — | 弹选择框读 JSON → `{ success, restored? , error? }` |

落地文件：**新建** `electron/ipc/searchHandlers.ts`（注册上述 4 条），
`main.ts` 里调 `registerSearchHandlers()`。

`health.ts` 新增 `resetSearchHealth(id?)`（复用现有 `resetSearchHealth()` 的 clear 语义，加可选 id）。

## 4. 渲染层改动

| 切片 | 文件 | 改动 |
|---|---|---|
| S2 | `settings/ai/ProviderCards.tsx` | 抽 `renderSelectSlot(slot)` / `renderToggleSlot(slot)`，按 `settingKey` 读写 `value.webSearch[key]`；删除 `zhipuEngine`/`firecrawlScrape` 字面量 |
| S3 | 同上 | 每张卡加「上移/下移」按钮 → 写 `providers[id].priority`（按相对邻居重排，注册表默认值保持不动）；顶部顺序说明改为实时反映用户排序 |
| S4 | 同上 + 新建 `settings/ai/ProviderHealthPanel.tsx` | 表格：源 / 状态徽标 / 上次时间 / 耗时 / credits / 跳过原因 + 「清除熔断」按钮（全部 / 单源） |
| S5 | 同上 | 「导出渠道配置 / 导入渠道配置」按钮 + ConfirmDialog 双确认（导出提示含明文 Key、导入提示将覆盖） |

## 5. 切片与 commit 切分

| 切片 | 内容 | 验证 |
|---|---|---|
| **S1** | 豆包渠道落地（注册表/适配器/chain/config/types/global/aiSettings）+ 单测 | `test:one tests/doubaoProvider.test.ts` + 设置页测试连接真打 |
| **S2** | 声明式插槽去硬编码 | typecheck + 目视智谱下拉行为不变 |
| **S3** | 顺序单点 + 用户自定义排序 | 新增顺序单测；UI 上移下移后 auto 链顺序同步（日志诊断可验证） |
| **S4** | 健康看板 + 重置熔断 | IPC 三方一致 + typecheck + 看板渲染单测（`tests/searchChannelManage.test.ts`） |
| **S5** | 渠道配置导出/导入 | 同 S4 的第二个单测文件段落 |
| **S6** | 全量门禁 + CONTEXT.md 更新 + 归档 | `typecheck/lint/test/build` |

## 6. 回滚

每切片一个 commit；S1 是唯一会改变默认行为的切片（多一个 auto 链候选源），
回滚 S1 即恢复原状，无数据迁移、无落盘 schema 破坏性变更（`providers[id].priority` 缺省即旧行为）。
