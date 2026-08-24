# 前端产品化改版 — 总计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 不改 TTS / AI / 导入 / 知识库逻辑，把界面从内部工具拼盘收成阅读产品。

**Architecture:** 四波独立可运行。第 1 波先落地共用零件和窗框；后面各波只改自己的视图。禁止新 IPC、禁止新 settings 字段。

**Tech Stack:** Electron + React 18 + TypeScript + Zustand + Tailwind。测试是 `tests/*.test.ts`，`node --import tsx tests/<file>.test.ts` 或 `npm test`。无 vitest。组件测试用 `renderToStaticMarkup`。

**Spec:** `docs/superpowers/specs/2026-08-23-frontend-productization-design.md`

## Global Constraints

- 不改 `electron/`、store 业务语义、settings JSON schema
- 侧栏展开用 localStorage：`ting-ear-nav-expanded`、`ting-ear-nav-tools-open`（与现有连字符键风格一致）
- 实心主色按钮：`bg-primary text-white`（不要 `--on-primary-rgb` 当按钮字色）
- 中文注释、2 空格、单引号，与周围文件一致
- 测试风格：文件内 `assert`/`run` + `process.exit`；或 `node:assert/strict`
- 播放器 `hidden` 挂载不得改成卸载
- 不擅自删文件（即使用户没引用的 `ConversationNav.tsx` 等）
- 每任务结束可运行：`node --import tsx tests/<that-file>.test.ts` 再 `npm test` 相关文件

## 四波（按顺序，不要跳）

| 波 | 计划文件 | 结束后用户能感到 |
|---|---|---|
| 1 地基 | `docs/superpowers/plans/2026-08-23-frontend-productization-wave1-chrome.md` | 侧栏通顶、工具收进抽屉、确认框不再是系统弹窗 |
| 2 书架 | `docs/superpowers/plans/2026-08-23-frontend-productization-wave2-shelf.md` | 点封面打开书、空态说人话 |
| 3 阅读/AI | `docs/superpowers/plans/2026-08-23-frontend-productization-wave3-reader-ai.md` | 输入卡上移、按钮搬家、听书不像调试器 |
| 4 次级/设置 | `docs/superpowers/plans/2026-08-23-frontend-productization-wave4-secondary.md` | 书签历史清洗设置对齐 |

执行时一次只开一个 wave 计划。第 1 波完成后再开第 2 波。
