# Design — 全库对话重做 + nmem UI 去除

## 路线（S2 已有页面美化 / B 外观覆盖对齐）

- 产物：代码工程；框架 React 18.3.1；TDesign 现状 = 缺失；资源动作 = **不补包**，沿用现有 Tailwind + 语义 token + lucide-react。
- 不引入 `--td-*` 变量、不加载 TDesign JS/CSS、不使用 `t-*` 真组件。理由：项目已有严格 UI token 门禁（禁 gray/slate、禁 `dark:` 变体）与主色「太古蓝」品牌锁定，引入第二套设计语言会造成双轨。
- **偏离记录**：TDesign M01 Usage-7/8 强制 `tdesign-icons-react` 图标与 `--td-*` token；本任务不遵守，图标沿用 lucide-react、颜色沿用项目语义 token。用户已明确选择"不装依赖"路线，此为有意偏离而非疏漏。
- 吸收的 TDesign 规范：8px 栅格间距、克制的圆角层级、语义色固定（品牌/错误/告警/成功不可对调）、页面<容器的背景层级、状态不只靠颜色、焦点环可见。

## 契约 / 数据模型

不新增、不修改 IPC / preload / `global.d.ts` / 数据结构。nmem 去除仅限 UI 层展示与交互；底层 `aiStore` 字段保留（避免主进程/工具注册悬空），只是不再在界面呈现。

## 实现顺序（commit 切分）

1. **切片 A — 全库对话外观（已有改动收尾）**：现有 5 文件 + `GlobalChatHero.tsx` 已实现 hero / 示例卡 / 顶栏引擎下拉 / 消息气泡 / 输入卡 / chips；本轮做审查与细节修正（TDesign 8px 间距、对比度、空态滚动、焦点保持），提交 `feat(ai): ...`。
2. **切片 B — nmem UI 去除·对话页**：`NmemBanner`（仅留本地向量分支）、`CapabilityMenu`、`AiChatPanel`、`AiGlobalChatView` 去掉远程入口与轮询，提交 `fix(ai): ...`。
3. **切片 C — nmem UI 去除·书架与设置**：`BookShelf`、`BatchActionBar`、`useShelfBatchOps`、`KbSection`、`catalog`、`KbSettingsPanel`，提交 `fix(settings): ...`。
4. **切片 D — 验证**：typecheck + lint + test + 开发版实机截图。

## 关键边界

- `NmemBanner`：保留 `bookIngestStatus` 本地向量进度（上传/分块/向量化/取消）与 partial 提示；删除 `status==='checking'|'offline'` 横幅、`failed/none/unknown` 的「同步本书」、远程索引进度。
- `CapabilityMenu`：删除 `nmem`/`onToggleNmem` props 与「知识库（NMEM）」行；保留 `forceCallMode` 的 `academic`/`web` 强制项（它们不是 nmem）。
- `ChatInput` / `ChatMessages` 的 `variant === 'global'` 分支保持隔离，书内侧栏零改动。
- `KbSettingsPanel`：保留「建立向量库 / 重建向量库」与 `vecDot`；删除远程状态点 / 同步 / 对账 / 孤儿源 / 游离源。
- `BookPickerDialog` 的"可检索"覆盖标记来自本地 `kbOverview`，保留。

## 回滚

按切片逐个 `git revert`。主进程与服务层未改动，无数据迁移，回滚无副作用。
