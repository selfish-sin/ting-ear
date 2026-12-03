# 全库对话页视觉重做 + nmem 入口清理（global-chat-redesign）

## Goal

把侧栏「对话」Tab 的全库对话页（`AiGlobalChatView` → `AiChatPanelContent variant="global"`）从"居中窄列 + 表单式空态"改成有品牌感、更成熟的现代对话页，视觉语言对齐 TDesign（不安装依赖）；同时移除已停用的**远程 nmem 知识库**在 UI 层的全部入口（仅 UI 层，主进程 IPC 与 `search_nmem` 工具注册保留）。

## Requirements

### A. 全库对话外观（TDesign 视觉对齐，不装依赖）

- 空态：品牌标 + 一句问候 + 3 张示例问题卡片 + 居中输入框（示例卡在输入框上方）；整组竖向居中，窗口矮时可滚动。
- 顶栏：会话标题（点击改名）+「全库」标识 + 覆盖说明；引擎切换由原生 `<select>` 换成自定义下拉；历史 / 新对话改为带文字按钮。
- 消息：用户消息 = 实心主色气泡（右对齐）；助手回答去掉灰底，改成头像 + 通栏正文，操作按钮与追问建议与正文左对齐。
- 输入区：单张抬升卡片；「指定书」入口与「思考」并入工具条；已指定的书作为卡片内 chips；去掉下方「Enter 发送」提示行。
- 视觉语言按 TDesign：8px 栅格间距、克制的组件形态、层级用 `bg-canvas < bg-surface < bg-surface-muted`，语义色固定。
- 只用语义 token（canvas / surface / fg / line / primary），不写 gray/slate 与 `dark:` 变体；不改 IPC、不改数据结构。

### B. nmem UI 入口去除（仅 UI 层）

- 对话页：删除 `NmemBanner` 的远程状态/重试/同步本书条（**保留本地向量**进度与 partial 提示）；删除 `CapabilityMenu`「知识库（NMEM）」行与 `nmem/onToggleNmem` props；删除 `AiChatPanel` / `AiGlobalChatView` 的 nmem 状态轮询与 `capability.nmem` 传递。
- 书架：删除右键「同步到知识库」、批量栏「同步知识库」及 `useShelfBatchOps` 的 `handleBatchKbSync`。
- 设置：删除 `KbSection` 的「NMEM 外部知识库」卡片与徽标、`catalog` 的 nmem 搜索锚点；`KbSettingsPanel` 删除远程同步/对账/孤儿源/游离源区块，保留本地向量行。
- **保留不动**：主进程 IPC（`ai:nmem:*` / `kb:sync-books` / `kb:remove-book` / `kb:delete-sources`）、preload 桥接、`search_nmem` 工具注册、`aiStore` 的 nmem 状态字段与订阅。

## Acceptance Criteria

- [ ] `npm run typecheck`、`npm run lint`（含 UI token 门禁）通过。
- [ ] 开发版实机：全库对话页空态 / 已有会话两种状态截图正常；浅色 / 深色都可读；控制台无报错。
- [ ] 功能不回归：发送 / 停止、引擎切换、新建 / 历史 / 重命名 / 删除会话、指定书与 chips、能力菜单、思考开关、强制调用、引用跳转、追问建议、版本切换均可用。
- [ ] 书内 AI 侧栏（阅读页右栏）外观与行为不变。
- [ ] 全应用搜索不到远程 nmem 的可点击入口（书架右键/批量/设置/对话横幅/能力菜单）；本地向量入口仍可用。

## 不做

- 不改书内 AI 侧栏布局、不改 AI 服务 / 提示词 / 检索逻辑、不改主进程 IPC / preload / 数据模型。
- 不安装 `tdesign-react` / `tdesign-icons-react`（用户已选"视觉对齐、不装依赖"路线）。
- 不动日常版（`npm run package:daily` 需用户另行明确要求）。

## 影响范围

`src/components/ai/`（AiChatPanel / ChatInput / ChatMessages / NmemBanner / CapabilityMenu / AiGlobalChatView / ConversationHistory / GlobalChatHero）、`src/components/BookShelf.tsx`、`src/components/bookshelf/`（BatchActionBar / useShelfBatchOps）、`src/components/settings/ai/KbSection.tsx`、`src/components/settings/catalog.ts`、`src/components/settings/KbSettingsPanel.tsx`。

## 风险与回滚

- 风险 1：书内侧栏与全库页共用组件，误改分支会波及书内面板；输入框在空态 / 会话态之间必须保持同一实例（否则首次发送后丢焦点）。
- 风险 2：nmem 与本地向量代码混在 `NmemBanner` / `KbSettingsPanel` 内，误删会砍掉本地向量能力。
- 风险 3：TDesign 图标红线（Usage-7/8）与"不装依赖"路线冲突，见 design.md 偏离说明。
- 回滚：`git checkout -- <改动文件>`（本任务未提交前），或回退对应 commit。
