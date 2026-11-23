# Design · AI 生成书籍封面

## 等级与切片

**M1**（跨模块：主进程服务 + IPC 契约 + 渲染层 UI + 设置页），方案清晰无需 L 级迁移。

六个切片，每片一次 commit：

| # | 切片 | 主要文件 |
|---|---|---|
| S1 | 配置与类型契约 | `src/global.d.ts`、`src/aiSettings.ts`、`tests/aiCover.test.ts`（起） |
| S2 | 主进程生图服务 + IPC | `electron/services/ai/cover-image.ts`、`electron/ipc/coverAiHandlers.ts`、`electron/main.ts`、`electron/preload.ts` |
| S3 | 渲染层背景叠字 | `src/utils/coverGenerator.ts` |
| S4 | 单本入口 + 来源跳过 | `src/utils/aiCoverRun.ts`、`src/utils/coverSource.ts`、`src/components/bookshelf/useShelfCovers.ts`、`src/components/BookShelf.tsx` |
| S5 | 设置页配置卡 + 批量入口 | `src/components/settings/ai/ModelsSection.tsx`、`src/components/settings/SystemSettingsPage.tsx` |
| S6 | 测试补齐 + CONTEXT 回写 | `tests/aiCover.test.ts`、`CONTEXT.md` |

## 数据模型

```ts
// src/global.d.ts —— 单点定义
export interface AiCoverImageSettings {
  enabled: boolean
  baseUrl: string      // 默认 https://token.sensenova.cn/v1
  apiKey: string
  model: string        // 默认 sensenova-u1.5-lite
  size: string         // 默认 1024x1536（2:3 书封比例）
  stylePrompt: string  // 默认见下
}

export interface AiCoverGenerateResult {
  ok: boolean
  error?: string
  /** 纯背景插画 data URL（叠字在渲染层做） */
  backgroundDataUrl?: string
  cached?: boolean
  /** 命中/新生成的背景缓存文件名，便于日志与排查 */
  cacheFile?: string
}
```

`coverSource` 扩展为 `'auto' | 'custom' | 'ai'`（R7）。

默认风格提示词（沿用 batch_ocr 已验证文案 + 强化无字约束）：

```
极简书籍封面背景插画，纯背景，不含任何文字、字母、数字、水印、印章、logo，
低饱和古典配色，大量留白，竖版构图，画面满铺到边缘，四周无留白边框
```

## IPC 契约（preload ↔ global.d.ts ↔ handler 三方同名同形）

```ts
// window.api
generateAiCover(bookId: string, input: { title: string; author?: string; ignoreCache?: boolean }): Promise<AiCoverGenerateResult>
testAiCover(draft?: Partial<AiCoverImageSettings>): Promise<AiCoverGenerateResult>
```

- `generateAiCover`：`isBookId` 校验；title/author 由渲染层传（主进程不必加载整本书），主进程裁剪到 ≤80 字、去掉换行与 `${}` 之类模板噪音。
- `testAiCover`：接受未保存的草稿配置（设置页「测试生成」），无 draft 时用已保存配置；不走缓存（用固定 sample 书名）。
- 两者都不抛异常，失败一律 `{ ok:false, error }`。

## 生图服务（`electron/services/ai/cover-image.ts`）

```
generateCoverBackground(cfg, { title, author }, { cacheDir, ignoreCache, signal })
  ├─ validateCoverConfig(cfg)      → 缺项抛 CoverImageError（message 可直接展示）
  ├─ cachePath = <cacheDir>/ai-bg/<sha1(model|size|style|title|author)[0:16]>.png
  ├─ 命中且非 ignoreCache → 返回 { blob, cached: true }
  ├─ prompt = buildCoverPrompt(title, author, style)
  ├─ POST {normalizeBaseUrl(baseUrl)}/images/generations
  │    body = { model, prompt, size, response_format: 'b64_json' }
  │    传输：resolveTransportOrder(baseUrl) + runWithTransportFallback（复用 llm-caller，
  │         与嵌入请求共用代理↔直连自动回退；不复用 = 用户开失效代理时整条链路死）
  │    超时 90s（batch_ocr 实测免费档偶发长读超时，>90s 视为不可用）
  ├─ 解析：data[0].b64_json（首选）；无则 data[0].url → 再 GET 下载二进制
  ├─ 原子写（tmp + rename）；只校验 PNG/JPEG magic 后才落盘（防把 JSON 错误体写成 .png）
  └─ 返回 { blob, cached: false }
```

错误映射：`401/403` → 「Key 无效或无权限」；`429` → 「额度/频率受限，稍后再试」；网络 → 「网络不可达（已尝试代理与直连）」；其他 → 服务端 message 摘要（≤200 字）。

**刻意不复用** batch_ocr 的「失败静默退回程序化模板」：本应用的触发点是用户主动点击，静默退回等于骗人。失败必须可见并保留原封面。

## 渲染层叠字（`src/utils/coverGenerator.ts`）

- 保留 `generateCoverDataUrl(title, author, width, height)` **签名与输出完全不变**（程序化路径零风险）。
- 新增 `generateAiCoverDataUrl(title, author, backgroundSrc: string, width=300, height=400): Promise<string>`：
  1. `new Image()` 加载 dataUrl（失败 reject，由调用方提示）；
  2. 按 cover 语义裁剪填充到 300×400 舞台；
  3. 叠上浅下深压暗层（0.12 → 0.30 → 0.66），保证白字可读；
  4. 底部 52px 实色带（`#141C28` + 顶部 1px 强调线）压住免费档水印，承载作者/角标；
  5. 白色粗体标题（复用现有 `wrapText` 自动降号逻辑，maxLines 5），中部偏上居中；
  6. 左上角 accent 小字「AI 插画」。
- 所有绘制函数共用现有 `wrapText` / `splitTitle` / 字体族常量，不复制排版代码。

## 入口与编排

- `src/utils/aiCoverRun.ts`（与 `utils/aiChapterTitleRun` 同风格，供书架与设置页共用）：

```ts
export async function runAiCoverForBook(book: { id: string; title: string; author?: string }):
  Promise<{ ok: boolean; error?: string; cached?: boolean }>
// generateAiCover → generateAiCoverDataUrl → saveCover → 返回结果（不做 toast、不写 store）
```

- `src/utils/coverSource.ts`：

```ts
/** auto 归程序化批量管理；custom（用户上传）与 ai（花额度生成）不自动覆盖 */
export function shouldAutoManageCover(source?: string): boolean  // false for 'custom' | 'ai'
```

`useShelfCovers` 的自动补封面与设置页「重新生成全部封面」都改用它 —— 收敛单一判定点。

- 书架右键「更多」新增 `ai-cover` 项（icon `Sparkles`），执行中该书的 `aiCoverBusy` 置位、行文案「生成中…」，完成后就地刷新 `coverUrls`。
- 设置 → 系统 → 书架封面新增第二个按钮「AI 生成全部封面」：串行、跳过 `shouldAutoManageCover=false` 的书、`{running,done,total,failed}` 状态、结束汇总 Toast。
- 设置 → 模型新增「封面插画」卡：开关 / API 地址 / Key（掩码，复用现有 `SecretInput` 之类控件）/ 模型 / 尺寸 / 风格提示词 + 「测试生成」（结果内联预览图，失败显示错误文案）。

## 并发与限流

批量串行（`for` + `await`），单本之间无 sleep；主进程侧对同一 `cacheKey` 的并发请求做**单飞**（`Map<string, Promise>`），避免批量里同一本书被点两次打两次请求。

## 回滚

- 新字段全部可选、有默认值；旧 settings 经 `mergeAiSettings` 深合并自动补齐。
- 删除右键项与设置按钮即回到原链路；`cover:save`、`ting-cover://` 协议、程序化版式零改动。
- `coverSource='ai'` 是新增枚举值，旧代码对 `=== 'custom'` 的判断不受影响（S4 同步补 `shouldAutoManageCover`）。

## 设计增补（2026-11-23，用户追加需求）

用户追加两点：**① 要做两种策略（只选背景 / AI 直接出专业封面）**；**② 生图源要可扩展**（其他生图源也不贵）。

### 多源注册表（替代单一 baseUrl 配置）

查证到三家协议并不统一，必须声明式区分：

| 源 | 端点 | 尺寸字段 | 响应 |
|---|---|---|---|
| SenseNova | `token.sensenova.cn/v1/images/generations` | `size` | `data[].b64_json` |
| 硅基流动 | `api.siliconflow.cn/v1/images/generations` | **`image_size`** | **`images[].url`**（1h 有效） |
| 智谱 | `open.bigmodel.cn/api/paas/v4/images/generations` | `size` | `data[].url` |

注册表（`src/coverProviders.ts`）声明 `sizeField` / `supportsB64` / `textRendering` / `sizePresets` / `pricing` / `applyUrl`；
请求体与响应解析按声明走，解析层统一容错 `data[].b64_json → data[].url → images[].url`。
新增源 = 加一条元数据，不改请求主循环、不改设置页结构、不改 IPC。

### 两种文字策略

```ts
type CoverTextMode = 'overlay' | 'native'
```

- `overlay`（默认）：prompt 只把书名当**主题线索**放句尾，明确「画面无任何文字」；
  渲染层 `generateAiCoverDataUrl` 画压暗层 + 白字标题 + 底部实色带（压免费档水印）+ 左上角「AI 插画」角标。
- `native`：prompt 显式给 `书名：「X」；作者：「Y」`，要求「只出现这两处文字、不得错字缺笔」；
  渲染层 `generateNativeCoverDataUrl` **只缩放裁切、不叠字**（否则盖住模型排版）。
- `textMode` 参与背景缓存键：同一本书两种模式的图不能互相命中。
- 注册表标注源的中文文字渲染能力（CogView-4 = strong，其余 basic）；`native` + basic 时设置页给出
  黄色警告但不拦截（用户可能手填了更强的模型）。

### 来源持久化（为此新增的必要加固）

书架里的书多数是未加载 stub，渲染层 `updateBook` 对 `!sentences.length` 只改内存不落盘。
若 `coverSource` 只存内存，重启后 `ai` 标记丢失 → 会被「重新生成全部封面」当成 `auto` 洗掉。
故 `cover:save` 增加 `source` 参数并调用 `LibraryStorage.updateBookCover` 写索引；
`cover:upload` 同样写 `custom`。各加载路径均 `entry.coverSource ?? file.coverSource`，只改索引即可生效。

### 批量刷新

设置页批量拿不到书架的 `coverUrls` 局部状态，且协议 URL 不变可能被浏览器缓存挡住。
AI 封面成功后广播 `ting-ear:cover-updated`，`useShelfCovers` 收到后调 `cover:getDataUrl` 重读磁盘并就地更新。

## 验证计划

- 单测：`buildCoverPrompt`（无文字约束、超长裁剪）、`coverCacheKey`（随 model/style 变化）、配置缺失直接报错不发请求、`data[0].url` 分支、`shouldAutoManageCover` 三值矩阵、IPC 参数校验。
- 门禁：`npm run typecheck` / `npm run lint` / `npm test` / `npm run build`。
- 手工（开发版）：设置页测试生成 → 单本右键 → 批量 3 本 → 二次点击确认缓存命中 → 设置页「重新生成全部封面」确认不覆盖 ai/custom。
