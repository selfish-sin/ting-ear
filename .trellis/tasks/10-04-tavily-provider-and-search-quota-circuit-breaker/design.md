# Design（M2 · 通用搜索源能力层）

> 任务目录名沿用 `10-04-tavily-provider-and-search-quota-circuit-breaker`（脚本按目录名索引，不影响）；`task.json` 的范围已更新为通用能力层。

## 1. 架构

```
┌─────────────────────────── 渲染层 ───────────────────────────┐
│ 设置：SourceCard 列表 ← src/searchProviders.ts（元数据单点）   │
│      ToolsSection 顶部：后端选择 / 全部测试 / auto 链顺序说明  │
│ 聊天：ToolTraceCard / EvidencePanel / SourceLists（不改）      │
└─────────────────────────── 主进程 ──────────────────────────┘
        ai:websearch:test（按源 id 或 'all'）→ health.apply()
                                   │
electron/services/search/chain.ts  │  编排（auto / 显式源）
  ├─ health.ts        健康状态机 + 熔断（进程内，重启清）
  ├─ providers/<id>.ts 适配器：defaults / buildRequest / classifyError / parse
  └─ errors.ts        SearchChannelError + Key 打码 + 通用分类默认
        ▲
src/searchProviders.ts（SearchProviderId / meta / orderedProviders）
src/aiSettings.ts     webSearch.providers + migrateLegacyWebSearch
```

**依赖方向**：`chain → health → errors`、`chain → providers/<id> → errors`；`providers/*` 之间**零互相依赖**；`src/searchProviders.ts` 是唯一被渲染层与主进程共用的模块（纯数据，无 axios）。

**为什么这样切**：
- 硬编码 if/else 加一个源要改 10 处（见 prd Background）→ 注册表把「有哪些源」与「怎么用源」彻底分离
- 熔断/错误分类是**跨源横切**关注点，独立后新增源自动获得，不重写
- 渲染层需要源的**元数据**（label/额度/申请入口）而不需要**实现**（axios）→ 元数据放 `src/`，实现放 `electron/`

## 2. 契约

```ts
// src/searchProviders.ts（渲染层 + 主进程共用，纯数据）
export type SearchProviderId = 'tavily' | 'firecrawl' | 'ollama' | 'ddg' | 'zhipu'
export type ProviderStatus =
  | 'unknown' | 'ready' | 'no-key' | 'quota-exhausted' | 'auth-failed'
  | 'misconfigured' | 'rate-limited' | 'low-quality' | 'failed' | 'retired' | 'parse-failed'

export interface SearchProviderMeta {
  id: SearchProviderId
  label: string
  docsUrl: string
  keyUrl?: string                 // 申请 Key 入口（无 Key 源省略）
  auth: 'bearer' | 'none' | 'optional' | 'engine-list'
  defaultBaseUrl: string
  needsBaseUrl: boolean
  quota: { freeNote: string; unitCost: string; resetNote?: string }
  capability: { maxResults: number; timeRange?: boolean; topic?: boolean; geo?: boolean }
  lang: 'zh' | 'en' | 'any'
  status: 'ready' | 'retired'
  defaultPriority: number         // auto 链次序，单点
  /** 免 Key 也能用（仅降速）—— UI 与 chain 的 no-key 判断都要看它 */
  worksWithoutKey?: boolean
}

/** auto 链顺序：跳过 retired / 无 Key（或 worksWithoutKey=false）/ 熔断中 */
export function orderedProviders(
  status: Partial<Record<SearchProviderId, ProviderHealth>>
): SearchProviderMeta[]
```

```ts
// electron/services/search/errors.ts
export class SearchChannelError extends Error {
  readonly provider: SearchProviderId
  readonly kind: 'quota' | 'auth' | 'param' | 'rate' | 'network' | 'unknown'
  readonly code?: string
  readonly httpStatus?: number
  readonly retryable: boolean
  readonly hint: string            // 用户可执行的中文处置建议
}
export function maskKey(key?: string): string   // tvly-…rvUUS / fc-…482c
```

```ts
// electron/services/search/providers/<id>.ts
export interface SearchProviderAdapter {
  defaults: { baseUrl: string; timeoutMs: number; maxResults: number }
  buildRequest(q: string, max: number, cfg: ProviderConfig): HttpRequestSpec
  classifyError(status: number, body: unknown, networkError?: unknown): SearchChannelError
  parse(raw: unknown, max: number): WebSearchResult[]
}
```

```ts
// electron/services/search/health.ts
export interface ProviderHealth {
  status: ProviderStatus
  at: number
  httpStatus?: number
  code?: string
  message?: string
  hint?: string
  retryAfterMs?: number
  creditsUsed?: number
  durationMs?: number
}
export function getHealth(id: SearchProviderId): ProviderHealth | undefined
export function recordSuccess(id, patch?): void
export function recordFailure(id, err: SearchChannelError): void   // 内含 TTL 决策
export function resetSearchHealth(): void                        // 仅测试
```

## 3. 数据模型

| 位置 | 变化 | 兼容 |
|------|------|------|
| `AiSettings['webSearch']` | `+providers: Partial<Record<SearchProviderId, { apiKey?; baseUrl?; enabled? }>>` | 旧平铺字段标 `@deprecated` 但**继续读**；`migrateLegacyWebSearch` 懒迁移（幂等） |
| `backend` | `'auto' \| 'none' \| SearchProviderId` | 旧值 `'zhipu'/'ollama'/'ddg'` 本身即合法源 id |
| `WebSearchResult['provider']` | 放宽为 `string` | 新增源不必改联合类型 |
| `ai:websearch:test` 入参 | `+ 'all'` | 论文源枚举保留（不在注册表内） |
| `ai:websearch:test` 返回 | `+ providerId / status / httpStatus? / code? / hint?`，`engine?` 保留一版 | 向后兼容 |
| 进程内 | `Map<SearchProviderId, ProviderHealth>` | 不落盘 |

**熔断 TTL 表**（`health.ts` 内单点，prd R4 同步）

| 状态 | TTL | 半开 |
|------|-----|------|
| `quota-exhausted` / `auth-failed` / `misconfigured` | 本次进程永久 | 否（用户充值须重启，符合「过期的是套餐」语义） |
| `rate-limited` | `Retry-After` 或 60s | 是 |
| `failed`（网络/超时/5xx） | 5min | 是 |
| `parse-failed` | 10min | 是 |

## 4. 关键决策

1. **元数据 `src/`、实现 `electron/`**：渲染层要 label/额度/申请入口/顺序，渲染层不要 axios。分开放避免把实现打进渲染 bundle，也避免 UI 反向依赖主进程。
2. **顺序只定义一次**（`defaultPriority` + `orderedProviders`）：auto 链、UI「当前顺序」说明、诊断日志 skipped 原因共用同一份派生结果——避免「链顺序改了 UI 没改」。
3. **串行、首个成功即停**：并发打多个付费源会烧额度且延迟叠加（当前最坏 40s 的教训）。不合并多源结果集（省额度，用户「用得也不多」）。
4. **未知错误默认可重试**：官方码表会变，误熔断比多等一次更糟。
5. **429 不熔断**：Firecrawl/Tavily 限流是瞬时的（带 `Retry-After`），只有 402/432/1113/401 这类「改了配置才会变」的状态才永久熔断本次进程。
6. **健康快照必须带 `until`**：半开判定靠它。实测教训——最初 `getHealthSnapshot()` 剥掉 `until`，导致瞬时熔断（限流/网络失败）对 auto 链**完全失效**（被 `tests/searchHealth.test.ts` 抓到）。快照是判定的唯一输入，不能缺字段。
7. **Firecrawl 默认不抓正文**：`scrapeOptions` 按页计费（1 credit/页，JSON 格式 +4/页）。只用 `description` = 2 credits/10 条（≈500 次/月）；抓正文开关默认关，开关旁明示成本。
8. **Tavily 固定 `search_depth: 'basic'`**：`advanced` 双倍 credit，无明确需求不开放。
8. **各源 parse 多候选路径 + 低信息量处置**：`results` / `data.web` / `data` / `items` / `list` 任一命中，防服务商改结构；解析到 0 条记 `parse-failed` 而非静默空；**全部条目摘要为空/极短记 `low-quality` 并让链推进**（秘塔与 Firecrawl 实测均有此情况，摘要空会白占 `text-budget`）
9. **智谱 `retired` 而非删除**：auto 链永不进入；显式选中时照打一次并给「套餐已过期」hint。`zhipuEngine`、cascade、`normalizeZhipuCount` 与其单测全留。
10. **熔断不落盘**：落盘会造出「充值了却仍跳过、还得找按钮清」的坑；重启即恢复，语义与「过期的只是套餐」一致。
11. **Firecrawl 可免 Key**：`auth: 'optional'`，`worksWithoutKey: true` → 无 Key 时仍可低速使用（唯一除 DDG 外的零配置源），UI 明示「未配置（可免 Key 使用，限速更低）」。
12. **不做 MCP OAuth 路径**：`mcp-host.ts` 只有 stdio + 简化 http；`mcp.firecrawl.dev/v2/mcp-oauth` 需 OAuth 浏览器授权 + token 刷新，超出范围，REST 已覆盖。

## 5. 文件清单

**新增**
```
src/searchProviders.ts                              源注册表（元数据 + orderedProviders）
electron/services/search/errors.ts                   SearchChannelError / 分类 / Key 打码
electron/services/search/health.ts                   状态机 + 熔断 + hint 单点
electron/services/search/chain.ts                    编排（auto / 显式 / 全失败可读错误）
electron/services/search/providers/{tavily,firecrawl,ollama,ddg,zhipu}.ts
```

**改动**
```
src/global.d.ts                    webSearch.providers 类型 / probe 契约 / backend 联合
src/aiSettings.ts                  AI_DEFAULTS + mergeAiSettings 通用化 + migrateLegacyWebSearch
src/components/settings/ai/ToolsSection.tsx          源卡片列表（自动渲染）+ 全部测试 + 成本开关 + 智谱折叠区
electron/ipc/aiHandlers.ts         probe 改为按源 id / 'all' + 结构化诊断
electron/services/ai/web-search-service.ts           瘦身为兼容门面（re-export），实现迁到 search/
electron/services/ai/search-config.ts               findZhipuConfig 等 → 改为 providers map 读取
tests/webSearchService.test.ts     按新契约重写
```

**删除**：无（`web-search-service.ts` 保留为兼容 re-export，旧导入路径不断）

## 6. 切片与门禁

| 切片 | 内容 | 门禁 |
|------|------|------|
| S1 | 注册表（5 源）+ `providers` 配置 + 懒迁移 | 单测 · typecheck |
| S2 | 状态机 + 熔断 + 错误分类 | 单测 · test:one |
| S3 | 适配器骨架 + 既有 3 源迁移 + `chain.ts`（主循环零按源硬编码） | 单测 · test:one · typecheck |
| S4 | Tavily + Firecrawl 适配器 | 单测（含 402/429/低信息量）· 真机各打一次 |
| S5 | 探测升级 + 通用 UI + 智谱退役 + 成本开关 | 全量门禁 + 真机 6 场景 |

依赖：S3←S1/S2；S4←S3；S5←S4。每片一个 commit；Build 中不改本 design 的契约，契约不够 → STOP 记 `change-backlog.md`。
