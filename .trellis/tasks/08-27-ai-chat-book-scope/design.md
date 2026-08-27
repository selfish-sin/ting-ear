# AI 对话全书/本章模式 - Design

## 架构

**三层改动**（渲染层 / 主进程 prompt / 共享类型），无 IPC 新增（`aiConvCreate` 已支持 `{scope:'book'}`；`ai-history` 的 `ensureActiveConversation(scope:'book')` 早已存在）。

### 渲染层 `src/stores/aiStore.ts` + `src/components/ai/*`
1. **新建对话确认框**：AiChatPanel 头部「新建对话」→ 弹对话框（复用 `ui/ConfirmDialog` 皮肤或同族轻对话框）单选「全书 / 本章」，默认「本章」；确认后：
   - 本章 → `aiConvCreate(bookId, '新对话', { scope:'chapter', chapterKey: currentChapterKey })`（现状）
   - 全书 → `aiConvEnsure(bookId, { scope:'book' })` 或 `aiConvCreate(..., { scope:'book' })`
   - `sendMessage` / `clearHistory` / `newConversation` 三条创建路径按**当前会话 scope** 分支（chat 时若 active 是全书会话就建全书，是章会话建章）
2. **头部小标识**：会话标题旁 scope 徽标（「全书」/「本章」小 pill），只读展示，复用现有 pill 样式。
3. **切章豁免**：`syncChapter` 开头加判断——若当前 active 会话 `scope === 'book'`，直接 return（不切走、不 newConversation）；章会话仍走现有 aiConvEnsure 跟随逻辑。

### 主进程 `electron/services/ai/`
4. **`AiChatPayload` 增 `scope?: 'chapter' | 'book'`**（渲染层从 active 会话带入；缺省=chapter 兼容旧调用）。
5. **`buildPromptMessages`**：`scope==='book'` 时
   - 跳过 `fullTextPrompt`（`includeFullText=false`，渲染层 startGeneration 也应不注入 fullText——双保险）
   - 新增 **bookOutline 层**：主进程读 `outlines/<bookId>.json`（`ChapterOutlineRepository`），取全部章记录的 schema=3 `summary` 按章序拼接成 `<book-outline>` user 消息，前缀说明「以下是全书各章内容简述…」；预算 ≈12000 字，超长按章序截断（宁可前面完整）。
   - 插入位置：与 chapterFullText 同位（sourcePrompt 之前）。
   - 预算守卫里该层标签 `BOOK_OUTLINE_TAG`，超限丢弃顺序排在 chapterFullText 之后、web 之前（保守：大纲层可丢，检索证据保留）。
6. **缺口兜底**：主进程统计有 summary 的章占比；`< 50%` 头发 summary 层并在事件里带 `bookOutlineDegraded: true`，渲染层侧栏小字提示「全书概要缺失，仅检索作答」；`>= 50%` 正常发层。不现场补生成。

## 契约
- `AiChatPayload.scope?: 'chapter'|'book'`（可选，向后兼容）
- IPC `ai:chat` 不变；`AiChatPayload` 透传到 `buildPromptMessages`
- `bookOutlineDegraded` 走现有 `ai:chat:done` 事件扩展字段（可选布尔）
- 会话数据：`AiConversation.scope` 已存在；`ConversationNav` 的「旧 ·」标签逻辑改为：scope=book 正常展示（去「旧 ·」前缀），仅对历史遗留 book 会话也正常恢复

## 数据流
```
新建对话确认框(本章|全书)
 → aiConvCreate/Ensure(scope)
 → 头部标识显示 scope
 → sendMessage: payload.scope = activeConv.scope
 → buildPromptMessages:
      scope=book → 无 chapterFullText + bookOutline 层 + 整本检索(search_book 不带 chapter_only)
      scope=chapter → 现状(章全文 + 该章优先检索)
切章事件 → syncChapter → active 是 book 会话? return（豁免）: aiConvEnsure 跟随
```

## 回滚形态
- 删 `AiChatPayload.scope` 读取 → 全书会话语义失效但无崩溃（回退为现状）
- 删 bookOutline 层代码 → 全书会话只剩整本检索
- 确认框回滚：newConversation 恢复直建章会话
- 会话数据全部复用已存在 schema，无迁移