# AI 回答 N 号版本回看 - Design

## 架构

四层改动：共享类型 / 渲染层 aiStore / 消息渲染组件 / 主进程历史持久化。无 IPC 变更——纯消息结构扩展。

### 共享类型（`src/types` / `electron` 对应类型）
```
AiAnswerVersion = {
  id: string            // 原消息 id 复用（保证定位稳定）
  parts: Part[]         // 文本
  status: 'complete' | 'error' | 'cancelled'
  error?: string
  sources?: AiSourceRef[]
  webSources?: WebLink[]
  steps?: TurnStep[]
  createdAt: string
}
AiHistoryMessage.versions?: AiHistoryVersion[]   // 落盘形态（同构，含 content 文本）
AiChatMessage.versions?: AiHistoryVersion[]       // 渲染形态（沿用现有 AiHistoryMessage 作为渲染模型）
```
设计要点：**消息体永远保存最新版内容**（regenerate 完成后流式写回消息体）；`versions[]` 按时间序存旧版（旧→新）。渲染时若用户选中某旧版，**展示数据从 versions[i] 取，不移动消息体**——避免切换时与流式写入打架，天然幂等。

### aiStore 变更
1. **`regenerate`/`retryError`**：删除 `kept = slice(0,index)` 这段；改为——把当前 assistant 消息的**当前内容**（parts/status/error/sources/webSources/steps/createdAt）push 进该消息 `versions`（或生成新 versions 数组），然后**在原位重置**该消息为空 streaming（保留原 id、requestId 换新），继续 startGeneration。
   - `retryError` 直接复用 regenerate（现已有的一行绑定，行为随 regenerate 改）。
   - **停止(cancel)行为不变**：`cancelStream` 该消息 status→cancelled、文本保留在消息体；用户此时若点重新生成 → 消息体（含半截）归档版本，新生成。
2. **`selectVersion(messageId, versionIndex)`**（新 action）：`versionIndex===0` 表示最新（消息体）；`>=1` 表示 `versions[versionIndex-1]`。存 `selectedVersionMap: Record<messageId, number>`（会话级，**不落盘**，重开回最新）。切换时清 `currentSources`（引用面板与展示版本一致），不打断其它消息。
3. **`toChatMessage`**：拷贝 `versions`（旧消息无字段 → 忽略）；`toHistoryMessages`：双向拷贝 `versions`。
4. 编辑重发/删除消息/清空会话**不动**：editAndResend 仍 slice 截断（不归档）；deleteMessage 整条删（含 versions）；clearHistory 整书清。

### 消息渲染组件（ChatMessages / 回答消息块）
5. **版本角标行**：渲染条件 `versions.length > 0`（单版本不显示）。一排数字 `1 2 3 … N+1`（最新=最后一位），当前选中高亮；`status !== 'complete'` 的版本数字旁加小标「⇋」（或斜体/半透明），表示未完成可回看。点击 → `selectVersion`。
6. **展示数据源**：该消息渲染时按选中索引取内容——`index 0` 用消息体，`>=1` 用 `versions[index-1]`；正文、EvidencePanel 引用、思考链区全部随所选版本（组件读同一个「展示对象」派生值，避免三处各取各的）。
7. 建议 chips（suggestions）与版本无关（挂在消息上，任何版本下都显示最后一批）。

### 主进程 `electron/services/ai/ai-history.ts`
- `AiConversation.messages` 的存储类型加 `versions?`；`normalizeMessages`/`migrate` 对旧数据：无 versions 字段 = 单版本，不做迁移改写（读时兼容即可）。
- save 路径原样写回（消息体=最新 + versions），无需特殊处理。
- 每书 200 条上限继续按消息计；版本体积可能增大，落盘前可用现有 `normalizeMessages` 的约束（截断超长文本）逐版本应用，防止单个版本爆体积。

## 数据流
```
regenerate(assistantId)
 → 归档: msg.versions.push({...msg 当前内容}); msg 重置为空 streaming（同 id）
 → startGeneration(流式写回 msg 消息体)
 → done: msg.status=complete/sources 等全部写回消息体（=最新版 vN+1）
用户点角标 N
 → selectVersion: selectedVersionMap[msgId]=N
 → 渲染组件取 versions[N-1] 展示（正文/引用/思考链整体切）
重开会话
 → ai-history 读出 versions[] → 渲染默认选中最新（selectedVersionMap 空）
```

## 回滚形态
- 删 versions 读写 → 行为回退为现在的「regenerate 删旧答」；已落盘的 versions 字段留在文件里无害（读时忽略）
- `selectedVersionMap` 纯内存，重启即清