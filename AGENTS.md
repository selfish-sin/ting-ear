<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` - development phases, when to create tasks, skill routing
- `.trellis/spec/` - package- and layer-scoped coding guidelines
- `.trellis/workspace/` - per-developer journals and session traces
- `.trellis/tasks/` - active and archived tasks

If a Trellis command is available on your platform, prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:

- `.agents/skills/` - reusable Trellis skills
- `.codex/agents/` - optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future Trellis update.

<!-- TRELLIS:END -->

# ting-ear Project Guide

- 改代码前先读 `CONTEXT.md`（架构、文件索引、数据流、坑点）；与源码不一致时先更新文档再改功能。
- 用户文档入口：`README.md`（安装/功能/数据目录）；开发细节只维护在 `CONTEXT.md`，避免两处细节打架。
- 涉及运行 / 打包 / 数据目录前先读 `.trellis/spec/two-editions.md`，认清「日常版 vs 开发版」再动手。
- 优先用 codebase-memory MCP 或 CodeGraph 做代码发现；不可用时再 `rg` + 定点读文件。
- 改动保持在任务范围内，遵循现有约定；不要提交密钥、本机数据、`out/`、`dist/`、日志、缓存、`*-main.zip` 参考包。

## 关键事实（防止文档回退）

- 包名/版本以 `package.json` 为准（当前 `ting-ear@1.0.0`，产品名「听伴」）。
- 知识库 ingest 是 **整本一书一源**（`ingest-service` + `ingest-scheduler` → `ingest-status.json`），不是按章拆分。
- 章节大纲 UI 只挂载 `ChapterOutlinePanel`；`ChapterOutline.tsx` / `SectionNav.tsx` 为未使用遗留。
- AI 阅读模式播放控件是 `AiPlaybackCapsule`；听书模式才显示完整 ProgressBar + ControlBar。
- 数据目录**分两版**：开发版 `%APPDATA%/ting-ear/dev/听伴/`；日常版由 `settings.json` 的 `dataDir` 指向 `D:/TingEar/data`，默认目录 `%APPDATA%/ting-ear/听伴/` 只放配置。见 `.trellis/spec/two-editions.md`。
- 设置左导航 9 页：外观 / 模型（含朗读）/ 对话 / 记忆 / 工具 / 知识库 / Wiki / 清洗 / 系统；主题色固定「太古蓝」`#4F6EF7`（主题色设置已删，纯 CSS 变量）。
- 知识库同步已改为**纯手动**（导入触发与 30s 探针已移除）：书架右键「同步到知识库」+ 批量栏「同步知识库」+ 设置「知识库」tab 对账/行内操作。

## 双版本环境（每次会话必认）

本仓库同时存在**两套完全独立的运行实体**：日常版（用户真实使用，打包产物）与开发版（本仓库源码，`npm run dev`）。**目录清单与日常处理规范的单一真理源 = `.trellis/spec/two-editions.md`**；`CONTEXT.md`「启动与数据」只留启动命令与实现机制。

| | 日常版 | 开发版 |
|---|---|---|
| 程序 | `D:\TingEar\app\win-unpacked\听伴.exe`（打包产物） | `D:\projects\ting-ear\` 源码，无独立 exe |
| 业务数据 | `D:\TingEar\data\`（`dataDir`） | `%APPDATA%\ting-ear\dev\听伴\` |
| 配置 | `%APPDATA%\ting-ear\听伴\` | `%APPDATA%\ting-ear\dev\听伴\` |

**红线**：① 代码只改仓库源码，绝不改 `win-unpacked\` 里的打包文件；② 源码改动默认只对开发版生效，日常版需用户本轮明确要求才 `npm run package:daily`；③ 两版数据 / 配置 / Key 互不搬运（`sync:dev-data` 已停用）；④ 测试性导入、删书、改配置只在开发版；⑤ 不得靠窗口标题区分版本（两版都显示「听伴」）；⑥ 报告改动时必须写明生效范围，不得把「开发版正常」说成「日常版已更新」。

## CONTEXT.md 维护（强制）

- 任务归档时必须同步 CONTEXT.md（M/L 级强制，S 级可跳过）
- 触发条件：新增/删除/重命名源码文件、API/路由/IPC 变化、数据模型变化、架构变化、新坑点、功能状态变化、启动方式变化
- 文件索引表必须有「何时读」列
- 与实际代码一致，过时即更新；新文件入库索引，删除的文件移除
- 当前状态区块每次归档刷新
- 总长 ≤ 300 行，超出拆子文档

<!-- codebase-memory-mcp:start -->
# Codebase Knowledge Graph (codebase-memory-mcp)

This project may use codebase-memory-mcp to maintain a knowledge graph of the codebase.
Prefer graph tools over grep/glob/file-search for code discovery when they are available.

## Priority Order

1. `search_graph` - find functions, classes, routes, variables by pattern
2. `trace_path` - trace who calls a function or what it calls
3. `get_code_snippet` - read specific function/class source code
4. `query_graph` - run Cypher queries for complex patterns
5. `get_architecture` - high-level project summary

## When to fall back to grep/glob

- Searching for string literals, error messages, config values
- Searching non-code files
- When MCP tools return insufficient results
<!-- codebase-memory-mcp:end -->

<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph, a `.codegraph/` directory exists at the repo root. Reach for it before grep/find or raw file reads when you need to understand or locate code.

- MCP tool, when available: `codegraph_explore`
- Shell fallback: `codegraph explore "<symbol names or question>"`

If there is no `.codegraph/` directory, skip CodeGraph for this repo.
<!-- CODEGRAPH_END -->

---

# AI_AGENT_WORKFLOW v6.4 执行规范（本项目权威版）

> 本节是完整可执行的工作流规范，落地自用户桌面 AI_AGENT_WORKFLOW_final.md (v6.4)。
> 下个会话读这一节即可按规范执行，不需要原文件。与 `.trellis/workflow.md`（Trellis phase 机）并存：
> 本节管「风险分级/门禁/纪律」，Trellis 管「任务工件生命周期」，冲突时以本节为准。

## 项目形态（PROJECT-SHAPE）

Electron 桌面应用（渲染层 React+TS+Zustand / 主进程 Node），**无对外 HTTP API、无前端四态契约要求**。
- 契约一致性 → 仅适用于 IPC 通道（preload `window.api` + `global.d.ts` 类型）
- 验证命令：`npm run typecheck` / `npm run lint` / `npm test` / `npm run build`
- `contracts/` 目录不适用（无对外 API 契约）

## 0. 会话启动协议（每次会话开始按序执行）

```
STEP 1: 纯问答/不改项目 → 直接回答，不走流程；要改动 → STEP 2
STEP 2: 加载上下文
  1. READ AGENTS.md（本文件）+ CONTEXT.md（架构/索引/坑点）
  2. EXEC git status → 有未提交改动 → 先按 COMMIT-DISCIPLINE 收尾（commit 或标 [WIP-FAIL]），不留静默半完成
  3. EXEC git log --oneline -10 → 进度只信仓库
     · 当前分支 log 空 → git branch --all + git worktree list（防 worktree 误判）
     · 最近提交含 [WIP-FAIL] → 读失败记录，判断重做或接着修
  4. EXEC python .trellis\scripts\task.py current
     · 有 active task → 读 .trellis/tasks/<dir>/prd.md + design.md + implement.md
  5. 涉及代码 → codegraph explore "<符号/功能>"（MCP 优先，CLI 卡住用 rg 兜底）
STEP 3: 定位流程位置
  · 无 active task + 新需求 → §3 Open
  · S 级（明确根因小 bug/迭代）→ 不进流程，直接 定位→改→定向验证→commit
  · 有 active task + prd 确认 + 无 design → §4 Design
  · 有 active task + design 确认 → §5 Build
  · 有 active task + 实现 完成 → §6 Verify
  · 有 active task + 验收通过 → §7 Archive
```

记忆命中优先级：L2 `.trellis/tasks/<current>/` → L1 `.trellis/spec/` → L0 `CONTEXT.md` → L3 `.trellis/workspace/`（仅追溯）。冲突以时间戳新者为准并报 CONFLICT 待用户裁决，不自行选边。

## 1. 风险分级与流程路由

升级信号（任一命中则至少 M）：新增/改 public API（本项目=IPC 通道）、schema 变化、跨模块（>1 模块）、安全边界变化、无法可靠回滚。

| 等级 | 判定 | 流程 | 验证 |
|------|------|------|------|
| **S** | 文案/配置/明确根因小 bug | 定位→改→定向验证→commit | 定向 test + 人工抽查 |
| **M0** | 单文件/单模块、有现成参照 | Open(口头确认)→Build→Verify→Archive | typecheck/lint + 定向 test |
| **M1** | 跨模块但方案清晰、无需切片 | Open→Design(一页)→Build→Verify→Archive | typecheck/lint + test + 亲测 |
| **M2** | 全栈/多模块/需切片编排 | Open→Design(含切片)→Build(逐切片)→Verify(串联)→Archive | 全量 + 端到端亲测 |
| **L** | 数据迁移/核心架构/不可逆 | Open→Design→ExecFlow→Build→Verify→Archive | verify-full + 独立复核 + 回滚演练 |

**等级变动必须用户本轮对话确认，agent 不得自行升降级**（含时间盒超时）。

完成定义：DONE = 验收标准全满足 AND 门禁绿 AND 核心路径亲测 AND 无未说明风险 AND 已 commit AND push 已获用户显式批准。

## 2. 四件套与纪律

| 工具 | 触发 | 命令 |
|------|------|------|
| Trellis | 全程 | `python .\.trellis\scripts\task.py create/start/current/archive` |
| CodeGraph | 编码前定位/影响面 | `codegraph explore "<符号>"`（卡住用 rg） |
| Git | 每个逻辑单元完成时 | `git add <file> && git commit -m "<type>(<scope>): <desc>"` |
| DevTools | 运行时调试/验收 | Electron DevTools（渲染进程 console/network） |

**COMMIT-DISCIPLINE（强制）**：一个逻辑单元 = 一次当场 commit，禁止攒批；失败也留痕（`[WIP-FAIL]` commit 说明失败点与已做/未做边界）；严禁用 stash 躲避提交纪律。目的：对话中断后 git log 一眼看出做到哪。

**硬规则**：
```
RULE: 编码前 codegraph explore / rg 确认无重复实现
RULE: CodeGraph/研究结论写入文件，不只留在对话
RULE: Build 阶段禁止绕过 prd/implement 改需求
RULE: 禁止 except: return [] / .catch(() => []) 静默吞错（错误必须可见：Toast/logs.json）
RULE: 垂直切片按顺序执行，不跳
```

## 3-7. 阶段要点

**Open（§3）**：`task.py create` → 只问会改变范围/验收/路线的高价值问题（≤5）→ 写 prd.md（需求/例子/验收标准/不做项/影响范围/风险回滚）→ 用户确认 → `task.py start`。

**Design（§4）**：M0 跳过；M1 写一页 design.md（架构/契约/数据模型/回滚/实现顺序=commit 切分）；M2 加切片清单（>4 IPC 或 >2 页面再拆）；L 加 exec-flow.md。用户确认后才进 Build。

**Build（§5）**：按 design 顺序实现；范围锁——Build 中禁改 prd/design/验收，新想法进 change-backlog.md，影响正确性则 STOP；契约内错误自修重试 1 次，超契约范围立即停等用户。

**Verify（§6）**：跑 typecheck+lint+test；Web/Electron 亲测 console 无未解释 error；**理解层审查**（核心）：任取一条验收标准 → 能指到具体代码行 + 具体测试/命令，无「假完成」（未去 Mock/占位页/静态伪装数据均不过）；同一根因失败 2 次换策略，禁第 3 次盲重试。退出 = 用户亲自验收通过。

**PUSH-GATE（强制）**：任何 `git push`/发布必须用户本轮明确授权（如「可以推」）。静默 push = 严重违规。

**Archive（§7）**：1) delta spec → `.trellis/spec/`（可复用长期约束 7 天内收敛，task 是孵化地不是并存地）2) `task.py archive` 3) 更新 CONTEXT.md（触发条件见上方「CONTEXT.md 维护（强制）」块）4) 归档 commit（只含知识回写文件，业务代码已在 Build 当场提交）5) push 需批准 6) 返工>1 或流程逃逸 → 写复盘（分级是否准确/返工根因/时间盒/逃逸/可沉淀规则）。

## 8-9. 范围锁与时间盒

执行中新需求：写 change-backlog.md；不影响正确性 → 延期；影响 → STOP 重开 plan。严禁 Build 中临时改总体设计/接口契约/验收标准。

时间盒（超时均**提议**动作，需用户确认）：S 全流程 30min（超时提议升 M）；M Design 2h（提议拆分）；单切片 4h（STOP 分析）；同根因调试 2 次（换策略）。逃逸：S→M 补需求卡；M→L 补 Design+回滚方案；L→M 需用户确认风险；不允许静默降级。

## 10. 质量门禁

```
GATE: 需求可验证（验收标准/不做项/风险/回滚已写）
GATE: 自动门禁（typecheck + lint + test + build 适用项）
GATE: 错误可行动（分类+保留原因+用户可见；禁止静默吞错）
GATE: 契约一致（IPC: preload ↔ global.d.ts ↔ handler 三方一致）
GATE: 数据安全（密钥不入库；写盘走原子写；重要数据有备份/.bak）
GATE: 单点定义（配置/常量/token 不跨层重复）
GATE: 真实路径验收（核心路径从真实入口走通，亲测）
GATE: 版本可恢复（已 commit；L 级演练回滚）
```

高频反模式（审查逐条对照）：

| 类型 | 表现 | 解法 |
|------|------|------|
| Pipeline stage regression | 后级把前级改对的又搞坏 | 后级只消费前级产物，不重复"修" |
| Invariant violation | 同一不变量 A 处校验 B 处放宽 | 收敛 single enforcement point |
| Silent clobber | 后写覆盖前写正确数据 | 显性合并或加锁 |
| False readiness | 假完成（占位/Mock 未去） | 完成定义不含占位，Verify 走真实路径 |
| Leaky pipeline | 各阶段各写一套规则 | 收敛 canonical 出口 |

## 命令速查（本项目）

```powershell
# Trellis
python .trellis\scripts\task.py create "<名>"   # 建任务
python .trellis\scripts\task.py start           # planning → in_progress
python .trellis\scripts\task.py current         # 当前 active task
python .trellis\scripts\task.py archive         # 归档

# 验证（verify 入口）
npm run typecheck   # tsc 双 tsconfig
npm run lint        # eslint electron/ src/
npm test            # tests/ 全量（单文件失败不短路）
npm run test:one -- tests/foo.test.ts
npm run build       # electron-vite build
npm run package:daily # 发布到日常版 D:/TingEar/app/win-unpacked/（需用户本轮明确要求）

# Git 提交格式
<type>(<scope>): <描述>   # type: feat/fix/refactor/docs/test/chore/perf
```

- 分支策略：简单改动直接在 main；复杂/跨会话任务 `git worktree add ../ting-ear-<name> feat/<name>`
- 改清洗/分句后必须 `npm test`；改 IPC 后必须 `npm run typecheck`



