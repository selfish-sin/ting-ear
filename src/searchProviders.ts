/**
 * 联网搜索源注册表（**单点定义**，渲染层与主进程共用）。
 *
 * 为什么独立于 `web-search-service.ts`：
 * - 渲染层需要源的「元数据」（label / 免费额度 / 申请入口 / 顺序）来渲染设置页与状态徽标，
 *   但**不需要实现**（axios 调用链）。元数据放这里（纯数据、无依赖），实现放
 *   `electron/services/search/providers/<id>.ts`。
 * - 目标：新增一个搜索源 = 注册表加 1 条元数据 + 适配器加 1 个文件，
 *   **不改回退链主循环 / 不改 UI 结构 / 不改 IPC**。
 *
 * ⚠️ 禁止在本文件 import axios 或任何主进程模块（会污染渲染层 bundle）。
 */

/** 搜索源 id。**新增源在这里加一个成员 + 下面注册表加一条元数据。 */
export type SearchProviderId = 'tavily' | 'firecrawl' | 'ollama' | 'ddg' | 'doubao'

/** 探测后端 id（论文源不在注册表内，走独立链路） */
export type SearchProbeBackend = SearchProviderId | 'semantic-scholar' | 'sciverse'

/** 「全部测试」的伪后端：一次探测所有已配置源 */
export type SearchProbeTarget = SearchProbeBackend | 'all'

/**
 * 单源健康状态。**处置动作由 `electron/services/search/health.ts` 按状态分派**，
 * 渲染层只负责展示（徽标文案在 meta.hintLabels 里单点维护）。
 */
export type ProviderStatus =
  /** 未探测过 */
  | 'unknown'
  /** 上次探测/调用成功 */
  | 'ready'
  /** 没配凭据（DDG 这类免 Key 源不会是这个状态） */
  | 'no-key'
  /** 额度/套餐耗尽：改了配置才会变 → 熔断到本次进程 */
  | 'quota-exhausted'
  /** Key 无效/被撤销 */
  | 'auth-failed'
  /** 端点/参数配置错（如 baseUrl 写错、引擎枚举失效） */
  | 'misconfigured'
  /** 瞬时限流，读 Retry-After，不熔断 */
  | 'rate-limited'
  /** 有结果但摘要全空/极短，信息量不足（不算失败，让链推进下一源） */
  | 'low-quality'
  /** 网络失败/超时/5xx */
  | 'failed'
  /** 已停用（保留配置与代码，不再进 auto 链） */
  | 'retired'
  /** 响应结构异常，解析不到条目（服务商可能改了结构） */
  | 'parse-failed'

/** 源凭据配置（落 `webSearch.providers[sourceId]`） */
export interface SearchProviderConfig {
  apiKey?: string
  baseUrl?: string
  /** 手动关闭该源（auto 链跳过） */
  enabled?: boolean
  /**
   * 用户自定义排序权重（**覆盖** `meta.defaultPriority`，升序）。
   * 缺省/null = 跟随注册表默认顺序。UI 通过它实现「上移/下移」，
   * 与可用性判定完全解耦——排序只影响先后顺序，不影响用不用。
   */
  priority?: number
}

/**
 * 渠道凭据表。**键是 `ChannelId`**：内置源与自定义渠道共用同一张表、同一套顺序，
 * 这样「上移/下移」「启用/停用」对两类渠道行为完全一致。
 */
export type SearchProviderConfigs = Partial<Record<ChannelId, SearchProviderConfig>>

/** 健康快照（主进程 health 状态机的对外投影；判定 auto 链与徽标都用它） */
export interface ProviderHealthSnapshot {
  status: ProviderStatus
  /**
   * 熔断到期时间戳（ms）。**判定必需字段**（瞬时状态到期后半开重试）；
   * UI 渲染徽标时忽略它，只用 `status`。
   */
  until?: number
  httpStatus?: number
  code?: string
  message?: string
  hint?: string
  retryAfterMs?: number
  creditsUsed?: number
  durationMs?: number
  at?: number
}

/** 徽标文案（UI 单点维护，避免同一状态在多处各写一份文案） */
export interface ProviderStatusLabels {
  /** 徽标主文案 */
  badge: string
  /** 徽标色调：ok=绿 / warn=黄 / bad=红 / idle=灰 */
  tone: 'ok' | 'warn' | 'bad' | 'idle'
  /** 徽标下方的处置建议 */
  hint: string
}

/**
 * 可被设置页「声明式下拉插槽」读写的 `webSearch` 字段名白名单。
 * 新增一种下拉（第三个插槽）在这里加一个成员即可，UI 无需改动。
 */
export type SearchSelectSettingKey = 'doubaoModel' | 'doubaoMode'

/** 下拉插槽的元数据（label / 落库字段名 / 选项） */
export interface SelectSlotSpec {
  label: string
  /** 落到 `AiSettings.webSearch` 上的字段名 */
  settingKey: SearchSelectSettingKey
  options: Array<{ value: string; label: string }>
}

/** 可被设置页「声明式开关插槽」读写的 `webSearch` 字段名白名单 */
export type SearchToggleSettingKey = 'firecrawlScrape'

/** 自定义渠道 id 前缀：内置源与自定义渠道用同一套顺序/健康机制，靠前缀区分 */
export const CUSTOM_CHANNEL_PREFIX = 'custom:'

/** 渠道 id = 内置源 id 或 `custom:<uuid>` */
export type ChannelId = SearchProviderId | string

/**
 * 用户自定义渠道（**运行时可增删，不需要改代码**）。
 *
 * 内置源是「注册表 + 适配器」写死的，新增得改代码发版；自定义渠道把这套能力
 * 开放给用户：填一个 HTTP 请求模板（含 `{query}` 占位）+ 结果字段路径，
 * 就能接自建 SearXNG、公司内网检索网关、任何返回 JSON 的搜索 API。
 */
export interface CustomSearchChannel {
  /** 形如 `custom:<id>`，由 UI 生成 */
  id: string
  label: string
  method: 'GET' | 'POST'
  /** 请求地址，可含 `{query}` / `{maxResults}` 占位 */
  url: string
  /** 额外的请求头（Bearer 鉴权走 `apiKey` 字段，避免手写模板出错） */
  headers?: Record<string, string>
  /** POST 的 JSON 模板字符串，可含 `{query}` / `{maxResults}` 占位；GET 时忽略 */
  body?: string
  apiKey?: string
  enabled?: boolean
  /** 排序权重（与内置源共用一把尺子） */
  priority?: number
  /** 结果数组的点路径（`data.results`）；空 = 响应体本身是数组 */
  resultPath?: string
  /** 单条结果的字段点路径 */
  titlePath?: string
  urlPath?: string
  snippetPath?: string
  timeoutMs?: number
}

/** 自定义渠道 → 与内置源同形状的元数据（顺序/健康/UI 三处共用） */
export function buildCustomMeta(channel: CustomSearchChannel): SearchProviderMeta {
  return {
    id: channel.id,
    label: channel.label || '自定义渠道',
    description: '用户自定义 HTTP 检索渠道',
    docsUrl: '',
    auth: channel.apiKey ? 'bearer' : 'none',
    defaultBaseUrl: channel.url,
    needsBaseUrl: false,
    timeoutMs: channel.timeoutMs || 15_000,
    quota: { freeNote: '自定义渠道：成本取决于你接的服务', unitCost: '按该服务自己的计费' },
    capability: { maxResults: 10 },
    lang: 'any',
    status: 'ready',
    defaultPriority: typeof channel.priority === 'number' ? channel.priority : 50
  }
}

export function isCustomChannelId(id: string): boolean {
  return id.startsWith(CUSTOM_CHANNEL_PREFIX)
}

export interface SearchProviderMeta {
  id: ChannelId
  label: string
  /** 一句话说明这个源强在哪 */
  description: string
  docsUrl: string
  /** 申请 / 管理 Key 的入口（免 Key 源省略） */
  keyUrl?: string
  /**
   * 鉴权方式：
   * - bearer：`Authorization: Bearer <key>`
   * - none：完全免 Key
   * - optional：可免 Key 用（限速更低）
   * - engine-list：不走独立 Key，回退到引擎列表里找同厂 Key（智谱）
   */
  auth: 'bearer' | 'none' | 'optional' | 'engine-list'
  defaultBaseUrl: string
  /** BaseUrl 是否允许用户改（自建网关/代理才需要） */
  needsBaseUrl: boolean
  /** 源级超时（ms）：每次尝试独立计时，不与其他源叠加 */
  timeoutMs: number
  quota: {
    /** 免费额度说明，直接展示给用户 */
    freeNote: string
    /** 单次成本（用于「省着点用」的提示） */
    unitCost: string
    /** 重置周期 */
    resetNote?: string
  }
  capability: {
    /** 单次最多返回条数 */
    maxResults: number
    /** 支持时间范围过滤 */
    timeRange?: boolean
    /** 支持 topic 分类（news 等） */
    topic?: boolean
    /** 支持地区定向（Firecrawl 的 country:CN） */
    geo?: boolean
  }
  /** 结果语言倾向（第一版只用于展示与将来路由，预留） */
  lang: 'zh' | 'en' | 'any'
  /** ready=正常参与 auto 链；retired=保留配置与代码但不进 auto 链 */
  status: 'ready' | 'retired'
  /** auto 链顺序（升序）。**顺序只在这里定义一次**，chain 与 UI 共用派生结果 */
  defaultPriority: number
  /** 免 Key 也能用（仅限速更低） */
  worksWithoutKey?: boolean
  /** 停用原因（status=retired 时展示） */
  retiredNote?: string
  /**
   * 抓正文开关（成本敏感源）：开启会按页额外计费。
   * 渲染层据此渲染开关，chain 据此决定是否传 scrapeOptions。
   */
  scrapeOption?: {
    label: string
    costNote: string
    /** 落到 `AiSettings.webSearch` 上的字段名（UI 按它读写，不认具体源） */
    settingKey: SearchToggleSettingKey
  }
  /**
   * 子渠道下拉（如智谱四个引擎、豆包的模型档位）。
   * 声明式交给设置页渲染——避免 UI 里出现 `if (id === 'doubao')` 这类按源硬编码。
   */
  engineSelect?: SelectSlotSpec
  /** 第二个下拉插槽（豆包用它选调用档位）；渲染逻辑与 engineSelect 完全相同 */
  modeSelect?: SelectSlotSpec
  /** 各健康状态的徽标文案（缺省用 PROVIDER_FALLBACK_LABELS） */
  statusLabels?: Partial<Record<ProviderStatus, ProviderStatusLabels>>
}

/** 状态 → 徽标文案兜底（源未单独定制时用） */
export const PROVIDER_FALLBACK_LABELS: Record<ProviderStatus, ProviderStatusLabels> = {
  unknown: { badge: '未探测', tone: 'idle', hint: '点「测试连接」验证该源' },
  ready: { badge: '可用', tone: 'ok', hint: '' },
  'no-key': { badge: '未配置', tone: 'idle', hint: '填入 API Key 后自动生效' },
  'quota-exhausted': { badge: '额度耗尽', tone: 'bad', hint: '免费额度已用完，充值或等重置' },
  'auth-failed': { badge: 'Key 无效', tone: 'bad', hint: '重新复制 API Key' },
  misconfigured: { badge: '配置错误', tone: 'bad', hint: '检查接口地址与参数' },
  'rate-limited': { badge: '限流，稍后重试', tone: 'warn', hint: '请求太频繁，稍后再试' },
  'low-quality': { badge: '结果质量低', tone: 'warn', hint: '返回了结果但摘要缺失，已自动换源' },
  failed: { badge: '调用失败', tone: 'bad', hint: '网络或服务端异常，稍后重试' },
  retired: { badge: '已停用', tone: 'idle', hint: '保留配置，不再自动使用' },
  'parse-failed': { badge: '返回结构异常', tone: 'bad', hint: '接口返回结构变了，可能是服务商改版' }
}

/**
 * 搜索源注册表（auto 链顺序 = `defaultPriority` 升序）。
 *
 * 事实依据（2026-10 官方文档 + 本机 Key 实测，见任务 prd）：
 * - Tavily：1000 credits/月、免卡、1 credit/次；**中文实测优秀**（人民网/QuestMobile/MarkLines）
 * - Firecrawl：1000 credits/月、免卡；search 2 credits/10 条；`country:CN` 定向可用；可免 Key
 * - 智谱：套餐已过期且不打算充值 → retired（代码与 Key 配置保留，将来充值即恢复）
 */
/** 豆包可用模型（本机实机验证：`lite` 可访问，其余需在方舟控制台开通后才不报 ModelNotOpen） */
const DOUBAO_MODEL_OPTIONS = [
  { value: 'doubao-seed-2-1-lite-260915', label: 'doubao-seed-2-1-lite（默认 · 本机验证可访问）' },
  { value: 'doubao-seed-2-1-pro-260915', label: 'doubao-seed-2-1-pro（需另开通 · 更贵）' },
  { value: 'doubao-seed-2-1-turbo-260915', label: 'doubao-seed-2-1-turbo（需另开通 · 更快）' }
]

/**
 * 豆包调用档位。实测耗时差 4~7 倍（`docs/doubao-search-integration-prep-2026-10-16.md` §一）：
 * - fast：联网内容插件 + 禁思考 → **7.6s**、output 342 token
 * - deep：豆包搜索 Custom 版（思考必须留着，否则 403）→ 28~57s、8 条引用
 */
const DOUBAO_MODE_OPTIONS = [
  { value: 'fast', label: '快速（联网插件 · 约 8 秒 · 最省）' },
  { value: 'deep', label: '深度（豆包搜索 · 30~60 秒 · 来源更全）' }
]

export const SEARCH_PROVIDERS: SearchProviderMeta[] = [
  {
    id: 'tavily',
    label: 'Tavily',
    description: '为 AI 检索设计，返回可直接引用的正文；中文命中权威站点',
    docsUrl: 'https://docs.tavily.com/documentation/api-reference/endpoint/search',
    keyUrl: 'https://app.tavily.com',
    auth: 'bearer',
    defaultBaseUrl: 'https://api.tavily.com',
    needsBaseUrl: false,
    timeoutMs: 10_000,
    quota: {
      freeNote: '免费 1000 credits/月（每月 1 日重置，免卡）',
      unitCost: '1 credit/次（search_depth=basic，一次最多 10 条）',
      resetNote: '每月 1 日重置'
    },
    capability: { maxResults: 20, timeRange: true, topic: true },
    lang: 'zh',
    status: 'ready',
    defaultPriority: 10,
    statusLabels: {
      'quota-exhausted': {
        badge: '额度耗尽',
        tone: 'bad',
        hint: '免费额度已用完（每月 1 日重置），或到 app.tavily.com 升级'
      },
      'auth-failed': { badge: 'Key 无效', tone: 'bad', hint: '到 app.tavily.com 重新复制 API Key' }
    }
  },
  {
    id: 'doubao',
    label: '豆包搜索（火山方舟）',
    description: '让豆包模型代跑搜索，返回带全文摘要的引用；中文结果质量好，按 token + 搜索次数计费',
    docsUrl: 'https://www.volcengine.com/docs/82379/1538008',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    auth: 'bearer',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    needsBaseUrl: true,
    timeoutMs: 20_000,
    quota: {
      // 依据火山方舟官方计费页（2026-10-17 查证）：
      // 联网内容插件的「联网资源」每月 2 万次免费、超出 4 元/千次；
      // 豆包搜索（Custom 版）以主账号维度每月 500 次免费（每月 1 日重置）。
      freeNote: '联网资源每月 2 万次免费；豆包搜索另有主账号 500 次/月（均每月 1 日重置）',
      unitCost:
        '超出后联网资源 4 元/千次；模型 token 另计（lite 输入 0.8 / 输出 2.7 元每百万），快速档单次 ≈ 0.005 元',
      resetNote: '每月 1 日重置'
    },
    capability: { maxResults: 10 },
    lang: 'zh',
    status: 'ready',
    defaultPriority: 15,
    engineSelect: {
      label: '豆包模型（换模型前请先在方舟控制台开通）',
      settingKey: 'doubaoModel',
      options: DOUBAO_MODEL_OPTIONS
    },
    modeSelect: {
      label: '调用档位（快速/深度，二者不可混用开关）',
      settingKey: 'doubaoMode',
      options: DOUBAO_MODE_OPTIONS
    },
    statusLabels: {
      'auth-failed': {
        badge: 'Key 无效',
        tone: 'bad',
        hint: '到火山方舟控制台重新复制 Ark API Key'
      },
      misconfigured: {
        badge: '组件未开通',
        tone: 'bad',
        hint: '到方舟控制台 → 应用组件库开通「豆包搜索」或「联网内容插件」，或把档位切回「快速」'
      },
      'quota-exhausted': {
        badge: '额度已尽',
        tone: 'bad',
        hint: '每月免费额度（联网资源 2 万次 / 豆包搜索 500 次）已用完，超出按量计费可到火山引擎充值'
      }
    }
  },
  {
    id: 'firecrawl',
    label: 'Firecrawl',
    description: '搜索 + 抓正文（可切换），可按地区定向；不填 Key 也能低速用',
    docsUrl: 'https://docs.firecrawl.dev/api-reference/endpoint/search',
    keyUrl: 'https://www.firecrawl.dev',
    auth: 'optional',
    defaultBaseUrl: 'https://api.firecrawl.dev',
    needsBaseUrl: false,
    timeoutMs: 20_000,
    quota: {
      freeNote: '免费 1000 credits/月（免卡）；限速 10 次/分、2 并发',
      unitCost: '搜索 2 credits/10 条；抓正文另按 1 credit/页',
      resetNote: '每月刷新'
    },
    capability: { maxResults: 20, timeRange: true, topic: true, geo: true },
    lang: 'any',
    status: 'ready',
    defaultPriority: 20,
    worksWithoutKey: true,
    scrapeOption: {
      label: '抓取正文（更全，但更贵）',
      costNote: '抓正文按 1 credit/页额外计费（JSON 格式再 +4/页），10 条结果约多花 10 credits',
      settingKey: 'firecrawlScrape'
    },
    statusLabels: {
      'quota-exhausted': {
        badge: '额度耗尽',
        tone: 'bad',
        hint: '免费额度已用完（每月刷新 1000 credits），或升级 Hobby'
      },
      'auth-failed': { badge: 'Key 无效', tone: 'bad', hint: '到 firecrawl.dev 重新复制 API Key' },
      'low-quality': {
        badge: '摘要偏短',
        tone: 'warn',
        hint: '结果只有简短描述，可打开「抓取正文」换更完整内容（会多花额度）'
      }
    }
  },
  {
    id: 'ollama',
    label: 'Ollama Cloud',
    description: 'ollama.com 的 web_search，与对话模型无关',
    docsUrl: 'https://ollama.com',
    keyUrl: 'https://ollama.com/settings/keys',
    auth: 'bearer',
    defaultBaseUrl: 'https://ollama.com',
    needsBaseUrl: true,
    timeoutMs: 20_000,
    quota: { freeNote: '取决于你的 Ollama Cloud 套餐', unitCost: '按 ollama.com 账户额度' },
    capability: { maxResults: 10 },
    lang: 'any',
    status: 'ready',
    defaultPriority: 30
  },
  {
    id: 'ddg',
    label: 'DuckDuckGo',
    description: '免费无 Key，结果质量一般，作最后兜底',
    docsUrl: 'https://duckduckgo.com',
    auth: 'none',
    defaultBaseUrl: 'https://lite.duckduckgo.com',
    needsBaseUrl: false,
    timeoutMs: 8_000,
    quota: { freeNote: '免费无 Key', unitCost: '无额度消耗' },
    capability: { maxResults: 10 },
    lang: 'any',
    status: 'ready',
    defaultPriority: 40
  },
]


/** id → 元数据（O(1) 查表；重复 id 视为注册表 bug）。
 *  键放宽为 `ChannelId`：自定义渠道的元数据也能落到同一张表上（顺序/健康共用）。 */
export const SEARCH_PROVIDER_MAP: Partial<Record<ChannelId, SearchProviderMeta>> =
  SEARCH_PROVIDERS.reduce((acc, meta) => {
    if (acc[meta.id]) {
      throw new Error(`[searchProviders] 注册表存在重复 id：${meta.id}`)
    }
    acc[meta.id] = meta
    return acc
  }, {} as Partial<Record<ChannelId, SearchProviderMeta>>)

export const SEARCH_PROVIDER_IDS: ChannelId[] = SEARCH_PROVIDERS.map((p) => p.id)

/** 取元数据：内置源优先查表，其次按自定义渠道定义现造（同一形状，调用方无感） */
export function getSearchProvider(id: unknown): SearchProviderMeta | undefined {
  if (typeof id !== 'string') return undefined
  return SEARCH_PROVIDER_MAP[id]
}

/** 合法源 id 判定（设置项 `backend` 会收任意字符串，非法值要回落） */
export function isSearchProviderId(value: unknown): value is SearchProviderId {
  return typeof value === 'string' && value in SEARCH_PROVIDER_MAP && !isCustomChannelId(value)
}

/** 空串回落默认 baseUrl；非空则去掉尾部斜杠 */
export function resolveProviderBaseUrl(meta: SearchProviderMeta, baseUrl?: string): string {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '')
  return trimmed || meta.defaultBaseUrl
}

/** 状态徽标文案：源定制优先，缺省走全局兜底 */
export function providerStatusLabels(
  meta: SearchProviderMeta,
  status: ProviderStatus
): ProviderStatusLabels {
  return meta.statusLabels?.[status] || PROVIDER_FALLBACK_LABELS[status] || PROVIDER_FALLBACK_LABELS.unknown
}

/** 瞬时状态（带 `until`，到期后半开重试） */
const TRANSIENT_STATUSES = new Set<ProviderStatus>(['rate-limited', 'failed', 'parse-failed'])

/** 永久熔断状态（改了配置才会变 → 本次进程不再尝试） */
const PERMANENT_STATUSES = new Set<ProviderStatus>([
  'quota-exhausted',
  'auth-failed',
  'misconfigured',
  'no-key'
])

export interface ProviderAvailability {
  /** 是否可参与本轮尝试 */
  usable: boolean
  /** 不可用的原因（用于日志与 UI 说明，不给用户看裸枚举） */
  skipReason?: 'retired' | 'disabled' | 'no-key' | 'tripped'
  /** 面向用户的一句话说明 */
  skipHint?: string
}

/**
 * 某个源当前能否尝试 —— **auto 链与设置页共用的唯一判定单点**。
 *
 * 规则顺序（先配置后健康）：
 * 1. `meta.status === 'retired'` → 不可用（retired）
 * 2. `config.enabled === false` → 不可用（disabled）
 * 3. 没凭据且该源不支持免 Key → 不可用（no-key）
 * 4. 永久熔断状态 → 不可用（tripped）
 * 5. 瞬时熔断且未到期 → 不可用（tripped）；已到期 → 半开，允许试探一次
 */
export function providerAvailability(
  meta: SearchProviderMeta,
  opts: {
    config?: SearchProviderConfig
    /** 完整健康记录或仅状态投影都行（渲染层只有 status 时也能判断可用性） */
    health?: { status: ProviderStatus; until?: number; hint?: string }
    now?: number
  } = {}
): ProviderAvailability {
  const { config, health, now = Date.now() } = opts

  if (meta.status === 'retired') {
    return { usable: false, skipReason: 'retired', skipHint: meta.retiredNote }
  }
  if (config?.enabled === false) {
    return { usable: false, skipReason: 'disabled', skipHint: '已手动关闭该源' }
  }
  const hasCredential =
    meta.auth === 'none' ||
    meta.worksWithoutKey === true ||
    Boolean(config?.apiKey && config.apiKey.trim())
  if (!hasCredential) {
    return { usable: false, skipReason: 'no-key', skipHint: '未配置 API Key' }
  }
  if (health) {
    if (PERMANENT_STATUSES.has(health.status)) {
      return {
        usable: false,
        skipReason: 'tripped',
        skipHint: health.hint || providerStatusLabels(meta, health.status).hint
      }
    }
    if (TRANSIENT_STATUSES.has(health.status) && (health.until ?? 0) > now) {
      return {
        usable: false,
        skipReason: 'tripped',
        skipHint: health.hint || providerStatusLabels(meta, health.status).hint
      }
    }
  }
  return { usable: true }
}

/**
 * auto 链的源顺序 —— **唯一出口**。
 *
 * 权重 = `config.priority ?? meta.defaultPriority`，升序；
 * 没配 priority 的源权重来自注册表，用户改过的源就地生效，两者按同一把尺子排，
 * 不存在「自定义顺序 vs 默认顺序」两套算法。
 *
 * ⚠️ 本函数返回**全部**源（含当前不可用的）：编排层需要给不可用的源也记一条诊断
 * （用户得看到「为什么没用它」），可用性过滤交给 `orderedProviders`。
 */
export function resolveProviderOrder(
  configs: SearchProviderConfigs = {},
  customChannels: CustomSearchChannel[] = []
): SearchProviderMeta[] {
  const enabled = customChannels.filter((c) => c.enabled !== false && Boolean(c.url?.trim()))
  const all: SearchProviderMeta[] = [...SEARCH_PROVIDERS, ...enabled.map(buildCustomMeta)]
  return all.sort((a, b) => {
    const pa = configs[a.id]?.priority
    const pb = configs[b.id]?.priority
    return (pa ?? a.defaultPriority) - (pb ?? b.defaultPriority)
  })
}

/** 可用子集（渲染层展示用）：顺序 + 可用性过滤 */
export function orderedProviders(
  configs: SearchProviderConfigs = {},
  health: Partial<Record<ChannelId, ProviderHealthSnapshot>> = {},
  now: number = Date.now(),
  customChannels: CustomSearchChannel[] = []
): SearchProviderMeta[] {
  return resolveProviderOrder(configs, customChannels).filter((meta) =>
    providerAvailability(meta, { config: configs[meta.id], health: health[meta.id], now }).usable
  )
}

/**
 * 「上移 / 下移」交换结果：把 id 与相邻源交换位置，写回每个受影响源的 priority。
 *
 * 只对相邻两项做交换（而不是给单一 Freeform 数字），避免出现 1/2/3 与默认值混排时
 * 「移动一次掉到末尾」这种不可预测结果；返回值可直接 spread 进 `providers` map。
 */
export function moveProvider(
  configs: SearchProviderConfigs,
  id: ChannelId,
  direction: 'up' | 'down',
  customChannels: CustomSearchChannel[] = []
): SearchProviderConfigs {
  const order = resolveProviderOrder(configs, customChannels)
  const index = order.findIndex((m) => m.id === id)
  if (index < 0) return configs
  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= order.length) return configs

  const next: SearchProviderConfigs = { ...configs }
  // 交换后按新位置 0..n-1 连续赋值：保证 order 完全由 sequence 决定，不留旧权重残留
  const sequence = order.map((m) => m.id)
  ;[sequence[index], sequence[target]] = [sequence[target], sequence[index]]
  sequence.forEach((pid, i) => {
    next[pid] = { ...(next[pid] || {}), priority: i }
  })
  return next
}

/** 新建自定义渠道的 id（前缀 + 时间/随机，避免与内置源撞名） */
export function newCustomChannelId(): string {
  return `${CUSTOM_CHANNEL_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 自定义渠道归一化（**不可信输入**：来自设置文件与导入文件）。
 *
 * 只保留白名单字段、id 强制带 `custom:` 前缀、地址必须是 http(s)——
 * 最后一条是硬要求：自定义渠道的地址直接进 fetch，`javascript:` / `file:` 之类的
 * 协议会带来本地文件读取风险，必须在入口就挡掉。
 */
export function normalizeCustomChannels(input: unknown): CustomSearchChannel[] {
  if (!Array.isArray(input)) return []
  const out: CustomSearchChannel[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<CustomSearchChannel>
    const id = String(item.id || '').trim()
    if (!id.startsWith(CUSTOM_CHANNEL_PREFIX)) continue
    const url = String(item.url || '').trim()
    if (!/^https?:\/\//i.test(url)) continue
    const method = item.method === 'GET' ? 'GET' : 'POST'
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(item.headers || {})) {
      if (typeof k === 'string' && typeof v === 'string') headers[k.slice(0, 64)] = v.slice(0, 512)
    }
    out.push({
      id,
      label: String(item.label || '自定义渠道').trim().slice(0, 60),
      method,
      url,
      headers,
      body: typeof item.body === 'string' ? item.body.slice(0, 4000) : undefined,
      apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : undefined,
      enabled: item.enabled === false ? false : true,
      priority: typeof item.priority === 'number' && Number.isFinite(item.priority) ? item.priority : undefined,
      resultPath: typeof item.resultPath === 'string' ? item.resultPath.trim().slice(0, 120) : undefined,
      titlePath: typeof item.titlePath === 'string' ? item.titlePath.trim().slice(0, 60) : undefined,
      urlPath: typeof item.urlPath === 'string' ? item.urlPath.trim().slice(0, 60) : undefined,
      snippetPath: typeof item.snippetPath === 'string' ? item.snippetPath.trim().slice(0, 60) : undefined,
      timeoutMs:
        typeof item.timeoutMs === 'number' && Number.isFinite(item.timeoutMs)
          ? Math.min(60_000, Math.max(2000, Math.floor(item.timeoutMs)))
          : undefined
    })
  }
  return out
}
