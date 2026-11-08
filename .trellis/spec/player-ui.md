# 播放器 UI 约定

> 适用范围：`src/App.tsx`（根布局）、`src/components/TitleBar.tsx`、`src/components/SideNav.tsx` / `SideNavView.tsx`、`src/components/reader/AiPlaybackCapsule.tsx`、听书底栏（ProgressBar + ControlBar）
>
> 最近核对：2026-11-08（自 `CONTEXT.md` 拆出；TitleBar 行含 P1-2 快捷键帮助按钮）
> 母文档 `CONTEXT.md`「播放器 UI 约定」留指针，细节以本文件为准。

---

| 区域 | 内容 |
|---|---|
| 根布局 | 外层 `flex-row`：侧栏**通顶全高**占左列，主区列 `flex-1 flex-col min-w-0 min-h-0`（TitleBar + 视图） |
| TitleBar | 拖拽 + 窗控 + 快捷键帮助按钮（非沉浸分支窗控区左侧 Keyboard 图标，`?` 键同效）；非沉浸 `h-8` 只盖主区，沉浸时透明细条仅窗控（沉浸分支不渲染帮助按钮） |
| 侧边栏 | 通顶列；宽度 `w-52`/`w-14` 在 `SideNavView` 内部 |
| 播放器顶栏 | 章节/版本/搜索/字幕等；**无**沉浸按钮 |
| 沉浸开关 | TitleBar 按钮（仅播放器视图传 `onToggleImmersive`）；沉浸时侧栏 `w-0`、TitleBar 透明窗控 |
| AI 阅读底栏 | `AiPlaybackCapsule`（可拖拽）；隐藏完整 ProgressBar+ControlBar |
| 听书底栏 | 左倍速/音量 · 中播放包绕 · 右音色/在线离线 |

沉浸：侧栏/顶栏/底栏隐藏；离开 `player` 视图自动退出。

快捷键帮助：`ShortcutHelpDialog`（`src/components/ui/`）由 TitleBar 键盘按钮或 `?` 键唤起（输入框聚焦/设置/选章弹层时 `?` 不触发）；应用内键来自 `APP_SHORTCUTS`、全局键来自当前设置加速器，Esc/点遮罩关。

## 侧栏 IA（SideNav）

- 分组：书架（首页）→ 「正在读」（有书才显示）→ 「我的」（书签/历史）→ 「工具」（快速文本/日志，折叠组；「清洗格式」页已删）→ 底部设置 + 展开/收起
- 展开 `w-52` / 收起 `w-14`（图标栏）；展开状态 + 工具组折叠持久化到 localStorage（`utils/navChrome.ts`），数据/持久化在 `SideNav` 包装层，`SideNavView` 纯展示（可 SSR）
- 收起时工具图标全量展示（可达性），展开时按 `toolsOpen` 折叠；正在工具视图时视为工具组打开