# 搜索源接入契约（search provider contract）

> 沉淀自 2026-10-04 的「通用搜索源能力层」重构。**加搜索源只允许按本文档的两步做**，
> 不得改回退链主循环 / IPC / 设置页 UI（那些是注册表驱动的）。

## 一、唯一两步

1. `src/searchProviders.ts` 加一条 `SearchProviderMeta`（label/description/docsUrl/keyUrl/
   auth/defaultBaseUrl/needsBaseUrl/timeoutMs/quota/capability/lang/status/defaultPriority）
2. `electron/services/search/providers/<id>.ts` 实现适配器，并在 `chain.ts` 的
   `PROVIDER_ADAPTERS` 注册

外加单测（`tests/searchAdapters.test.ts` 风格：请求构造 + **实测响应样本**解析 + 错误码表）。

## 二、适配器四件套

```ts
interface SearchProviderAdapter {
  id: SearchProviderId
  requiresKey: boolean
  defaults: { baseUrl: string; timeoutMs: number; maxResults: number }
  /** 纯构造，不发请求；不要在这里读全局状态 */
  buildRequest(ctx: AdapterCallContext): HttpRequestSpec
  /** HTTP/网络错误 → 分类。未识别码默认 retryable（宁可多等一次，不误熔断） */
  classifyError(failure: AdapterFailure): SearchChannelError
  /** 纯函数、必须容错；用 mapEntries（多候选路径 + 脏数据过滤 + 低信息量判定） */
  parse(raw: unknown, maxResults: number): AdapterParseResult
  /** 额度消耗回传（可选），进诊断日志 */
  parseCreditsUsed?(raw: unknown): number | undefined
  /** 源内多子渠道轮换（可选，如智谱四引擎）。不可重试错误**必须抛回编排层** */
  runWithRotation?(ctx: AdapterCallContext, send: (spec: HttpRequestSpec) => Promise<unknown>): Promise<AdapterRunResult>
}
```

## 三、必须遵守的约定

- **错误码语义**：`quota`/`auth`/`param` = 不可重试（写永久熔断）；`rate` = 不熔断，
  按 `Retry-After` 退避；`network`/`unknown` = 可重试
- **HTTP 头查找必须大小写不敏感**（`retry-after` 真实返回就是小写）
- **`HTTP 200 + {error:{code,message}}`** 形态由 `chain` 的 send 包装器统一转异常，
  适配器不用自己判断（也别在 `buildRequest` 里发请求）
- **共享账户余额的源**（智谱四引擎）遇账户级错误（欠费/套餐到期）**不要轮换**，
  轮换只用于限流
- **摘要可能为空**：用 `mapEntries`，`allLowInformation` 为真时编排层会换下一源
- **Key 只落本机** `settings.json`；日志与错误消息里用 `maskKey` 打码
- **成本敏感参数**（按结果/按页计费）要在 `meta.scrapeOption` 里写明成本，默认关闭

## 四、UI 插槽（声明式，替代按源 id 写分支）

| 插槽 | 用途 | 现状 |
|------|------|------|
| `scrapeOption` | 抓正文等按页计费开关 | Firecrawl（默认关） |
| `engineSelect` | 子渠道下拉（各子渠道独立额度套餐） | 智谱四引擎 |
| `statusLabels` | 定制某源的状态徽标文案/提示 | 缺省走 `PROVIDER_FALLBACK_LABELS` |

新增源若需要第三类控件，**加插槽**（通用实现），不要在 `ProviderCards.tsx` 里写
`if (id === 'xxx')`。

## 五、验证清单

- [ ] `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿
- [ ] `rg "if \(.*id === '" src/components/settings electron/services/search` 无新增命中
- [ ] 真机打一次该源，确认 `creditsUsed` 与实际扣费一致
- [ ] 假 Key 打一次，确认徽标显示「Key 无效」+ 可执行建议，且**只打一次**不重试
