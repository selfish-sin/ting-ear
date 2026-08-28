# Research：全库 AI 对话 — 数据现实 / nmem 服务端 / 业界对照

日期：2026-08-28 | 调研人：agent（本机实测 + GitHub/官网查证）+ 用户待补材料（IMA 分析等）

## A. 数据现实（本机实测，2026-08-28）

| 项 | 值 | 含义 |
|---|---|---|
| 书架藏书 | 269 本 | 全库对话的理论覆盖上限 |
| 本地向量库 | **6 个 / 共 59MB** | 全库扫描完全无性能压力（全解码 ≈118MB 内存，进程内缓存 + mtime 失效复用）；**取消 design 的「50 库上限」，先全扫**，将来库多再加 |
| ingest-status.json | 266 条、**全部 status='indexing'**、updatedAt 停 2026-08-09 | 本地同步记录陈旧，不可信 |
| kb-dashboard-cache.json | rows 的 `remoteStatus` 全部 `unknown`（上次对账时 nmem 未在线） | 快照不能预判覆盖 |

**推论（关键）**：全库检索覆盖 =「nmem 实际可检索的书」+「6 本本地向量书」，**不靠任何本地记录预判**——检索时直接用真实请求判定（与现有「nmem 在线状态只由健康检查决定」同原则）。降级链路（nmem 离线→本地向量兜底）已天然覆盖。

## B. nmem 服务端（dayyanj/nmem，GitHub 查证）

- 就是 127.0.0.1:14242 的开源本体：「6-tier memory hierarchy, hybrid search, MCP server…」。
- **检索 = hybrid**：pgvector cosine 为主排名信号 + FTS(BM25) 封顶加成 + 可选 recency 加权；`/memories/search?q=&limit=` **无 bookId 过滤 → 天然全局**（听伴 bridge 实证可用）。
- score = 混合分，**跨源不可直接比较** → 听伴侧融合只能走 **RRF（排名）**，不能做分数加权或绝对阈值。
- `/sources/{id}` 存在（听伴 `resolveMemorySourceLabels` 已在用，解出书名 `[bookId=..]`）。

**推论**：nmem 本身就是「向量+关键词」hybrid，听伴侧无需再补 BM25；本地向量（纯 embedding 检索）作为补充覆盖源，两路 RRF。

### B.1 实机探测（2026-08-28，127.0.0.1:14242）

- `/health` → `{"status":"ok","version":"0.10.73", embedding mode remote, search_index reindex_pending:false, graph_store healthy}`：**nmem 在线可用**。
- `/memories/search?q=科学&limit=2` → **全局召回可用**，命中哲学类书籍记忆，title/content 为**正常 UTF-8**。
- 坑（备忘）：Git Bash 里 `curl ... | head -c` 的输出会被 Windows 控制台按 GBK 转码显示成乱码（如「寰锋媺娌…」），用 python 按字节 decode('utf-8') 验证为干净文本——**不是数据损坏，是终端编码假象**。排查同类问题时直接用 python/Node 读字节。
- 记忆 id 前缀 `crystal_`（nmem 长期记忆层命名），source 标签经 `/sources/{id}` → original_name 解析（听伴已在用）。

## C. 业界对照（Dify / RAGFlow；IMA 待用户提供）

- **Dify**：知识库检索模式 = 向量 / 全文 / **混合（带权重）** + 可选 **rerank 模型** + topK/相似度阈值；对话引用 = 编号标注 + 来源面板。
- **RAGFlow**：README 原话「Multiple recall paired with fused re-ranking」「Grounded citations with reduced hallucinations」；检索配置含 top_k / similarity threshold / vector-fulltext 权重 / rerank（公开已知行为，具体参数页原文未取到，标注待补）。
- **听伴现状已对齐**：[N]/[W]/[A] 编号引用 + 来源弹卡 + 思考链/工具时间线 = 业界同款；跨书只需来源面板显示**书名**（`AiSourceRef.bookId` 已有，数据现成）。
- **IMA**：官网仅「腾讯AI知识管家：新对话/知识库/问答历史/发现广场」；无深度材料 → **等用户提供分析文**（用户已提出帮忙找）。

## D. 检索策略修订（相对 design 1.0）

1. **主源 nmem 全局**（自带 hybrid）：直发查询，不预判覆盖；nmem 离线走降级。
2. **辅源本地全库**：**全扫**（实测 6 库），每库 topK(6) + 现有相对分数阈值（0.5×max / 绝对 0.3）过滤，与 nmem 一起 **RRF 融合**；不设绝对高分阈值（跨书不可比）。
3. **覆盖提示**：全库对话回复后按实际 sources 提示「本次命中 N 本书」；nmem 离线横幅（复用）；本地向量为零时提示去各书建向量库（复用 NmemBanner/知识库引导文案）。
4. **rerank：v2 候选**（bge-reranker GGUF，node-llama-cpp 进程内可行但需新模型文件）——本轮不做，先打通链路看召回再谈精排（待用户裁决）。

## E. 开放项（需用户输入/裁决）

- 「Gyillme」流程指什么？（未对上号，等名称/链接）
- IMA 深度产品分析材料（用户提供）。
- 社媒联网：是否要做、目标渠道（原 backlog，未定）。
- rerank 是否进本轮（建议不进，下一轮再说）。