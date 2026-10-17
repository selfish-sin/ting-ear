# 豆包搜索（火山方舟）接入设计与实测报告

> 日期：2026-10-16（第二次更新：组件开通后重跑，**成功路径已跑通**） · 状态：**设计完成 + 真实调用全形态实测通过** · 下一步：落地实现 → 端到端 Electron 验证
>
> 本文是「加豆包搜索服务」的落点文档：真实调用证据、四种形态对比、接入设计、错误码映射。
> 用户提供的 Ark API Key **不写入本仓库**（只用于本机探测；实现后 Key 只进 `settings.json`，即数据目录）。

## 一、结论摘要

| 检查项 | 结果 | 证据 |
|---|---|---|
| API Key 有效性 | ✅ 有效 | 全部请求的鉴权均通过（401 未见） |
| 模型可用性 | ✅ `doubao-seed-2-1-lite-260915` 可用；`pro` 已开通 | pro 早期 404 `ModelNotOpen` → 现已开通 |
| 搜索组件 | ✅ **已开通（两种形态都能用，但形态组合有硬约束）** | 见下表四形态矩阵 |
| 接入设计 | ✅ 完成 | 见「三、接入设计」 |

**形态矩阵（2026-10-16 同一 Key、同一查询词实测，本机直连含代理无关）**：

| # | tools | thinking | HTTP | 耗时 | 总 token / reasoning | 搜索次数 | 引用条数（去重后） |
|---|---|---|---|---|---|---|---|
| A | `web_search` + `sources:['doubao']`（Custom） | 默认（开） | 200 | 27.7s / 57.3s | 14087 / 1022、16022 / 2985 | 4 | 8 / 7 |
| B | 同上 | `disabled` | **403** | 0.2s | — | — | `AccessDenied for web search` |
| C | `web_search`（联网内容插件，无 sources） | 默认（开） | 200 | 41.6s | 7085 / 2225 | 2 | 5（4） |
| D | 同上 | `disabled` + `max_output_tokens:2048` | 200 | **7.6s** | 5176 / **0** | 2 | 4（3） |

**计费口径（2026-10-17 依官方计费页核实，修正本文此前「无免费额度」的错误结论）**：

| 形态 | 免费额度 | 超出后 |
|---|---|---|
| 联网内容插件（fast 档）的**联网资源** | **每月 2 万次免费**（按内容资源按类型去重后的出现次数计，每月重置） | 4 元/千次 |
| 豆包搜索 Custom 版（deep 档） | **主账号维度 500 次/月**（每月 1 日重置；在火山引擎所有开通方式下优先消耗） | 按量后付费 |
| 头条/抖音/墨迹天气资源（**我们不接**） | 无 | 6 元/千次 |

模型 token 与插件费**分开计**：lite 输入 0.8 / 输出 2.7 元每百万 token；快速档单次实测 output 342 token ≈ 0.005 元。
免费额度按主账号维度共享，不专属于某个 API Key——同一个账号下别的程序也在用同一份额度。

**三条硬事实（直接决定实现）**：

1. **`sources:['doubao']`（Custom）不能与 `thinking:{type:'disabled'}` 同发** —— 稳定 403（连测 3 次），去掉 thinking 立刻恢复 200。**不是权限没生效**：带 thinking 的拒绝发生在 200ms 内、且同一 body 去掉 thinking 即成功。
2. **禁用思考是决定性的优化**：同插件形态下 41.6s → **7.6s**，output_tokens 2600 → 342，reasoning 归零。我们要的是「引用清单」不是推理，思考毫无收益。
3. **引用是按 uciq URL 去重的必要项**：A 形态 8 条里有重复（同 URL+title 完全一致的 OpenAI 发布说明出现两次），不去重等于白占 `text-budget` 上下文配额。

**默认形态定为 D**（插件 + 禁思考，7.6s）；A（Custom + 思考）作为可选「深度模式」保留——质量最高（8 条引用、4 次搜索），但要承担 28~57s 延迟与 3 倍 token。

## 二、真实调用验证（2026-10-16 本机实测）

请求形态（官方文档推荐）：`POST https://ark.cn-beijing.volces.com/api/v3/responses`

```jsonc
{
  "model": "doubao-seed-2-1-lite-260915",
  "stream": false,
  "tools": [{ "type": "web_search", "sources": ["doubao"] }],   // 豆包搜索 Custom 版
  "input": [{ "role": "user", "content": [{ "type": "input_text", "text": "…" }] }]
}
```

组件开通前（2026-10-16 上午）的错误记录，作为 `classifyError` 的码表依据保留：

| # | model | tools | HTTP | 错误码 | 判定 |
|---|---|---|---|---|---|
| 1 | doubao-seed-2-1-pro-260915 | web_search + sources:["doubao"] | 404 | `ModelNotOpen` | 模型当时未开通（Key 有效） |
| 2 | doubao-seed-2-1-lite-260915 | web_search + sources:["doubao"] | 403 | `AccessDenied`（web search） | 搜索组件当时未开通 |
| 3 | doubao-seed-2-1-lite-260915 | web_search（插件形态，无 sources） | 404 | `ToolNotOpen` | 未开通 web search（附开通链接） |
| 4 | doubao-seed-2-1-turbo-260915 / doubao-seed-1-6-250615 等 | 同 #1 | 404 | `InvalidEndpointOrModel.NotFound` | 这些 ID 不存在（仅记录，避免误配） |

### 2.1 成功响应结构（组件开通后实测，`parse` 的字段依据）

```
POST https://ark.cn-beijing.volces.com/api/v3/responses   （HTTP 200）

顶层键：created_at,id,model,object,output,service_tier,status,tools,usage,caching,store,expire_at
⚠️ 顶层**没有** error 键——chain.ts 的 unwrapBody 不会误伤成功体（已实测确认）

output[]: [ {type:'reasoning'}, {type:'web_search_call', action:{query,type:'search'}}, {type:'message', …} ]
                                                                    ↑ 思考关闭时不会出现
output[type=message].content[]: [{ type:'output_text', text:'…', annotations:[ … ] }]

annotations[i]（type='url_citation'）字段全集实测：
  type | title | url | logo_url | site_name | publish_time | summary
  例：title "全球大模型密集升级引爆AI基建需求" / site_name "中财网"
      publish_time "2026年10月16日 10:24:00(CST) 星期五" / summary ≈ 整页正文（很长）
      ⚠️ 同一 url+title 会重复出现（实测 8 条里 2 条完全重复）→ parse 必须按 url 去重

usage 实测：
  { input_tokens, output_tokens, total_tokens,
    input_tokens_details:{cached_tokens}, output_tokens_details:{reasoning_tokens},
    tool_usage:{ web_search: 2 },
    tool_usage_details:{ web_search:{ search_engine: 2 } } }
  ⚠️ Custom 与插件两种形态的 tool_usage_details.web_search 键名实测**都是** `search_engine`
     （不是 doubao），所以 creditsUsed 按 `tool_usage.web_search` 取，回退 `tool_usage_details` 求和
```

**错误体形态**（适配器 `classifyError` 依据）：HTTP 状态码 + `error.code` 双通道可判。

```json
{ "error": { "code": "AccessDenied", "message": "Access denied for web search. …", "param": "", "type": "Forbidden" } }
```

## 三、接入设计（对齐现有「注册表 + 适配器」架构）

### 3.1 落点清单（零 UI 重写）

| # | 文件 | 改动 | 说明 |
|---|---|---|---|
| 1 | `src/searchProviders.ts` | 注册表 +1 条 `doubao` 元数据 | 新增 `SearchProviderId` 成员 |
| 2 | `electron/services/search/providers/doubao.ts` | **新建**适配器四件套 | `buildRequest` / `parse` / `classifyError` / `parseCreditsUsed` |
| 3 | `electron/services/search/chain.ts` | `PROVIDER_ADAPTERS` 注册一行 | 编排层零修改（不认识具体源） |
| 4 | `src/searchProviders.ts`（类型） | `engineSelect.settingKey` 放开为 `'zhipuEngine' \| 'doubaoModel'` | 现类型仅 `'zhipuEngine'` |
| 5 | `src/components/settings/ai/ProviderCards.tsx` | engineSelect 插槽改用 `meta.engineSelect.settingKey` 动态读写 | **顺带修复**：现在硬编码 `zhipuEngine`，「声明式插槽」名不副实（详见质量审查文档） |
| 6 | `src/global.ts` + `src/aiSettings.ts` | `AiSettings.webSearch` 增加 `doubaoModel?: string` | 深合并/白名单同步 |
| 7 | `electron/services/search/config.ts` | `webSearchProviderOptions` 透传 `{ doubao: { model } }` | 与 Firecrawl scrape 同模式 |
| 8 | `tests/doubaoProvider.test.ts` | 新建单测 | buildRequest 形态 / parse（annotations→结果）/ 错误码映射全表 |

### 3.2 请求与解析设计

- **baseUrl**：`https://ark.cn-beijing.volces.com/api/v3`（用户可改，接代理/中转）
- **model**：默认 `doubao-seed-2-1-lite-260915`（本机验证可访问；输入 0.8 元/M、输出 2.7 元/M token）。设置页下拉可选 pro（需另开通）
- **两档调用形态**（实测结论见 §一；**默认 fast**）：

  | 档位 | tools | thinking | max_output_tokens | 实测耗时 | 用途 |
  |---|---|---|---|---|---|
  | `fast`（默认） | `[{type:'web_search', max_keyword:2}]` | `{type:'disabled'}` | 2048 | **7.6s** | 日常检索，省 token |
  | `deep` | `[{type:'web_search', sources:['doubao']}]` | 不发送 | 不限 | 28~57s | 要更全来源时手动切 |

  ⚠️ **不可组合**：`sources:['doubao']` 与 `thinking:{type:'disabled'}` 同发会稳定 403（见 §一 事实 1），
  所以 deep 档**不能**带 thinking 参数，`fast` 档依赖 thinking 才有 7.6s 的速度。
- **请求体（fast 档）**：`stream:false` + 上述三项；提示词要求「列出最相关来源清单（标题+链接+一句话摘要，最多 N 条），不要长回答」——**只取引用、省 token**
- **解析**：`output[]` 中 `type==='message'` → `content[]` 中 `type==='output_text'` → `annotations[]`（`type==='url_citation'`）：
  - `title` → title；`url` → url；`summary` → snippet；`site_name` / `publish_time` 拼进 snippet 尾部（信息增强）
  - `listFound`：命中了 `output` 数组即 true（0 引用 ⇒ 模型没搜到源，按 empty 处理不熔断）
  - fast 档下发 `limit = clamp(maxResults,1,20)`（官方：插件形态支持、单次搜索最多 20 条；Custom 版忽略，故 deep 档不下发）
  - **去重**：按 `url` 去重后再按 `maxResults` 截断（实测 8 条里有 2 条完全重复）
- **creditsUsed**：优先 `usage.tool_usage.web_search`，回退 `tool_usage_details.web_search` 各值求和 —— 实测两种形态的键名**都是** `search_engine`（不是 doubao），写成固定路径会取不到
- **超时**：`meta.timeoutMs` 取 20_000（fast 实测 7.6s，留 2.5 倍余量）；deep 档会在用户手动选后才用，同 metas 下已足够（最坏 57s 由上层 20s 超时截断 → 链自动落到下一源，用户可在健康看板看到超时记录）
- **auto 链优先级**：建议 `defaultPriority=15`（Tavily 10 之后、Firecrawl 20 之前）——免费源优先、豆包作为中文质量源；用户可手动停用其他源或显式选中。**此顺序是待确认的设计决策点**
- **状态文案**：`statusLabels` 定制 `misconfigured`（未开通组件/模型）的处置建议（见下）

### 3.3 错误码映射（官方公共错误码表 → 现有 `SearchErrorKind`）

| HTTP | Ark code | kind | 面向用户 hint |
|---|---|---|---|
| 401 | `AuthenticationError` | auth | API Key 无效，请重新复制 |
| 403 | `AccountOverdueError` | quota | 火山账号欠费，请到火山交易中心充值 |
| 403 | `AccessDenied`（web search） | param | 豆包搜索组件未开通：方舟控制台 → 应用组件库 → 豆包搜索 → 开通服务 |
| 404 | `ToolNotOpen` | param | web search 未开通（控制台可直达开通） |
| 404 | `ModelNotOpen` / `InvalidEndpointOrModel.NotFound` | param | 模型未开通或 ID 不对：检查设置里的模型名 / 到控制台开通 |
| 429 | `RateLimitExceeded.*` / `ModelAccount*RateLimit*` / `ServerOverloaded` / `ModelLoadingError` | rate | 限流/过载，稍后自动重试 |
| 429 | `QuotaExceeded` | quota | 免费试用额度已用完，到方舟控制台开通/充值 |
| 500 | `InternalServiceError` | network | 服务端异常，稍后重试 |

（错误码详情：火山方舟公共错误码文档；本机实测覆盖 `ModelNotOpen` / `AccessDenied` / `ToolNotOpen` / `InvalidEndpointOrModel.NotFound` 四例。）

### 3.4 实现时注意的坑

1. **`unwrapBody` 收紧**（chain.ts）：现在把「顶层含 `error` 键」的任何响应判为失败——若某天成功体带 `error:null` 会被误伤。建议顺手改成「`error` 为真值（非 null/undefined）才拦截」。Ark 成功体暂未见 `error` 字段（待开通后确认）。
2. **成本双计**：豆包搜索=模型 token + 搜索调用费；提示词与 `max_output_tokens` 必须压制输出长度，否则每次几百 token 白花。
3. **引用条数不完全可控**：fast 档可用 `limit` 约束单次搜索召回，但一轮可能发起多次搜索（`max_keyword` 限关键词数），总条数最终仍由模型决定；`maxResults` 在 parse 侧做硬截断兜底。
4. **计费口径**：见本文开头「计费口径」表（2026-10-17 已按官方计费页核实）。注意「联网内容插件」这条产品线里，**只有头条/抖音/墨迹天气资源是 6 元/千次**；我们 fast 档走的是默认的 `search_engine` 全网资源，**每月 2 万次免费**，超出才 4 元/千次——此前「6 元/千次」是把垂类资源的价当成了联网资源的价。
5. **`limit` 参数只对插件形态生效**（Custom 版官方明文忽略）：fast 档下发 `limit = clamp(maxResults,1,20)` 已实测 200 且召回规模随之变化（官方说明「单次搜索最多可返回 20 条」）。`max_tool_calls` 放在 `tools[]` 里会被拒（`unknown field`），必须放顶层；我们不下发它（默认 3 已够，少一个不确定因素）。
6. **两档都不支持 `caching` 参数**，与 `tools` 同发返回 400——我们从未下发该字段，保持现状即可。
7. **联网内容插件限 5 QPS（账号维度）**，且开启该插件时函数调用功能不生效（我们不同时混用，无影响）。

### 3.5 实现后验证计划

1. 探测脚本（`.trellis/workspace/review-2026-10-16/probe-doubao.mjs`，不入库）重跑成功路径 → 确认响应结构与 parse 映射逐字段吻合
2. `npm run typecheck / lint / test` + 新增单测
3. Electron 内设置页「测试连接」人工核对（含未开通/开通两种态）
4. 按项目流程建 Trellis 任务（预计 M0～M1：单模块模式以下改动；涉及注册表类型与设置字段，跨渲染/主进程 → M1 偏保守）

## 四、边界与未做项

- 未实现任何代码（本轮=审查+准备）；未把 Key 写入任何入库文件
- 豆包搜索 Custom 版官方计费页原文未取得（搜索通道受限），以控制台为准
- 成功路径的响应结构（annotations 字段实际值）**待开通后**用现成脚本确认一次；设计已按官方示例为例外兜底（多候选路径解析）
