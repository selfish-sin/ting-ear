# PRD：网页外部搜索 — 加豆包渠道 + 渠道可管理性

> 日期：2026-10-16 · 等级：**M2**（跨渲染层/主进程，>4 IPC 通道或 >2 页面 → 需切片）
> 素材：`docs/doubao-search-integration-prep-2026-10-16.md`（同一天完成的四形态实测报告）

## 1. 需求

用户原话：「整理一下网页外部搜索，添加渠道增强可管理性」+「加豆包搜索服务」。
已通过问卷确认的范围：

| # | 需求 | 说明 |
|---|---|---|
| R1 | 新增 **豆包搜索（火山方舟 Ark）** 渠道 | 组件已开通，成功路径已实测跑通 |
| R2 | **渠道自定义排序** | 用户可上移/下移覆盖注册表默认顺序 |
| R3 | **声明式插槽去硬编码** | `engineSelect`/`scrapeOption` 按 `meta.settingKey` 动态读写 |
| R4 | **健康看板 + 重置熔断** | 展示上次探测时间/耗时/credits/跳过原因，可「清除熔断立即重试」免重启 |
| R5 | **渠道配置导出/导入** | 只搬渠道配置（Key/baseUrl/启用/顺序），换机/备份用 |

## 2. 验收标准

- **A1** 设置 → 工具 → 网页 → 渠道列表出现「豆包搜索」卡片，且点「测试连接」返回 `可用 · N 条 · xxms · N credits`
- **A2** auto 链把豆包排入候选（默认位于 Tavily 之后、Firecrawl 之前），Tavily 熔断时自动落到豆包并拿到中文结果
- **A3** 渠道卡片可上移/下移，刷新设置页后顺序保持；新顺序同时影响真实 auto 链（`resolveCandidates`）
- **A4** `ProviderCards.tsx` 内不存在任何 `zhipuEngine` / `firecrawlScrape` 字面量硬编码；加一个带下拉的源不需要改 UI 组件
- **A5** 健康看板显示每个源的「上次状态 / 时间 / 耗时 / credits / 跳过原因」；点「清除熔断」后已熔断的源在同一次会话内立即重新可用（不需要重启应用）
- **A6** 导出渠道配置得到 JSON 文件，导入后在另一份配置里还原 Key/baseUrl/启用/顺序/源级选项；导入前必须 ConfirmDialog 明确「将覆盖现有渠道配置」
- **A7** `npm run typecheck` / `npm run lint` / `npm test` 全绿；新增 `tests/doubaoProvider.test.ts` 与 `tests/searchChannelManage.test.ts`
- **A8** 全程零 API Key 明文入 git（Key 只落 `settings.json` 数据目录）

## 3. 不做项

- 不新增除豆包以外的搜索源（秘塔/博查/Serper/SearXNG 已评估或本轮不做）
- 不动论文（Semantic Scholar / SciVerse）链路
- 不做跨源结果去重与「结果质量评分」
- 不改 `defaultPriority` 的语义（它仍是注册表默认顺序；用户排序是**覆盖层**）
- 不把健康状态持久化到磁盘（保持「进程内、重启即清」的既定设计）

## 4. 影响范围与风险

| 风险 | 缓解 |
|---|---|
| 豆包 `sources:['doubao']` + `thinking:disabled` 稳定 403 | fast 档（默认）用插件形态 + 禁思考；deep 档不带 thinking。已在实测报告 §一 记录 |
| 豆包单次付费（模型 token + 搜索调用费） | 默认 fast 档实测 output 342 token；提示词硬限制「只要来源清单」；健康看板显示 credits |
| 排序覆盖可能让用户把唯一可用源排到最后 | 覆盖只作用于顺序，不影响可用性判定；UI 明示「自动切换会跳过不可用源」 |
| 导出文件含明文 Key | 导出前有 ConfirmDialog 提示「文件包含明文 Key，请妥善保管」 |
| 导入覆盖现有配置 | 导入前 ConfirmDialog + 导入结果报告「已还原 N 个渠道」 |

## 5. 回滚

每个切片独立 commit；回滚到切片前任一 commit 即可，无数据迁移（导出/导入是纯旁路功能）。
