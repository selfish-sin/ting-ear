# 通用搜索源能力层 + 多源接入（Tavily / Firecrawl）+ 配额熔断

> 范围调整记录：初版 prd 只做「加 Tavily + 智谱熔断」。按用户要求扩大为**通用搜索源能力层**——注册表驱动，新增源只写元数据 + 适配器，探测/熔断/诊断/设置 UI 自动生效。风险等级 **M2**（跨层多模块、需切片编排）。

## Goal

1. **通用能力**：把联网搜索重构成「注册表 + 适配器 + 健康状态机 + 统一诊断」。以后加任何搜索源，**只加一个元数据条目 + 一个适配器文件**，不改回退链、不改 UI、不改 IPC。
2. **一次接入 2 个新免费源**：Tavily、Firecrawl（**两个 Key 用户已给，实测均可用**）。连同既有 **Ollama / DDG / 智谱** 共 **5 个源**统一可用（博查、秘塔经实测评估后由用户决定不引入，排除理由见 Background）。
3. **全流程无卡点**：从「配置 → 探测 → 日常调用 → 额度耗尽 → 限流 → 网络挂 → 全部源不可用 → 进程重启」每一个环节都有明确状态与处置措施（见「异常场景矩阵」）。
4. **智谱彻底不再阻塞**：套餐已过期且不会充值 → 注册表标 `retired`，auto 链默认不含；**代码、Key、引擎下拉全部保留**（用户原话「不是说去掉」）。

## Background

### 现状痛点（代码核实）

- `web-search-service.ts` 已 470 行，回退链是 `if/else if` 硬编码分支（ollama/zhipu/ddg），加一个源要改：`WebSearchOptions` 接口、`resolveProviderOrder`、`webSearch` 主循环、`defaultSourceType`、`WebSearchResult.provider` 联合、`search-config.ts`、`aiHandlers` 探测分支、`ToolsSection` UI、`global.d.ts`、`aiSettings` 归一化、测试 —— **10 处**，漏一处就是 bug（CONTEXT 记录过同类「单点定义」踩坑）。
- 智谱套餐 2026-10-02 过期，账户无余额：现在每次联网搜索**最坏等 40s**（cascade 4 引擎 × 10s 超时）才落 DDG。
- `zhipuSearch` 抛的错**丢掉了 `error.code`**，无法区分「额度耗尽 / Key 无效 / 参数错 / 限流」→ 无法采取不同处置。
- 09-17 任务 prd 写过「不做引擎健康缓存，因为额度耗尽无官方错误码、识别不可靠」——**该判断已被官方错误码表推翻**。

### 七个源的事实（2026-10-04 官方文档核实）

| 源 | 端点 / 鉴权 | 免费额度 | 中文 | 响应形态 | 采纳 |
|---|---|---|---|---|---|
| **Tavily** | `POST api.tavily.com/search`，`Bearer tvly-…` | **1000 credits/月**，无卡，每月 1 日重置；`basic`=1 credit、`advanced`=2 | 中（索引偏英文国际站） | `{results:[{title,url,content,score}], response_time, request_id, usage?}` | ✅ 已给 Key |
| **Firecrawl** | `POST api.firecrawl.dev/v2/search`，`Bearer fc-…`（**无 Key 也能搜**，限速更低） | **1000 credits/月**，无卡；**Search = 2 credits / 10 条** → ≈500 次/月；限速 **10 次/分**、2 并发 | 中（`country: CN` 可定向） | `{success, data:{web:[{url,title,description,position}], news, images}, creditsUsed, id, warning}` | ✅ 已给 Key |
| **秘塔 Metaso** | `POST metaso.cn/api/v1/search`，`Bearer` | 扫码免费领额度；¥0.03/次 | 中（标题准、摘要缺失） | `{credits, webpages:[{title,link,snippet,position,date,authorityDomain,authorityType}], total}`（实测） | ❌ **实测后排除**（见下） |
| Ollama Cloud | `POST ollama.com/api/web_search` | 用户已有 Key | 弱 | `{results:[{title,url,content}]}` | ✅ 保留 |
| DuckDuckGo | `lite.duckduckgo.com/lite/`（HTML 解析） | 免费无限无 Key | 中 | HTML | ✅ 保留（唯一完全免 Key 兜底） |
| 智谱 | `POST open.bigmodel.cn/api/paas/v4/web_search` | **套餐已过期，不会再充值** | 强 | `HTTP 200 + {error:{code,message}}` 双层错误 | ⚠️ 标 `retired`，代码保留 |
| ~~Brave Search~~ | — | 2026-02 起免费层 = $5/月 credit | — | — | ❌ **需绑卡 + 必须公开署名否则 credit 失效** |
| ~~Serper / SerpAPI~~ | — | 一次性 / 无商用授权 | — | — | ❌ 不满足「长期够用」 |
| ~~Google CSE~~ | — | 100/天 | — | — | ❌ 已停新签，2027-01 关停 |
| ~~SearXNG 自建~~ | — | — | — | — | ❌ 需部署，超出范围 |
| ~~博查 Bocha~~ | `api.bochaai.com/v1/web-search` | ¥0.036/次，预充值 | 强 | `{webPages:{value:[…]}}` | ❌ **用户决定不引入**（3 个新源 + DDG 兜底已足够） |
| ~~Firecrawl MCP（`mcp.firecrawl.dev/v2/mcp-oauth`）~~ | OAuth 2.1（WorkOS） | — | — | MCP tools | ❌ **项目 `mcp-host.ts` 只有 stdio + 简化 http，无 OAuth 授权/token 刷新基础设施**；REST + `fc-` Key 已覆盖其全部能力 |

**秘塔排除理由（实测 + 用户判断「太贵、不好用」）**
1. **按条计费**：`size=3` 回 `credits:3` → 1 分/条，比 Tavily 的 1 credit/次（一次拿 10 条）贵一个量级
2. **摘要常缺失**：实测 3 条里 **2 条 `snippet` 长度为 0**，且 `authorityDomain`/`authorityType` 为空 → 结果只剩标题+链接，对上下文注入价值低
3. **标题质量一般**：返回多为营销号内容（实测「王炸车型与技术突破」类），不如 Tavily 的权威站点命中
4. Key 已废弃不用（用户决定）——**保留在本次实测记录里，避免以后重复评估**

### 实测事实（2026-10-04，三个 Key 全部有效，各打 1 次最小请求；查询「新能源汽车 市场 2026」）

| 源 | 实测响应 | 实测计费 | 实测中文质量 |
|---|---|---|---|
| **Tavily** | `{query, results:[{url,title,content,score,raw_content,id}], response_time, usage}` | `usage:{credits:1}`（`basic`，1 credit/次） | **优秀**：score 0.89–0.91，人民网 / QuestMobile / MarkLines；`content` 922–3430 字符，**可直接注入上下文** |
| **Firecrawl** | `{success:true, data:{web:[{url,title,description,position}]}, creditsUsed, id}` | `creditsUsed:2`（limit=3 → 按「2 credits / 10 results」向上取整 = 1 档） | **可用**：`country:'CN'` 生效（中国站点）；但 `description` 仅 84–485 字符，**信息量偏少** |

**实测得出的两条设计约束**
1. **Tavily 排 auto 链第一**（推翻"索引偏英文"的判断）：中文质量最好、1 credit/次拿 10 条、内容长可直接注入
2. **低信息量结果必须处置**（源自秘塔实测的 2/3 条空摘要，Firecrawl 的短 description 同理）：不能把空/极短摘要当正常结果注入（`text-budget` 会白占配额）。策略：`snippet` 为空时用 `title` 兜底并标记低信息量；**若某源全部条目都低信息量，视为「低质量」让链推进下一源**（记 `low-quality` 诊断，不算失败、不算额度浪费）

### 关键错误语义（决定处置措施）

- 智谱（业务码）：`1113` 欠费 / `1309` 套餐到期 / `1311` 无模型权限 / `1314` 企业套餐失效 / `1315` Key 类型不匹配 / `1220` 无权访问 / `1000 1001 1003` 鉴权 / `1210~1215` 参数 / `1221 1222` API 下线 → **不可重试**；`1302 1305` 限流 / `1200`/5xx / 网络超时 → 可重试
- Tavily（HTTP）：`432` Plan Limit Exceeded / `433` PayGo 超限 / `401` Key 无效 → **不可重试**；`429` 限流（带 `retry-after`） → 可重试、短暂
- Firecrawl（HTTP）：**`402` Insufficient credits**（额度耗尽）/ `401` Invalid token → **不可重试**；`429` 限流或并发上限（带 `Retry-After`） → 可重试
- 通用：未知码默认**可重试**（宁可多等一次，不误熔断）

## Requirements

### R1 源注册表（单点，跨层共享）

- `src/searchProviders.ts`（渲染层与主进程共用，纯元数据无依赖）：
  - `SearchProviderId = 'tavily' | 'firecrawl' | 'ollama' | 'ddg' | 'zhipu'`
  - 每个源一条 `SearchProviderMeta`：`id` / `label` / `docsUrl` / `keyUrl`（申请入口）/ `auth: 'bearer'|'none'|'optional'|'engine-list'` / `defaultBaseUrl` / `needsBaseUrl` / `capability: { maxResults, timeRange?, topic?, geo? }` / `quota: { freeNote, unitCost, resetNote? }` / `lang: 'zh'|'en'|'any'` / `status: 'ready'|'retired'` / `defaultPriority`（auto 链次序）
  - 派生函数：`orderedProviders(status: Record<id, ProviderStatus>): SearchProviderMeta[]`（跳过 `retired` 与不可用源，供 auto 链与 UI 顺序共用，**顺序只定义一次**）
- 智谱 `status: 'retired'`，meta 里写明「套餐已于 2026-10-02 到期；搜索仅支持按量付费」，UI 归入「已停用渠道」折叠区。

### R2 配置模型通用化 + 向后兼容

- 新增 `AiSettings['webSearch']['providers']: Partial<Record<SearchProviderId, { apiKey?: string; baseUrl?: string; enabled?: boolean }>>`
- **迁移**：`migrateLegacyWebSearch()` —— 读旧平铺字段（`zhipuApiKey/zhipuBaseUrl/zhipuEngine/ollamaApiKey/ollamaBaseUrl`）→ 写入 `providers`；旧字段**继续可读**（一个版本内），不破坏已有用户配置
- 新源只需在注册表加一条，`mergeAiSettings` 自动补默认（**不再为新源改归一化代码**）
- `backend` 语义扩展：`'auto' | 'none' | SearchProviderId`（旧的 `'zhipu'|'ollama'|'ddg'` 天然仍是合法源 id，无需迁移）

### R3 统一适配器层（新增源的唯一必写代码）

- `electron/services/search/adapters/<id>.ts`，每个导出：
  - `defaults`：默认 baseUrl / 超时（`timeoutMs` 8–12s）/ 最大条数
  - `buildRequest(query, maxResults, config)` → `{ url, method, headers, body }`
  - `classifyError(status, body)` → `{ kind, code?, message, retryable }`
  - `parse(raw, maxResults)` → `WebSearchResult[]`（**必须纯函数、可单测、必须容错**）
- 现有 `ollamaSearch` / `ddgSearch` / `zhipuSearch` **迁进同一形状**（`parse` 复用已存在的纯函数 `mapOllamaResults` / `parseDdgLite` / `mapZhipuSearchResults`；`classifyUrlType` 提到适配器公共 util）
- 各源 `parse` 用**多候选字段路径**（Tavily `results` / Firecrawl `data.web`；再兜 `data` / `items` / `results` / `list`），防服务商改结构；解析到 0 条但响应 200 时记 `parse-failed` 便于诊断
- **低信息量处置（秘塔/实测空摘要 + Firecrawl 短 description）**：`snippet` 为空时用 `title` 兜底并标记低信息量；**若某源全部条目都低信息量，视为「低质量」而非成功** → 记 `low-quality` 并让链推进下一源（避免空摘要占满 `text-budget` 配额）

### R4 健康状态机 + 熔断（每源）

- `electron/services/search/health.ts`：
  - `ProviderStatus = 'unknown' | 'ready' | 'no-key' | 'quota-exhausted' | 'auth-failed' | 'misconfigured' | 'rate-limited' | 'low-quality' | 'failed' | 'retired' | 'parse-failed'`
  - 状态存 `Map<SearchProviderId, { status, at, httpStatus?, code?, message?, hint, retryAfterMs? }>`，**进程内**，重启即清（充值/升级 Key 后重启自动恢复，不需要「清除按钮」）
  - 熔断 TTL：`quota-exhausted`/`auth-failed`/`misconfigured` → **本次进程永久**；`rate-limited` → `retry-after` 或 60s；`failed`（网络/超时）→ 5min；`parse-failed` → 10min
  - **半开**：熔断期过后允许一次试探（成功即回 `ready`）
  - 智谱：auto 链永不进入；显式选择时**照打**并返回可读 hint（不假装可用、也不静默）
- 每个源附**用户可执行的中文处置建议 `hint`**（例：Tavily 432 →「免费额度已用完（每月 1 日重置），或到 Tavily 控制台升级」；Firecrawl 402 →「免费额度已用完（每月刷新 1000 credits），或升级 Hobby」；智谱 →「套餐已过期，搜索仅支持按量付费」）

### R5 统一编排（回退链重写）

- `electron/services/search/chain.ts`：
  - `backend='auto'` → `orderedProviders()` 顺序，**逐个串行尝试**，跳过 `no-key`/熔断中/`retired`/手动 `enabled===false`
  - `backend='<id>'` → 先该源，失败落 DDG（若该源就是 DDG 则不重复）
  - **每次尝试独立超时**（源级 `timeoutMs`），**首个有结果即返回**（不并发打满付费额度）
  - 全部失败 → 抛**逐源可读错误**：`联网搜索全部失败：tavily=额度耗尽(432)；firecrawl=Key 无效(401)；ddg=网络超时`（禁止静默返回空）
  - 每次尝试写一条诊断进 `logs.json`：`provider / status / httpStatus / durationMs / resultCount / hint / creditsUsed?`
- `WebSearchResult` 统一形态：`provider`(源 id) / `sourceType`(域名分类) / `snippet` / `providerDetail?`（智谱引擎名等子渠道）/ `fetchedAt`；下游（工具痕迹、`EvidencePanel`、`SourceLists`、`[W1]` 引用、aux 综合）**不改**

### R6 统一探测（测试连接）

- `ai:websearch:test` 改为按**源 id** 探测（不再枚举渠道）：走适配器直调，**不走回退链**（Key 填错不能被 DDG 兜底成假绿灯）
- 返回结构化诊断：`{ ok, providerId, status, httpStatus?, code?, durationMs, resultCount, samples, hint? }`（`engine?` 保留给智谱子渠道）
- **新增「全部测试」**：并发探测所有 `enabled` 且有 Key 的源 → 一次给全表状态（这是"全流程无卡点"的用户入口）
- Firecrawl 特例：**未填 Key 也允许测试**（走免 Key 限速档），徽标显示「未配置（可免 Key 使用，限速更低）」

### R7 通用设置 UI

- 「设置 → 工具 → 网页（外部搜索）」改为**源卡片列表**（按 `orderedProviders` 自动渲染，新增源零 UI 改动）：
  - 每卡：名称 + 免费额度/单价说明 + Key 输入（密码框 + 显示切换）+ BaseUrl（`needsBaseUrl` 才显示，折叠在「高级」里）+ 「申请 Key」外链 + 「文档」外链 + 「测试」按钮 + 状态徽标
  - 徽标文案：`可用 · 5 条 · 820ms` / `额度耗尽` / `Key 无效` / `未配置` / `限流，稍后重试` / `已停用（套餐过期）`；徽标下挂一行 hint
- 顶部：搜索后端选择（自动切换 / 逐源 / 关闭）+ 「全部测试」按钮 + auto 链顺序说明（把 `orderedProviders` 结果渲染成人话）
- 智谱卡进「已停用渠道」折叠区，Key 与引擎下拉**原样保留**

### R8 智谱退役但保留

- `zhipuEngine` 下拉、`zhipuSearchCascade`、`normalizeZhipuCount`、prd/单测**全部保留**
- `zhipuSearchCascade` 遇 `retryable: false` 错误立即 break（不再试剩余引擎）→ 顺带把「最坏 40s」降到「单次 10s 内失败即止」
- 智谱错误改为抛带 `code` 的结构化错误（走 R3/R4 统一分类），显式选中时 UI 显示「套餐已过期」hint

### R9 成本护栏（Firecrawl 特有，必须做）

- Firecrawl `scrapeOptions` 会**按页额外计费**（1 credit/页，JSON 格式再 +4/页）→ **默认不抓正文**，只用 `description`（2 credits/10 条）；设置里提供「抓取正文（更贵、上下文更全）」开关，**默认关**，开启时 UI 明示单次成本与月度上限估算
- Tavily 固定 `search_depth: 'basic'`（1 credit），`advanced`（2 credits）**不开放**
- 全局：auto 模式每次只打**一个**付费源（首个成功即停），不并发；诊断日志记录每源 `creditsUsed`（Tavily 回 `usage.credits`、Firecrawl 回 `creditsUsed`）

### R10 全流程通用化守则（写进 spec）

- 「加一个搜索源」的标准动作固定为：注册表加 1 条元数据 → `adapters/` 加 1 个文件 → 单测加 1 组。**禁止**为新源修改 `webSearch` 主循环 / IPC / UI（除注册表外），由架构守则 + code review 检查
- 密钥零入库：Key 只落本机 `settings.json`；日志与错误消息中 Key **打码**（`tvly-…rvUUS`）

## 异常场景矩阵（"绝大多数情况都考虑到"的落点）

| # | 场景 | 系统行为 | 用户可见 |
|---|---|---|---|
| 1 | 某源未填 Key | `no-key`，auto 链跳过（Firecrawl 例外：可免 Key 低速跑） | 徽标「未配置」+ 申请入口；不报错、不等待 |
| 2 | Key 填错/失效（401/403/1000） | 熔断到本次运行，`auth-failed` | 徽标「Key 无效」+ hint；对话照常落下一源 |
| 3 | 套餐/额度耗尽（Tavily 432/433、Firecrawl **402**、智谱 1113/1309） | 熔断到本次运行，`quota-exhausted` | hint 写明「每月重置日 / 充值后重启应用恢复」 |
| 4 | 限流（Tavily 429、Firecrawl 429、智谱 1302） | **不熔断**，读 `Retry-After`；本次落下一源 | 徽标「限流，稍后重试」；日志带 retryAfterMs |
| 5 | 网络超时 / DNS 挂了 | 源级 `timeoutMs`（8–12s）超时 → 落下一源；连续失败 5min 熔断 | 错误里点名是哪个源超时 |
| 6 | 返回 0 条 | 落下一源；`ok:true + resultCount:0` 与「失败」区分（现有 warn 态语义） | 「0 条」徽标（黄）而非「失败」（红） |
| 7 | 响应结构变更 / 脏数据 | parse 层多候选容错；解析到 0 条记 `parse-failed` | hint「接口返回结构异常，可能是服务商变更」 |
| 7b | **返回结果但摘要全空/极短** | 记 `low-quality` + 空摘要用 title 兜底；**不算成功**，让链推进下一源 | 徽标「结果质量低（无摘要）」，不占用上下文配额 |
| 8 | 全部源不可用 | 抛逐源可读错误（不静默空数组） | 工具卡/错误区显示每个源的 kind + 建议 |
| 9 | 用户中途取消 | `AbortError` 直接上抛，不重试不换源 | 无 |
| 10 | 进程重启 | 熔断清空（半开试探） | 徽标回到 `unknown`/真实状态 |
| 11 | 智谱被显式选中但已过期 | 照打一次，失败给「套餐已过期」hint | 明确原因，不假装可用 |
| 12 | DDG 也不可达 | 全链错误可读（最后一个源也点名） | 同 #8 |
| 13 | 免费额度被单次高频烧穿 | auto 每次只打一个付费源（首个成功即停），不并发；Firecrawl 不默认抓正文 | 诊断日志可见每源消耗 |
| 14 | 旧配置文件（无 `providers`） | `migrateLegacyWebSearch` 懒迁移，不丢 Key | 设置页正常显示已迁移值 |
| 15 | Key 泄露风险 | 不入库；日志打码 | — |
| 16 | 某源一直没配 Key | 状态 `no-key`，auto 链跳过，UI 折叠「未配置」 | 不阻塞其他源使用 |
| 17 | 服务商涨价/改免费额度 | meta 里 `quota.freeNote` 单点更新 + UI 展示 | 决策写在一处，不散落文案 |

## Acceptance Criteria

- [ ] 设置 → 工具 → 网页：源卡片自动列出 5 个源（2 新 + Ollama/DDG/智谱），新增源无需改 UI 代码（验收方式：注册表加测试用假源，卡片自动出现）
- [ ] 填入 Tavily Key → 「测试」→ 徽标「可用 · N 条 · xxms」；`logs.json` 有 `provider=tavily` 诊断
- [ ] 填入 Firecrawl Key → 「测试」→ 可用；**未填 Key 也能测**（免 Key 档，徽标提示限速更低）
- [ ] **若某源全部条目摘要为空/极短**，徽标显示「结果质量低」且不算成功
- [ ] 两个源分别真机打一次中文查询「新能源汽车 市场 2026」，标题与链接均中文（Tavily 内容长度 ≥ 500 字符）
- [ ] 「全部测试」一次给出所有已配置源的状态表
- [ ] 真机：智谱 Key 保留但套餐过期 → auto 搜索**不再等 40s**（单次 ≤10s 内失败即落下一源），`logs.json` 可见 `quota-exhausted` 与 hint
- [ ] 真机：连续两次联网搜索，第二次**不重复打**已熔断源（诊断日志可见 skipped 原因）
- [ ] 真机：Tavily / Firecrawl 中文查询可用（若结果明显偏英文 → 记录并按 R5 调整 `defaultPriority`）
- [ ] 单测：`orderedProviders`（跳过 retired/no-key/熔断，顺序单点）、各适配器 `parse`（脏数据/缺字段/超量截断）、各适配器 `classifyError`（不可重试/可重试/未知默认可重试）、健康状态机 TTL 与半开、`chain` 编排（显式/auto/全失败可读错误/Abort 上抛）、`migrateLegacyWebSearch`（旧字段 → providers）、Firecrawl 402→quota/429→rate、Key 打码
- [ ] 架构守则验收：`rg` 确认 `webSearch` 主循环 / `aiHandlers` 探测分支 / `ToolsSection` 里**没有**任何 `if (provider === 'tavily')` 之类按源 id 的硬编码分支（新增源只出现在注册表与 `adapters/`）
- [ ] `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿
- [ ] 密钥零入库：`git diff` 全量不含 `tvly-` / `fc-` / 秘塔 / 博查 Key 明文

## IPC / 契约变化

- **无新增 IPC 通道**，但 `ai:websearch:test` 契约升级（三方同步：`electron/preload.ts` ↔ `src/global.d.ts` ↔ `electron/ipc/aiHandlers.ts`）：
  - 入参 `backend: SearchProviderId | 'semantic-scholar' | 'sciverse' | 'all'`（加 `'all'` 支持「全部测试」；论文源不在注册表内，保持独立枚举）
  - 返回体：新增 `providerId` / `status: ProviderStatus` / `httpStatus?` / `code?` / `hint?`；**移除** `engine?` 语义（改为并入 `providerDetail`），保留 `engine?` 一个版本做兼容
- `AiSettings['webSearch']`：新增 `providers`；旧平铺字段标 `@deprecated`（仍读）
- `WebSearchResult['provider']`：`string`（不再硬编码联合，源 id 由注册表约束）——避免每加一源改联合类型

## 不做项

- **不删任何智谱代码**：引擎下拉 / cascade / `normalizeZhipuCount` / prd / 单测全留（用户明确「不是说去掉」）
- **不做 Firecrawl MCP（`mcp.firecrawl.dev/v2/mcp-oauth`）**：项目无 OAuth 授权/token 刷新基础设施，REST 已覆盖能力
- 不做语言/意图路由（中文问题优先中文源）——注册表**预留** `lang` 与编排 hook，第一版按 `defaultPriority` 固定顺序（用户「用得也不多」，避免过度设计）
- 不做 Brave / Serper / SerpAPI / Google CSE / SearXNG / **博查 / 秘塔**（理由见 Background 表，含实测数据）
- 不做额度累计面板、剩余额度查询（各平台口径不一且不准）；只做「单次消耗可见（`creditsUsed`）+ 状态徽标」
- 不做熔断状态持久化 / 手动清除按钮（重启即恢复）
- 不做把新源暴露成**独立工具**给模型（`web_search` 工具内部换 provider，工具池与提示词不动）
- 不改论文源（Semantic Scholar / SciVerse）、不改 MCP、不改书内检索、不改 `text-budget`

## 风险与回滚

- **服务商改响应结构**：各源 parse 层多候选容错 + `parse-failed` / `low-quality` 状态可诊断；回滚点 = 单个适配器文件
- **Firecrawl 成本失控**：抓正文会按页计费 → R9 默认关 + 开关明示成本；只用 description 时 2 credits/10 条（≈500 次/月）
- **Tavily/秘塔中文质量**：实测 Tavily 中文优秀（已排第一）；顺序仍可调（`defaultPriority` 单点），Firecrawl `country:CN` 可作中文补位
- **大范围重构回归面**：回退链、探测、设置 UI、日志、工具痕迹引用都受影响 → 切片切分保证每片可独立 `git revert`；旧平铺字段保留可读，旧配置零风险
- **Key 泄露**：Tavily + Firecrawl Key 已在对话中出现 → 只入本机 settings、不入库；建议用户轮换
- 回滚粒度：S1~S6 独立 commit；S3（适配器层）风险最高——若不可控，可只做 S1/S2（注册表 + 熔断）不做通用适配器重构，保留硬编码 if/else（Tavily/Firecrawl 各一条分支）

## 切片（= commit 顺序，M2 需逐切片执行不跳）

| 切片 | 内容 | 门禁 |
|---|---|---|
| **S1** | `src/searchProviders.ts` 注册表（5 源）+ `webSearch.providers` 配置模型 + `migrateLegacyWebSearch` 懒迁移 + `mergeAiSettings` 通用化 | 单测（注册表派生 + 迁移）· typecheck |
| **S2** | `electron/services/search/health.ts` 状态机 + 熔断 TTL + 半开 + hint 文案单点 + 错误分类合并进来 | 单测（TTL/半开/分类表）· test:one |
| **S3** | 适配器层骨架 + 既有 3 源迁移（ollama/ddg/zhipu）+ `chain.ts` 编排重写，**主循环零按源硬编码** | 单测（各 parse/classify/编排）· test:one · typecheck |
| **S4** | **Tavily + Firecrawl 适配器**（两个 Key 用户已给，可立即真机；含 402/429 分类、`country:CN`、低信息量处置） | 单测（各 parse/classify，含 402/429/低信息量）· 真机各打一次 |
| **S5** | 探测升级（按源 id + `'all'` 全部测试 + 结构化诊断）+ 设置 UI 源卡片自动渲染 + 智谱退役折叠区 + 成本开关 + typecheck/lint/test/build 全绿 + 亲测 6 场景 | 全量门禁 + 真机亲测 |

依赖：S3←S1/S2；S4←S3；S5←S4。任一验收不过先 STOP 分析，不跳片。
