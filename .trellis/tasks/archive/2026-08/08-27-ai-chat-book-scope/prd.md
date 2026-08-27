# AI 对话全书/本章模式 - PRD

## Goal
AI 对话新增「全书 / 本章」两种 scope：新建对话弹确认框（默认本章）+ 头部小标识；全书会话不绑章、向后 prompt 注入全书大纲层。

## 需求
AI 对话现有会话按章绑定（`scope: chapter`），无全书视角入口。分章难分的书没法跨章讨论，且用户有时需要从整本书的广阔视角提问。新增「全书 / 本章」两种对话 scope：新建对话时确认模式（默认本章），对话可独立保存全书视角历史。

## 具体例子
- 用户在 AI 阅读第 5 章，点「新建对话」→ 弹确认框选中「全书」→ 会话标题旁出现小标识「全书」→ 问「这本书的主线是什么」「为什么主角最后要离开」→ 模型能引用多个章节作答，且该会话不随切章被顶掉。
- 默认情况：点「新建对话」→ 默认选中「本章」→ 回车即进入本章会话（现状行为，一次确认消除误触）。

## 验收标准
- [ ] 新建对话弹确认框：单选「全书」/「本章」，默认「本章」，Esc/遮罩/回车行为合理
- [ ] 会话标题旁有极小 scope 标识键（全书/本章），不占版面
- [ ] 全书会话 `scope:'book'` 独立存储，与章会话并列在会话列表，可切换/改名/删除/清空
- [ ] 切章时：章会话自动跟随（现状不变）；全书会话**不被**切章顶掉（切章事件不影响 active 的全书会话）
- [ ] 全书会话发送消息：prompt **不注入当前章全文**（`injectFullText=false`）、autoContext 只带书名
- [ ] 全书会话注入 `bookOutline` 层：`outlines/<bookId>.json` 各章 schema=3 summary 按章序拼接、预算约 1.2 万字超长顺序截断，正常情况下（书正常、大纲缓存齐全）该层出现在请求中
- [ ] 全书会话整本检索照常（search_book 不带 chapter-only）
- [ ] 大纲缓存缺口（该章无 summary）不现场补生成；缺口过半（>50% 章无 summary）时全书会话退化为纯检索并在侧栏小字提示「全书写概要缺失，仅检索作答」
- [ ] 全书会话的全书问题不打进 chapter full text 预检索（`shouldPrefetchBookRetrieve` 对 book_wide 已放行，验证不回归）
- [ ] 旧的 scope=book 会话不再显示「旧 ·」标签（恢复正常展示）
- [ ] typecheck / lint / 相关测试通过

## 不做项
- 不做「全书总概要」一键生成按钮（巨书成本高，检索+大纲缓存兜底）
- 不做对话内「当场切换 scope」（新建时选，会话归会话）
- 不自动补生成缺失大纲
- 不改听书模式

## 影响范围
- `src/stores/aiStore.ts`：新建对话确认框、sendMessage/clearHistory/newConversation 的 scope 分支、syncChapter 全书会话豁免
- `src/components/ai/ConversationNav.tsx` / `ConversationHistory.tsx` / `AiChatPanel.tsx`（新建入口+标识键）
- `src/components/ui/ConfirmDialog.tsx` 或新对话框组件（复用现成确认框皮肤）
- `electron/services/ai/ai-history.ts`：scope=book 已支持，核对列表/ensure 不回归
- `electron/services/ai/ai-service.ts` / 类型：`AiChatPayload` 增 `scope` 字段；`buildPromptMessages` 增 bookOutline 层；大纲缓存读取（主进程）
- `src/types`、preload 相关 IPC 类型

## 风险与回滚
- 风险等级：M1（跨模块：渲染层 + 主进程 prompt；无 schema 变更——scope 字段已存在于数据结构）
- 不可逆操作：无（纯新增行为，scope=book 会话与旧数据兼容）
- 回滚方式：新建对话回滚为旧行为（直接建章会话）即可，bookOutline 层仅作用 scope=book 会话语境，删掉字段即回退；会话历史数据结构不变