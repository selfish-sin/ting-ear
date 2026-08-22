# 前端产品化改版

## Goal

功能已经齐。这一轮不改 TTS / AI / 导入 / 知识库逻辑，只把界面从「内部工具拼盘」收成阅读产品。

对标：书架学苹果图书 / 微信读书；听书学 Speechify + Spotify 正在播放；AI 侧栏学 ChatGPT 桌面 + Notion 划线；设置外壳保持现有左导航，只对齐控件。

## Confirmed

- 方案 B：产品化改版。不换皮、不大重构。
- 不改 store 业务语义、IPC、主进程、settings JSON 字段（侧栏展开用 localStorage）。
- 设置外壳（2026-08-13）不推翻。
- 日志保持终端气质，不做漂亮卡片。
- 实心主色按钮一律白字（推翻 2026-08-05「浅色主题深蓝字压蓝底」——发脏）。
- 点封面打开书；换封面只留菜单。
- 四波落地，每波可独立跑起来。

## Out of scope

- `electron/`、TTS 引擎、RAG、解析、向量库、大纲生成算法
- 新功能（新引擎、新检索、命令面板、无侧栏布局）
- 悬浮球 / 桌面字幕 / OCR 选区窗（独立小窗，本轮不改）
- 预选页（RangeSelector）只做皮肤对齐，不改两步流程
- 虚拟列表重写；只修明显估高/点击语义
- 阅读字体包、主题色运行时切换

---

## 1. 原则

1. **内容压过工具** — 打开先看到书。
2. **一套零件** — 按钮、空状态、下拉、开关、确认框全 app 共用。
3. **说人话** — 「第 12 章 · 12%」，不写「1842 句」「强制工具」「账本」。
4. **安静** — 次要控件 hover 才出现；动效 150–200ms；尊重已有 `prefers-reduced-motion`。

## 2. 窗框与信息架构

### 布局

现在：`TitleBar` 横贯全宽 → 下面才是侧栏 + 主区。

改成 Spotify / VS Code 结构：

```
h-screen flex-row
  SideNav（通顶，含 Logo）
  flex-col flex-1
    TitleBar（只盖主区，仍可拖、仍有窗控）
    主视图
```

沉浸阅读：侧栏 `w-0`（已有），TitleBar 切极简窗控（已有）。沉浸开关仍在阅读页，不进侧栏。

侧栏宽度：收起 `w-14`（56px），展开 `w-52`（208px）。展开状态记 `localStorage` 键 `ting-ear.nav.expanded`（默认收起，与现在一致）。工具分组记 `ting-ear.nav.toolsOpen`（默认 `false`）。

### 导航结构

`currentView` 联合类型不变：`shelf | player | bookmarks | history | logs | quicktext | textclean`。

```
听伴

书架
正在读          ← 有 currentBook 才渲染；展开时显示书名截断
                ← 没书时不出现（不再 disabled 灰按钮）

我的
  书签
  历史

工具            ← 可折叠，默认收起；当前 view 落在组内时自动展开
  快速文本
  清洗格式
  日志

────────
设置            ← 仍开 SettingsModal；打开时此项高亮
收起
```

「播放器」文案改为「正在读」。点进去仍是 `currentView='player'`，AI / 听书模式逻辑不动。

Logo：用 PNG/SVG 资源（现有 `icon.ico` 在 2x 发糊）。若仓库没有更高清图，先用 `icon.ico` 但容器 `rounded-xl` + 不拉伸锯齿；不为此新做品牌设计。

窗控：最小化 / 最大化 / 关闭统一 `w-11`；关闭 hover 仍是红底白字。还原图标只用一套。

### 顶栏

常态不再是空的 32px 废条。主区 TitleBar 只保留拖拽区 + 窗控。阅读页自己的 `ReaderHeader` 是内容顶栏。书架不另做第二顶栏。

---

## 3. 设计系统

已有 `.btn-primary` / `.btn-secondary` / `.icon-btn` / `.field-input` / `.chip` / `.nav-item` / `.panel-surface`。本轮补齐并强制使用。

### Token 锁死

| 用途 | 规则 |
|---|---|
| 圆角 | 控件 `rounded-lg`；按钮/输入 `rounded-xl`；卡片 `rounded-2xl`；胶囊 `rounded-full`。禁止页面私自 `rounded`（4px） |
| 实心主色按钮 | `bg-primary text-white`（浅色/深色都白字）。`.btn-primary` 改成白字；KB/发送钮跟走 |
| 开关 | 只用 `SettingsSwitch`（可抽到 `src/components/ui/Switch.tsx` 再让 settings primitives 转调）。禁止原生 checkbox 当开关 |
| 分段 | 一种：灰底 + 白滑块（历史页那种），抽成 `SegmentedControl` |
| 下拉 | 禁止业务页原生 `<select>`。用 `AppSelect`（包 `AnchoredDropdown`，portal，避开毛玻璃裁剪） |
| 空状态 | 只用 `EmptyState` |
| 确认 | 破坏性操作用 `ConfirmDialog`。系统 `confirm()` 从渲染层清掉（设置页危险区、数据迁移可留到本波最后） |
| 辅助字号 | 界面辅助信息 ≥ 12px。`text-[10px]` 只允许进度数字、格式角标、快捷键 |
| 灰阶 | 新代码走 `surface` / `dark-surface` / `dark-raised` / `dark-border`。不再新写 `dark:bg-gray-800` |
| Hover | 中性：`hover:bg-black/5 dark:hover:bg-white/5`；可点主色：`hover:bg-primary/10 hover:text-primary` |
| 动效 | 颜色 150ms；位移/缩放 200ms ease-out；按压 `active:scale-95`。不加页面切换 fade（播放器 hidden 挂载，fade 会闪） |

### 新零件（`src/components/ui/`）

1. **EmptyState** — `icon` + `title` + `description` + 可选 `action`。图标统一 48px 容器，不是 16/12 混用。
2. **ConfirmDialog** — 标题、说明、可选 checkbox（例如「同时删除远程知识库源」）、取消 / 危险或主按钮。Esc / 点遮罩关闭。焦点陷阱。
3. **AppSelect** — 替代原生 select。键盘上下 + Enter。
4. **SegmentedControl** — 书架视图切换、历史时间范围、日志级别共用。
5. **PageToolbar** — 次级页顶栏：左标题/搜索，右动作。书签/历史/日志/快文本/清洗共用，避免再复制 `panel-chrome px-4 py-2 border-b`。
6. **ContextMenu submenu** — `ContextMenuItem` 增加可选 `submenu?: ContextMenuItem[]`。悬停或 → 展开二级。无 submenu 时行为与现在完全一致。

设置 primitives 继续用。`AiSettingsPanel` 私有 Switch/input 在第 4 波改接到 primitives，本轮不拆 1700 行文件结构。

---

## 4. 书架

文件：`BookShelf.tsx` + `bookshelf/*`。不改 album/book store 语义。

### 封面点击（P0）

- 网格封面、列表封面、整卡空白处：`onOpen(book)`。
- 「更换封面」只出现在右键 / 更多菜单。
- 去掉封面 hover「更换封面」黑遮罩。

### Chrome 收成一行

顺序：

```
[搜索 弹性占满] [排序 AppSelect] [网格|列表 Segmented] [缩放 仅网格] [+ 菜单] [N 本]
```

`+` 菜单：导入书籍、新建专辑。工具条不再永远放一颗实心「导入书籍」（空态除外）。

专辑 chips：

- 选中用浅底 + 主色字（`bg-primary/10 text-primary`），不用 `chip-active` 实心白字。
- 删除 X 仅 hover 出现；收藏专辑无 X。
- 有专辑时面包屑保留，铅笔仅 hover。

### 卡片

- 勾选、更多、星标：默认隐藏，`group-hover` / 焦点 / 多选模式才出现。多选模式下勾选常驻。
- 格式徽章从封面挪到标题行，或去掉。封面保持干净。
- 进度文案：`第 x 章 · 12%`。没有章标题时用 `已读 12%`。不写「N 句」。
- 选中态：一条 `ring-2 ring-primary/30` 即可，去掉封面 inset ring + 卡 border 三重描边。
- `hover:-translate-y-0.5` 保留，时长 200ms。

### 继续阅读

- 「全部书籍」顶上最多 3 本，按最近阅读横排（不够 3 本有几本算几本）。
- 进专辑也显示该专辑内最近在读。
- 每张：封面、书名、章名、进度条、右侧进入箭头。点整卡打开。

### 空状态三分支

| 条件 | 标题 | 说明 | 动作 |
|---|---|---|---|
| 书架 0 本 | 书架还是空的 | 拖入 EPUB / TXT / PDF… | 导入书籍 |
| 当前专辑 0 本 | 这个专辑还是空的 | 从「全部书籍」加入，或导入新书 | 返回全部书籍 |
| 搜索无结果 | 没有匹配「xxx」的书 | — | 清除搜索 |

拖入覆盖层保持现有「释放以导入」，这是现在最好的一块，不动结构只对齐圆角。

### 右键

一级最多 6 项：

1. 打开
2. 选择章节
3. 收藏 / 取消收藏
4. 加入专辑（已有则「从专辑移出」）
5. 更换封面
6. 删除（danger）

二级「更多」：重命名、导出书签、导出音频、同步知识库、切除空格、清洗格式、重新生成封面。

### 批量条

主按钮：加入专辑、删除。其余进「更多」。删除走 `ConfirmDialog`，可选「同时删除远程知识库源」——一次对话框，不再连弹两个 `confirm`。

### 多选

保留长按刷选（已实现）。补桌面语义：Ctrl 点切换、Shift 范围选。Enter 打开聚焦的书。Delete 在多选时触发批量删除确认。

### 加载

书架解析中的第三种 spinner 删掉，走全局 `LoadingOverlay`。Toast 使用 `z-toast`（400），加载时仍可见。

---

## 5. 阅读器与听书

### 共用顶栏 `ReaderHeader`

高度 `h-11`（44px）。左章节，中模式切换，右工具。`ModeSwitch` 保持两段，选中实心主色白字。

`AiPlaybackCapsule` 留在 AI 模式顶栏右侧工具区之前；预览字 ≥ 12px。

### AI 阅读正文

`ContentCards` / `ContentCard` 连续排版保留。当前句高亮保留。划线 `SelectionPopup` 基本不改（本轮最像样的一块）；窄屏时次要动作进溢出。

右键：常用（问 AI / 引用 / 从此播放）一级；全书大纲进二级。

### 听书 `PlayerView`

不改逐句播放数据模型。视觉从「调试器」收成「正在听」：

- 句号默认隐藏，hover / 当前句才显示。
- 已读句用降低对比，不用死灰；当前句保留左竖条 + 主色浅底。发光动画仅播放中。
- 行内书签输入改短弹出（取消 / 保存），不要把句子行撑乱。
- 顶栏工具：搜索、书签、字幕等收进「更多」如果一行放不下；常用保留搜索 + 字幕。

### 底栏 `ControlBar`

布局三栏保留（左倍速音量 / 中播放 / 右音色）。改动：

- 音量：保留静音按钮，中间改成可拖滑条（现成 `input[type=range]` 样式已有），不再只靠 +/-。
- 倍速：点击数字弹出分段 0.8 / 1.0 / 1.2 / 1.5 / 2.0，仍可用 +/- 微调。
- 主播放键保持现有大圆 + `btn-bounce` + `active:scale-95`。
- 「在线/离线」改成图标 + tooltip，文案「系统语音」/「在线语音」，不要只写 WiFi。

### 其它

- `PlayerOSD`、进度条跨章逻辑不改。
- ErrorBoundary：对用户隐藏 componentStack；主按钮「重新加载」；次按钮「复制详情」。

---

## 6. AI 对话（重点加厚）

不改 `aiStore.sendMessage`、IPC、引用协议。对标 ChatGPT 桌面 / Claude：下面是对话，底栏是会往上长的输入卡。现在像运维台——顶上两排按钮、输入死锁两行、发送被「强制」「学术」挤成 32px。

侧栏默认宽度 400px（现在 360），最小仍 280，最大仍 560。拖拽调宽保留。

### 6.1 现在哪里挤

打开侧栏，消息区上面最多叠 5 层：标题工具 + 五色 pill + 未配置横幅 + 知识库横幅 + 「本轮导航」。底栏 `textarea rows={2}` 且 `resize-none`，高度不会随字数变（`max-h-32` 形同虚设）。「强制」「学术」和发送挤在同一行。

### 6.2 输入卡（自动上移）

学 ChatGPT：底栏是一张圆角输入卡，打字时整张卡变高，消息列表被顶上去（flex：消息 `flex-1 min-h-0`，输入 `flex-shrink-0`）。

```
┌──────────────────────────────────┐
│ 引用 1  引用 2                    │  ← 有引用才出现
│                                  │
│  问问这一章…                      │  ← 自适应高度
│                                  │
│  [+]  书内 · 联网            [↑] │  ← 底行：工具 + 状态 + 发送
└──────────────────────────────────┘
Enter 发送 · Shift+Enter 换行
```

高度规则：

- 空：约 3 行（72px 文本区）
- 随内容 `scrollHeight` 长高，上限 `min(240px, 面板高度的 40%)`
- 超过上限文本区内滚，卡片不再长
- 发送后收回 3 行
- 中文输入法组合中不发送（已有 `isComposing`，保留）
- 实现：`textarea` 去固定 `rows={2}`，`onInput` 设 `height = min(scrollHeight, max)`；不要用 CSS `rows` 锁死

发送键：卡片右下圆钮，有字才亮。生成中换成停止。不要再把「强制」「学术」放在发送旁边。

底行左侧 `[+]` 打开工具菜单。旁边一行浅字显示已开能力，例如「书内 · 联网」。一个都没开则不显示这行字。

卡片外、底边一行 12px 提示：`Enter 发送 · Shift+Enter 换行`。未配置时输入卡禁用，提示改成「去设置配置 AI」链接。

引用 chips 留在卡片内顶部，主色浅底，不用翠绿。

### 6.3 按钮搬家表

| 现在 | 去哪 |
|---|---|
| 顶栏「AI 对话」+ 翠绿 Sparkles | 标题改成当前章名（如「第 12 章」），副标题「本章对话」。图标用主色 |
| 新建对话 | 顶栏保留（高频） |
| 历史 | 顶栏保留，点开加宽面板，每项显示章名 |
| 知识库按钮 | 挪进历史面板顶，或顶栏 `⋯`。对话顶栏不再放数据库图标 |
| 删除当前对话 | 进 `⋯`（确认框）。不要和「新建」抢 |
| 收起 | 顶栏最右保留 |
| 书内 / 记忆库 / 联网 / 学术 / MCP 五色 pill | **全部离开顶栏**，进输入卡 `[+]` 菜单「默认能力」（仍写 settings） |
| 输入旁「强制」 | `[+]` 菜单「本轮 · 先查资料再答」，发送后复位。不写「强制」 |
| 输入旁「学术」 | `[+]` 菜单「本轮 · 先查论文」，发送后复位 |
| 消息上「复制/编辑/朗读/重新生成/删除」文字按钮 | hover 才出、只图标；用户气泡不再叠第二颗垃圾桶 |
| TurnNav「本轮导航 · N 问」 | 去掉。历史多时用「显示更早的 N 条」（已有） |
| 未配置横幅 + Nmem 横幅叠两层 | 同时只显示优先级最高一条：未配置 > 同步失败 > 离线。知识库进度仍用横幅 |

`[+]` 菜单结构：

```
默认能力（改了就记住）
  书内检索     开关
  记忆库       开关
  联网         开关
  学术检索     开关
  MCP          开关

本轮（只对下一句，发送后关）
  先查资料再答
  先查论文
```

两个「本轮」互斥，与现在 `forceMode` 相同。

### 6.4 消息区

- 左右留白加大（`px-4`），气泡 `max-w-[92%]`。窄栏不要并排头像+气泡；**去掉头像**，用左右对齐区分你/助手。
- 用户气泡不要实心大蓝块。改成浅主色底 + 深色字：`bg-primary/10 text-gray-800`。
- 助手：无左边线、无翠绿。普通表面底。
- 操作：hover / 焦点才出图标。助手：复制、朗读、重新生成。用户：编辑、删除。错误态：重试。
- 证据芯片：0 命中且未调工具 → 不画。
- 流式用三点或细光标，不用翠绿竖条。用户上滚回看不强制拽底（已有）；离底超过一屏时右下出现「回到最新」。
- 空状态：一句话 + 三个本章问题芯片。点芯片 = 填入并发送。
  1. 这一章在讲什么？
  2. 有哪些关键概念或人物？
  3. 用更简单的话解释这一章

### 6.5 其它必须修的问题

- 会话按章隔离，标题必须带章名，否则切章会以为记录丢了。
- 小窗 `hidden md:flex`：窄屏 AI 整栏消失。改为始终可开；窄于 `md` 时用覆盖正文的抽屉。
- 划线 `SelectionPopup` 交互不改。
- 未挂载的 `ConversationNav` / `RetrievalCard` / `WebSourceTags` 本轮不复活、不擅自删文件。

### 顶栏（收束后）

只留：章名 +「本章对话」、新建、历史、`⋯`（知识库 / 删除当前）、收起。

---

## 7. 设置

外壳保留：左导航、搜索框、7 页、点 Esc / X 关。

本轮要改：

- **点遮罩关闭**（现在明确不关；改掉。有未保存清洗规则时先 ConfirmDialog）。
- 导航项加图标（外观/模型/对话/工具/知识库/清洗/系统）。
- 实心按钮白字。
- 外观页两种滑条视觉对齐（原生 range 套同一 track 样式）。
- 工具页：去掉顶上四枚重复状态条；每个工具 = 标题 + Switch + 折叠配置。
- 知识库行：书名 + 远程状态点 + 本地向量状态点 + 一个主按钮「同步」/「已是最新」。账本、强制重传、孤儿源进「详情」。术语「Nowledge Mem」在行内改成「云端知识库」，详情里可保留原名。
- 搜索：匹配项在左侧列出「页名 · 项名」，点击跳锚点（现在只滤导航）。不新做全文索引。
- `AiSettingsPanel` 的开关/输入 class 改接到 primitives。不拆文件。
- 清洗规则：试跑区默认折叠；开关改 primitives；页头不再重复标题。

系统页危险区 `confirm` 在第 4 波换成 `ConfirmDialog`。数据迁移那种双选择仍用对话框，不静默。

---

## 8. 次级页

共用 `PageToolbar` + `EmptyState` + `ConfirmDialog`。

| 页 | 改什么 | 不改什么 |
|---|---|---|
| 书签 | 空状态加「去阅读」；跳转图标改定位（`Redo`/`ArrowRight`）不是 Play；筛选只列有书签的书；去掉 📝 | 按书分组 |
| 历史 | 时间「下午 3:12 · 12 分钟」；左侧封面；可删单条（Confirm）；格式筛选改 AppSelect | 累计收听 / 活跃天数 |
| 日志 | checkbox → Switch；空状态用 EmptyState；可复制行 | 等宽、LIVE、自底向上 |
| 快速文本 | 按钮改 `.btn-primary` / `.btn-secondary`；字数旁「约 N 分钟」（按 400 字/分钟估算）；「工整」文案改为「清洗格式」与清洗页一致 | 大文本框流程 |
| 清洗 | 「返回」Check → 箭头；主按钮突出「规则清洗」；未处理时右侧 EmptyState CTA | 左右分栏、规则清洗后端 |
| 清洗规则（设置内） | 见设置节 | 正则试跑能力 |

---

## 9. 错误 / 加载 / Toast

- 启动与 `isLoading` 仍用 `LoadingOverlay`。删书架私有 spinner。
- Toast：`z-toast`，`rounded-2xl` 已有，保持。
- ErrorBoundary：人话 + 重新加载 + 复制详情。栈默认折叠。

---

## 10. 数据流与状态

| 状态 | 放哪 | 原因 |
|---|---|---|
| 侧栏展开 / 工具组展开 | localStorage | 不碰 settings schema / IPC |
| 书架缩放 / 网格列表 | 已有 localStorage，保持 | — |
| 能力开关 | 仍写 `settings.ai` | 行为不变，只搬家 |
| 本轮强制 / 学术 | ChatInput 本地 state | 已是这样 |
| currentView / readerMode | bookStore | 不改 |

无新 IPC。无新 settings 字段。

---

## 11. 文件

新建：

- `src/components/ui/EmptyState.tsx`
- `src/components/ui/ConfirmDialog.tsx`
- `src/components/ui/AppSelect.tsx`
- `src/components/ui/SegmentedControl.tsx`
- `src/components/ui/PageToolbar.tsx`
- `src/components/ui/Switch.tsx`（settings primitives 转调）
- `src/components/ai/CapabilityMenu.tsx`

主要改：

- `src/App.tsx` — 侧栏通顶布局
- `src/components/SideNav.tsx` — IA
- `src/components/TitleBar.tsx` — 只盖主区、窗控统一
- `src/styles/globals.css` — `.btn-primary` 白字、token
- `src/components/ui/ContextMenu.tsx` — submenu
- `src/components/BookShelf.tsx` + `bookshelf/*`
- `src/components/reader/*`、`PlayerView.tsx`、`ControlBar.tsx`
- `src/components/ai/AiChatPanel.tsx`、`ChatInput.tsx`、`ChatMessages.tsx`
- `src/components/SettingsModal.tsx` + 设置页对齐
- 次级页五个 view
- `src/components/ErrorBoundary.tsx`
- `CONTEXT.md` — 布局约定、侧栏 IA、零件清单

测试：改现有 `contextMenuComponents`、`settingsCatalog`、书架/阅读相关测试的 class / 文案断言。给 EmptyState / ConfirmDialog / AppSelect / SideNav 分组补轻量测试。不引入视觉回归套件。

---

## 12. 四波落地

每波结束应用能跑、现有功能可用。

**第 1 波 — 地基（第一眼）**  
零件库 + 侧栏通顶 + IA + TitleBar + 按钮白字 + ConfirmDialog/EmptyState 接入删除书/清历史等最刺眼的 `confirm`。

**第 2 波 — 书架**  
封面打开书、工具条一行、空态三分支、卡片 hover、继续阅读最多 3 本、右键砍短、批量主次、多选 Ctrl/Shift。

**第 3 波 — 阅读 / 听书 / AI**  
顶栏加高、听书去句号、音量滑条。AI：输入卡自动向上长高、按钮按搬家表挪走、消息去头像/去实心蓝泡、空状态推荐问、证据 0 不画、窄屏抽屉。

**第 4 波 — 次级页 + 设置对齐**  
PageToolbar、历史封面、设置遮罩关闭、KB 行压缩、开关/搜索、剩余 confirm、ErrorBoundary。

---

## 13. 验收

打开 App：侧栏通顶，一级只有书架（+ 有书时「正在读」），工具默认收起。

书架：点封面进书；搜无结果不显示「书架还是空的」；右键一级不超过 6 项。

AI 阅读：顶栏没有五色 pill；输入卡随字数向上长高；「强制」「学术」不在发送旁；空会话有 3 个问题芯片。

听书：句子列表不像行号调试器；音量可拖。

设置：点遮罩能关；实心按钮白字；知识库行一眼能点「同步」。

回归：导入、打开书、TTS 播放/暂停/跳句、AI 流式回答、引用跳转、知识库同步、清洗规则保存，行为与改前一致。

## 14. 风险

- `BookShelf.tsx` ~1650 行，第 2 波会大改 JSX；优先抽 toolbar/empty/menu，避免顺手改导入逻辑。
- 侧栏通顶改 `App.tsx` 布局，沉浸模式和拖拽区要手工点过。
- 毛玻璃 + 非 portal 菜单会裁剪；新下拉必须走 portal（已有 `AnchoredDropdown` 注释）。
- 播放器 hidden 挂载不能改成卸载，否则大书会再卡成未响应。
