# AI 本轮强制工具、按章记忆、设置背景统一

## Goal

对话里工具痕迹太吵、模型常跳过联网；切章后记忆对不上；设置弹窗又不走应用背景。这次做这些可见的事：

1. 输入框旁加「本轮强制」开关：只影响下一条消息，发送成功后自动关。
2. 工具调用卡片默认收起，只留一行摘要。
3. 设置弹窗和背景页四段跟侧栏同一套半透明表面。
4. 回答正文里的普通 http(s) 链接点了用系统浏览器打开。
5. 按章对话记忆：离开再回来，该章历史还在。
6. 删掉「全书问答」入口（不好用）。
7. 收起 AI 侧栏期间切了章，再展开必须自动刷新到当前章会话。

## Scope

### In scope

- `src/components/ai/ChatInput.tsx`：发送按钮左侧加「强制」开关。
- `src/components/ai/AiChatPanel.tsx`：`onSend` 带本轮选项；展开侧栏时 `syncChapter(..., { force: true })`。
- `src/stores/aiStore.ts`：`sendMessage` 带 `forceTools`；修 `syncChapter` / 建会话必须带 chapterKey；删 `openBookWideConversation`。
- `src/global.d.ts`：`AiChatPayload.forceTools?: boolean`。
- `electron/services/ai/ai-service.ts`：`forceTools` 时走 agent，且 `toolChoice: 'required'`；问候类问题若强制也给工具。
- `src/components/ai/ToolTraceCard.tsx`：成功默认收起；调用中/失败默认展开。
- `src/components/SettingsModal.tsx`：外壳改 `panel-surface`。
- `src/components/settings/BackgroundSettingsPanel.tsx`：四段同一套 section 样式，去掉「组件浓度」单独高亮框。
- `src/components/settings/AiSettingsPanel.tsx`：内卡片从实心白改成半透明，避免压在透底弹窗上。
- `src/components/ai/ChatMessages.tsx`：正文普通链接走 `window.open`（已有 `setWindowOpenHandler` → `safeOpenExternal`）。
- `src/components/ai/WebCitationPopover.tsx` / `EvidencePanel.tsx` / `WebSourceTags.tsx`：打开链接抽成同一小函数，行为不变。
- `electron/services/ai/ai-history.ts`：`save` 不得丢掉 `scope`/`chapterKey`；`ensure` 不得误删有内容的章会话；旧 `scope=book` 一次性迁到当前章。
- `src/components/ai/ConversationHistory.tsx`、`ConversationNav.tsx`：去掉「全书问答」按钮。
- 测试：`tests/aiComponents.test.ts`、`tests/aiStore.test.ts`、`tests/toolAgent.test.ts`、`tests/aiHistory.test.ts`、`tests/backgroundSettings.test.ts`。
- `CONTEXT.md`：按章记忆、无全书问答、本轮强制、工具卡片默认收起。

### Out of scope

- 不抓取网页正文回填给模型。
- 不加顶栏常驻「强制」胶囊。
- 不改设置里 `agent.mode`（auto / tools / prefetch）的全局语义；本轮强制不写回设置。设置里「强制工具」仍是旧行为（走 agent，但 `toolChoice` 仍是 auto），本次不重做那三项。
- 不改 `chapterKey` 算法（仍是 `index:startIndex:sentenceCount`）。
- 不改知识库 / TTS / 大纲。
- 不把多章对话合成一条时间线。

## Confirmed Decisions

来自对话：

- **强制放在输入框旁，不是顶栏。** 只影响下一条，发送成功后自动关。
- **工具卡片默认收起。** 调用中或失败自动展开；用户点过之后听用户的。
- **设置背景要动。** 弹窗跟侧栏同一套 `panel-surface`；背景页四段对齐。
- **外链只打开浏览器，不让 AI 读页面。**
- **按章记忆必须回来还在。** 切到别的章再回来，该章说过的话要在。
- **全书问答删掉。** 入口、按钮、`openBookWideConversation` 都去掉。旧的全书会话不丢，迁到第一次打开的那一章。
- **收起后再展开要刷新。** 侧栏合上时切了章，展开必须加载当前章会话，不能还停在上一章。

## Design

### 1. 本轮强制开关

**界面**

`ChatInput` 发送按钮左侧，一颗可点的胶囊：

- 文案：`强制`
- 默认关
- 开：`bg-amber-100 text-amber-900`（深色对称 amber）
- 关：跟现有灰胶囊一致
- `title`：关着写「本轮由模型自己决定是否用工具」；开着写「本轮必须先调用工具再回答，发送后自动关闭」
- `aria-pressed` 反映开关状态
- 灰掉条件（任一）：
  - 未配置 AI
  - 正在流式输出
  - 当前没有任何可用能力（书内检索、联网、学术、MCP 全关）
- 灰掉时 `title` 说明原因（未配置 / 生成中 / 没有可调的工具）

开关是 `ChatInput` 本地 state，不进 Zustand、不进 settings。

**发送**

```ts
onSend(text: string, options?: { forceTools?: boolean }): Promise<boolean>
```

发送成功（`onSend` 返回 `true`）后把开关拨回关。发送失败或被拦（空文本、未配置）保持当前开关，避免用户白点一次。

`AiChatPanelContent` 把 `onSend` 原样传给 `ChatInput`。`AiChatPanel` 里 `sendMessage` 签名改为接受第二参数。

**Payload**

```ts
export interface AiChatPayload {
  // ...existing
  /** 本轮强制模型先调至少一个工具再答；缺省=false */
  forceTools?: boolean
}
```

`aiStore.sendMessage(rawText, options?)` 在 `window.api.aiChat(...)` 里带上 `forceTools: Boolean(options?.forceTools)`。`editAndResend` / `regenerate` / `retryError` **不**带强制（那些是重放，不是用户新点的「本轮」）。

**主进程**

`AiService.chat`：

1. 照旧 `collectTools`。
2. `useAgent` 在原条件上增加：`payload.forceTools && tools.length > 0`。也就是：强制打开且有工具时，即使 `agent.mode === 'prefetch'` 也走 agent。
3. 问候分类：`payload.forceTools === true` 时仍收集并下发工具（用户明确要搜，不要因为「你好」被跳过）。
4. `chatWithAgent` 第一轮：`toolChoice = payload.forceTools ? 'required' : 'auto'`。后续轮仍 `auto`；最后一轮仍不给 tools，逼出最终回答。
5. 强制但 `tools.length === 0`：不报错，退回现有 prefetch / 无工具路径（渲染层已灰掉开关，这里是兜底）。

`toolChoice: 'required'` 的含义：供应商要求本轮至少产生一次 function call。具体调哪个工具仍由模型选（受已开启的书内/联网/学术/MCP 限制）。

**类比**：平时对服务员说「菜单在那儿，想查就查」。点「强制」等于说「这一桌必须先去后厨问清楚再上菜」，下一桌自动恢复。

### 2. 工具卡片默认收起

改 `ToolTraceCard`，不要改 `EvidencePanel` 的 chips（对话里本来就是摘要胶囊）。

规则：

| 状态 | 默认 |
|---|---|
| `phase === 'running'` 或 `summary === '调用中…'` | 展开 |
| `trace.ok === false` | 展开 |
| 成功且已结束 | 收起 |

用户点击后用本地 state 覆盖默认，不再被后续 props 抢回去。实现：

```ts
const [userOpen, setUserOpen] = useState<boolean | null>(null)
const open = userOpen ?? (running || !trace.ok)
```

点击只在 `hasBody` 时把 `userOpen` 取反。不要 `useEffect` 在 running→done 时强行改用户选择。

一行摘要保持现有：序号、图标、中文名、状态、耗时、`summary` 截断。展开后仍是「如何调用 / 返回结果」。

时间线里每个 tool step 仍各渲染一张卡；只是默认合上。

### 3. 设置背景统一

**弹窗外壳**（`SettingsModal`）

现在：`bg-white dark:bg-gray-800`。

改成：`panel-surface`，并保留 `rounded-xl shadow-2xl`。背景图开启时走全局 `html[data-panel-on] .panel-surface`（浓度 + 可选毛玻璃）；背景图关闭时 `panel-surface` 仍是普通实心底，观感与现在接近。

遮罩仍是 `bg-black/50`，点遮罩不关闭。

**背景设置四段**

①底图 ②底层色 ③组件浓度 ④正文浓度 用同一套：

```
<section>
  <h3>标题</h3>
  <p class="text-[11px] text-gray-400">说明（可选）</p>
  ...controls
</section>
```

删掉 ③ 上的 `rounded-xl border border-primary/15 bg-primary/[0.04] ...`。控件、滑条、文案不动。

**AI 设置内卡片**

`cardClass` 从实心 `bg-white dark:bg-gray-800/60` 改成：

```
rounded-xl border border-gray-200/80 bg-white/50 p-3 dark:border-gray-600/80 dark:bg-white/5
```

输入框保持可读（现有 `inputClass` 的实心底留下，表单对比度优先）。常规 / 朗读 / 知识库 / 清洗分面板这次不改结构，只吃弹窗外壳的 `panel-surface`。

### 4. 外链打开

抽一个渲染层小函数，固定放 `src/utils/openExternalUrl.ts`：

```ts
export function openExternalUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  window.open(url, '_blank', 'noopener,noreferrer')
}
```

主进程已有：

```
setWindowOpenHandler → safeOpenExternal（只放行 http/https）
will-navigate 拦截应用内跳转
```

替换点：

- `WebCitationPopover` / `EvidencePanel` / `WebSourceTags` 里现成的 `window.open`
- `ChatMessages` 里 Markdown 普通 `<a href>`：`preventDefault` + `openExternalUrl(href)`；没有合法 http(s) 的链接渲染成普通文本，不做成假链接

不新增 IPC。`file:` / `javascript:` 仍被主进程拒绝。

### 5. 按章对话记忆（切走再回来不能丢）

**现状为什么会丢**

按章会话已经写过，但有几处会把记忆写到别处或切走时跳过加载：

1. `syncChapter`：当前会话若是 `scope=book`（全书问答，或旧数据没 scope 被迁成 book），切章只改 `currentChapterKey`，**不加载该章会话**。回来仍停在全书线程，看起来像「这章没了」。
2. `sendMessage` 在没有 `activeConvId` 时 `aiConvCreate(bookId)` **不带 chapterKey**，新会话变成全书。之后 `ensure(本章)` 再建一条空的章会话，历史留在全书里。
3. `history.save()` 若目标 id 不存在会新建会话，**不写 scope/chapterKey**，再次被迁成全书。
4. `ensure(另一章)` 会删掉「别的章、且 messages 为空」的会话。若上一章刚聊完、落盘晚一步，会被当成空会话清掉。

**目标行为**

每一章一个默认会话。在第 3 章问过的话，去第 8 章再回来，第 3 章那些还在。同一章可以「新对话」多开几条，列表只显示**当前章**的。

**改动**

`aiStore.syncChapter`：

- 删掉「正在看全书问答则切章不拽走」的 early return。
- 切章前若当前会话有消息，先 `persistMessages`（防 ensure 误判为空）。
- 然后 `ensure(chapterKey)` + `aiConvLoad`，把 `messages` / `activeConvId` 换成该章的。
- 已在该章且 `force !== true` 时仍可跳过，避免滚动句子时反复打盘。

`aiStore.sendMessage` / `newConversation` / `clearHistory` 再建会话时必须带：

```ts
{ scope: 'chapter', chapterKey: get().currentChapterKey }
```

没有 `currentChapterKey` 就先用 `AiChatPanel` 算好的章 key，禁止再 `create(bookId)` 光秃秃建全书会话。

`JsonAiHistoryRepository.save`：

- 更新已有会话时 **保留** `scope`、`chapterKey`。
- 按指定 id 新建时：若 payload/现有记录带了 scope，写上；否则若该书当前 active 是章会话，继承它的 `chapterKey`。不要再造无 scope 的会话。

`ensureActiveConversation(chapterKey)`：

- 只删「别的章 + 确实 0 条消息」的空壳。
- 有消息的章会话一律保留。
- 命中规则仍是 `scope===chapter && chapterKey===当前`。

### 6. 删除全书问答

**界面**

- `ConversationHistory`：去掉「全书问答」按钮，列表不再置顶 book 会话。
- `ConversationNav`：同样去掉（即使当前没挂到主界面）。
- 删 `aiStore.openBookWideConversation` 及类型。

**新建**

以后只建 `scope=chapter`。设置里的「全书路由正则」只影响检索范围（问的是不是整本书），**不再**对应一条独立会话。

**旧数据迁移（一次，不丢字）**

`ensure(chapterKey)` 时若该章还没有章会话：

1. 找到恰好 **一条** 带消息的 `scope=book`（含旧数据没写 scope、被迁成 book 的）。
2. 把它改成 `scope=chapter`、`chapterKey=当前章`，当作这章的历史留下。
3. 若 book 会话有多条，或该章已有自己的会话：不自动合并；多余 book 会话仍留在 `ai-history.json`，历史列表里标成「旧对话」并可删，切章不再被它拦住。

空的全书会话按现有 `pruneEmptyNewConversations` 清掉。

### 7. 展开 AI 侧栏时按当前章刷新

`AiChatPanelContent` 收起时只剩窄条，消息区卸掉，但父级 `AiChatPanel` 仍挂着，`syncChapter` 的 effect 在切章时仍会跑。这还不够：收起期间若跳过了加载、或磁盘刚写完，展开仍可能看到上一章。

**规则**

- 切章：照旧 `syncChapter(key, title)`（不因侧栏收起而跳过）。
- 用户点展开（`collapsed` 从 true → false）：再调一次 `syncChapter(key, title, { force: true })`。
- `force: true`：忽略「已经在这章」的 early return，从磁盘重载该章消息。
- 正在流式输出时展开：不强制重载（避免冲掉半句话）；流结束后由现有 `onAiChatDone` 落盘即可。

`AiChatPanel` 把 `activeChapterKey` / `activeChapterTitle` / `syncChapter` 传给 content，展开按钮走这一条，不要只改本地 `collapsed`。

### 数据流

```
ChatInput [强制] --send--> AiChatPanel.onSend(text, { forceTools })
  --> aiStore.sendMessage
    --> window.api.aiChat(requestId, { ...payload, forceTools })
      --> AiService.chat
        --> collectTools
        --> forceTools && tools.length
              ? chatWithAgent(toolChoice=required 仅第一轮)
              : 原 auto / prefetch
        --> 工具痕迹 / 时间线照旧
          --> ToolTraceCard 成功默认收起

切章 / 展开侧栏
  --> persist 当前会话（若有消息）
  --> ensure(chapterKey)   // 旧全书会话可一次性改挂到本章
  --> load → messages 换成该章
```

### Error handling

- 强制但供应商不认 `tool_choice: required`：走现有模型错误通道（`ai:chat:error`），不静默降级成 auto（用户点了强制，失败要看得见）。
- 强制但工具列表为空：退回无工具路径，不抛错。
- 外链非法协议：函数直接 return，不 toast（避免点一下就弹窗）。
- 设置表面改样式不改数据；旧 `background` 字段读写不变。
- 历史文件损坏：照旧整文件抛错，禁止写成空数组。
- 切章加载失败：界面留一条可见错误消息（现有 `historyLoadFailure`），不要静默空白。
- 迁移全书会话时若对不上章 key：不删原文，标「旧对话」让用户自己删。

### Testing

| 文件 | 断言 |
|---|---|
| `tests/aiComponents.test.ts` | 输入区有「强制」；`aria-pressed="false"`；工具成功卡默认无「如何调用」正文；失败卡有展开内容 |
| `tests/aiStore.test.ts` | `sendMessage(text, { forceTools: true })` 发出的 payload `forceTools === true`；不传时为 false/缺省 |
| `tests/toolAgent.test.ts` | `forceTools` 时第一轮 `toolChoice === 'required'`；问候 + 强制仍下发工具；无工具时不崩 |
| `tests/aiComponents.test.ts` 或新建小测 | Markdown `https://` 链接的 click handler 调用 `window.open`（可用源码/静态标记断言，不必真点） |
| `tests/backgroundSettings.test.ts` | 不改数据默认值；如测 markup，断言背景页不再含 `bg-primary/[0.04]` 高亮框 |
| `tests/aiHistory.test.ts` | 章 A 写入再 ensure 章 B 再 ensure 章 A，消息还在；`save` 不丢 chapterKey；一条旧 book 会话在该章无会话时被改挂到该章；有消息的章会话不被 prune |
| `tests/aiStore.test.ts` | `syncChapter(A)→syncChapter(B)→syncChapter(A)` 会再 `aiConvLoad` A；`sendMessage` 无 active 时 create 带 chapterKey；展开路径调用 `syncChapter(..., { force: true })` |
| `tests/aiComponents.test.ts` | 历史下拉里没有「全书问答」按钮文案 |

现有 `aiComponents` 对 `placeholder="问问这本书` 和发送按钮的断言必须继续过。`aiHistory` 里「旧无 scope 视为全书」的断言改成：ensure 某章且该章无会话时，那条旧会话被改挂为该章。

## CONTEXT.md

在「AI 对话 / RAG / 引用」段改成：

- 会话按章（`bookId + chapterKey`）。切走再回来加载该章会话；收起后再展开带 `force` 重载。
- 无「全书问答」入口。旧 `scope=book` 在该章尚无会话时一次性改挂到当前章。
- 对话输入框「强制」：仅本轮 `toolChoice=required`，成功发送后复位。
- `ToolTraceCard` 成功默认收起，调用中/失败展开。

文件索引不用新增文件名，除非新建了 `openExternalUrl.ts`。
