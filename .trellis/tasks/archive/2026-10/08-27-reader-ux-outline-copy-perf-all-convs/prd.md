# 阅读器体验三连优化 - PRD

## 需求
解决三个已确认的前端体验问题：①本章简述（大纲）面板文字不可复制且有拖拽幽灵；②切章/开书/页面切换时整体卡顿；③对话历史只显示本章会话，其他章的会话找不到。

## 具体例子
- 在大纲面板拖选文字 → 期望：正常选中并可 Ctrl+C；实际：触发原生 drag 出现幽灵影像，选区被破坏
- 朗读/点句/切章时 → 期望：界面跟手；实际：整棵阅读器树（含大纲面板 ReactMarkdown）每句重渲染，有可感知卡顿
- 历史下拉 → 期望：能看到全书所有章的会话并点击跳到对应章节；实际：只显示当前章会话，其他章会话无处可寻

## 验收标准
- [ ] 大纲面板可拖选文字、Ctrl+C 复制成功，无拖拽幽灵
- [ ] 大纲面板头部有「复制」按钮，一键复制整篇简述原文
- [ ] AI 流式回答期间 ConversationHistory / ChapterOutlinePanel / ReaderHeader 不重渲染（React.memo + selector 订阅）
- [ ] 删除未挂载的 `src/components/ai/ConversationNav.tsx`，全仓库无引用残留
- [ ] 对话历史下拉有「全部 | 本章」分段控件，默认「全部」
- [ ] 「全部」视图列出该书所有会话，每行显示所属章节名；全书会话带「全书」标照旧
- [ ] 点击其他章的会话 → 自动跳转到对应章节（不触发朗读）并切换会话
- [ ] 会话所属章节已不存在（重分章后 key 失配）→ 行内显示「章节已变动」，点击只切会话不跳章
- [ ] npm run typecheck / lint / 相关测试通过

## 不做项
- 不动后端 / IPC / 数据层（章节标题在渲染层由 structure 计算，不新增字段）
- 不做跨书全局会话列表
- 不做书架卸载重挂优化（App.tsx 视图切换策略，风险大收益不确定，本轮不动）
- 不深挖 ContentCards 虚拟化测量路径（memo 隔离后如仍有卡顿再另开任务）

## 影响范围
- `ChapterOutlinePanel.tsx`（复制 + memo）
- `ReaderHeader.tsx`（memo）
- `ConversationHistory.tsx`（全部/本章视图 + 跳章）
- `AiChatPanel.tsx` / `AiReaderView.tsx`（onJumpToChapter 通道）
- 删除 `ConversationNav.tsx`
- 测试：readerComponents / aiComponents 相关用例

## 风险与回滚
- 风险等级：M1（跨 4 个组件 + 删 1 文件，方案清晰无需切片）
- 不可逆操作：无（纯前端，git revert 即回滚）
- 回滚方式：revert 对应 commit
