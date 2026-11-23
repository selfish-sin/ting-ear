# PRD · AI 生成书籍封面

来源：2026-11-23 对话（「软件有重新生成封面的功能，我想引入 AI 封面」，参考 `D:/projects/batch_ocr` 的现成结构）。

## 目标

在现有「程序化生成封面」之外，引入 **AI 插画封面**：调用 OpenAI 兼容的图片生成端点拿一张纯背景插画，再由渲染层 canvas 叠加书名/作者，落盘为 `covers/<bookId>.png`。

参考实现（`batch_ocr/core/generation/cover.py`）已验证可用的三点直接沿用：

1. 端点 `POST {baseUrl}/images/generations`，`model=sensenova-u1.5-lite`、`size=1024x1536`、`response_format=b64_json`；
2. **prompt 不把书名当正文文字**，明确要求「纯背景、不含任何文字/字母/数字/水印」，文字一律程序叠加（否则模型会把书名画成乱码字）；
3. 背景按 `title|author` 哈希缓存，重跑只重新叠字零额外额度。

与参考实现不同的两点（刻意）：

- **失败不静默退回程序化模板**：本项目的 AI 封面是用户主动点击的操作，静默退回会让人误以为这就是 AI 图。改为明确提示失败原因 + 保留原封面。
- **AI 封面单独记来源** `coverSource='ai'`：现有 `'auto'` 会被「重新生成全部封面」批量覆盖，`'custom'` 语义是手动上传；新增 `'ai'` 后可被程序化批量正确跳过。

## 需求

| 编号 | 需求 |
|---|---|
| R1 | 新增 `settings.ai.coverImage` 配置：`enabled` / `baseUrl` / `apiKey` / `model` / `size` / `stylePrompt`；默认 `https://token.sensenova.cn/v1` + `sensenova-u1.5-lite` + `1024x1536`，深合并兼容旧 settings（缺字段补默认，不破坏已有配置） |
| R2 | 主进程新增 `cover:aiGenerate` IPC：读配置 → 拼 prompt（风格模板 + 书名/作者作主题线索，并强调无文字）→ 请求生图端点 → 缓存背景 PNG → 返回 `{ ok, backgroundDataUrl, cached }`；未配置/超时/HTTP 非 200/解析失败返回可读错误 `{ ok:false, error }`，**不抛未捕获异常** |
| R3 | 背景缓存：`covers/ai-bg/<sha1(title|author|model|style)>.png`，内容寻址、原子写；命中缓存不发请求（返回 `cached:true`）。缓存文件不存在时可被重新生成 |
| R4 | 渲染层 `coverGenerator` 支持背景图：`generateCoverDataUrl(title, author, { background })` 在 AI 图之上叠同色压暗层 + 白字标题/作者 + 底部实色信息带（压住免费档水印），仍输出 600×800 PNG data URL；无 background 时保持现有浅色纸张版式**完全不变** |
| R5 | 单本入口：书架右键菜单新增「AI 生成封面」（现有「重新生成封面」保留为程序化版），执行中该行禁用/显示进度，完成后就地刷新卡片封面 |
| R6 | 批量入口：设置 → 系统 → 书架封面，新增「AI 生成全部封面」，逐本串行、显示 `i/N` 进度、汇总「成功 N / 失败 M / 跳过 K」；跳过 `coverSource='custom'`（用户上传）与未配置模型的情况 |
| R7 | 来源语义：AI 生成成功后 `saveCover` + 更新书籍 `coverSource='ai'`；`useShelfCovers` 的自动补封面与「重新生成全部封面」都跳过 `'ai'`，不覆盖用户花额度生成的图 |
| R8 | 设置 → 模型新增「封面插画」卡片：开关、API 地址、Key（掩码）、模型名、尺寸、风格提示词 + 「测试生成」（用当前配置生成一张示例并预览，失败给出具体错误） |
| R9 | 错误可见：未配置 / Key 无效 / 额度用尽 / 超时 / 返回非图数据，全部走 `showToast` 或设置页内联错误文案；写日志 `source=Cover` |
| R10 | 契约三方一致：`preload.ts` ↔ `src/global.d.ts` ↔ `electron/ipc/*` handler；`AiCoverImageSettings` 类型单点定义在 `src/global.d.ts`，默认值与深合并加在 `src/aiSettings.ts` |
| R11 | 关闭开关或清空 Key 后：AI 入口可见但点击直接提示「未配置封面插画模型」，不发请求；不影响现有程序化封面链路 |

## 验收标准

1. 在设置页填入可用配置后点「测试生成」→ 预览出一张插画背景；同一本书第二次点击命中缓存（日志出现 `cached`，无 HTTP 请求）。
2. 书架右键「AI 生成封面」→ 卡片封面变为「AI 插画 + 叠加书名作者」的图；`library/index.json` 中该书 `coverSource='ai'`。
3. 设置「重新生成全部封面」→ 只重洗 `auto` 封面，`custom` 与 `ai` 均保持原图（有断言测试）。
4. 把 Key 改成无效值 → 点击后 Toast 显示服务端错误摘要，原封面不变，缓存不被写入半个文件。
5. 未配置（空 Key）→ 点击立即提示，无网络请求（可 mock 断言）。
6. 书架 10 本书批量 AI：进度 `i/10` 逐本推进，结束后汇总成功/失败/跳过数；中途失败不中断后续。
7. `npm run typecheck` / `npm run lint` / `npm test` / `npm run build` 全绿；新增 `aiCover` 测试覆盖 prompt 拼装、缓存键、失败分支、来源跳过逻辑。
8. 开发版手工验证一轮：真实 Key 生成单本 → 换书 → 批量 3 本 → 回书架确认缓存与叠字可读性。

## 不做项

- 不做「AI 封面风格库」多预设 UI（只留一段可编辑风格提示词）。
- 不做图片编辑/裁剪/换图微调；不满意就重新点一次（或改提示词后重新生成）。
- 不接入本地生图模型（SD/ComfyUI），只走 OpenAI 兼容 HTTP 端点。
- 不改日常版打包、不改书库目录结构、不搬运两版配置。
- 不做「生成前预览确认」弹窗（单本点击即生成，失败可重试）。

## 影响范围

- 新增：`electron/services/ai/cover-image.ts`（配置解析、prompt 拼装、请求、缓存）、`electron/ipc/coverAiHandlers.ts`、`tests/aiCover.test.ts`
- 修改：`src/global.d.ts`（`AiCoverImageSettings`、`coverSource` 增 `'ai'`、`window.api` 契约）、`src/aiSettings.ts`（默认值 + 深合并）、`electron/preload.ts`、`electron/main.ts`（注册 handler）、`src/utils/coverGenerator.ts`（背景叠字）、`src/components/bookshelf/useShelfCovers.ts`（AI 单本入口 + 跳过 `ai`）、`src/components/BookShelf.tsx`（右键菜单项）、`src/components/settings/SystemSettingsPage.tsx`（批量入口）、`src/components/settings/ai/ModelsSection.tsx`（配置卡片）、`CONTEXT.md`
- 复用不改：`cover:save`（`cover:save` 直接吃 dataUrl）、`ting-cover://` 协议、现有程序化版式

## 风险与回滚

- **额度成本**：`sensenova-u1.5-lite` 免费档 1500 次/5h，但批量 100 本即 100 次；靠背景缓存 + 单本确认 + 批量汇总控制。开关置灰即停。
- **叠字可读性**：AI 图明暗不可控 → 统一压暗层 + 文字描边 + 底部实色带（沿用 batch_ocr 已验证做法）。
- **模型画字**：prompt 明确禁止文字且不把书名放正文位置；若仍出字，用户改风格提示词重生成。
- **回滚**：新增字段全部可选、有默认值；删除入口即恢复原链路；不改动现有 `cover:save` 与协议逻辑。
