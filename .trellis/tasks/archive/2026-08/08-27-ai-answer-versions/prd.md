# AI 回答 N 号版本回看 - PRD

## Goal
重新生成/重试旧回答归档为 `versions[]`，回答区数字角标 `<1> 2 3` 切换回看（含失败/截断版）；`AiHistoryMessage` 加 versions 双向拷贝。

## 需求
现在 `regenerate`/`retryError` 会把旧回答从消息列表直接删掉再重新生成（`slice(0,index)`），失败、截断、停到一半的结果全丢。要改成：旧回答（含半截/错误/停止状态）归档为消息的版本列表，回答块上方一排数字角标 `<1> 2 3 …`，点数字切换回看任一版本（正文、引用、思考链整体切）。

## 具体例子
- 用户问「分析第三幕」→ 第一版回答被用户暂停（停在半句）→ 点重新生成 → 得到完整第二版 → 回答块上方出现角标 `1 2`（2 高亮）→ 点 `1` 回看半截版（角标带「⇋」表示未完成）→ 点 `2` 回到完整版。
- 发生错误（status=error）后用户点重试 → 新回答生成，旧 error 版仍在角标 1 可回看。
- 重开会话（重载/重启 App）→ 历史版本仍在（落盘）。

## 验收标准
- [ ] `AiHistoryMessage`（落盘）与 `AiChatMessage`（渲染）加 `versions` 字段，双向拷贝（toHistoryMessages/toChatMessage），旧数据无字段兼容为单版本
- [ ] `regenerate`/`retryError` 改为：旧助手消息归档为版本（含 parts 文本、status、error、cancelled、sources、webSources、steps、createdAt），原位换新空助手消息继续流式，不再 slice 丢掉
- [ ] 回答块上方数字角标 `<1> 2 3…`：仅当 `versions.length > 0` 时渲染；当前版本高亮；点其它数字切换显示该版本
- [ ] 切换版本时：正文文本、引用来源（sources/webSources）、思考链（steps）整体切换到该版本内容
- [ ] 未完成版本（cancelled / error / 半截）角标带小标记（如「⇋」），可点开看，但明显标识未完成
- [ ] 单版本（无历史）不显示角标，不加噪音
- [ ] 切换版本后，对该消息的再次重新生成 = 在版本列表末尾新增一版并显示最新（角标数 +1）
- [ ] 编辑重发（editAndResend）仍按现状截断后续，不产生版本（问题变了不设版本）
- [ ] 删除消息/清空会话不受影响；停止（cancel）行为不变（当前半截文本保留为当前版，重新生成后才归档为旧版）
- [ ] 落盘：版本在重载/重启后仍可回看；`ai-history.json` 兼容旧结构
- [ ] typecheck / lint / aiHistory 相关测试通过

## 不做项
- 不做两版并排 diff
- 不做编辑重发的版本化
- 不做「哪个版本更好」的模型判定

## 影响范围
- `src/stores/aiStore.ts`：regenerate/retryError 归档逻辑、消息模型、版本切换 action、toChatMessage 处理
- `src/components/ai/ChatMessages.tsx` / 消息渲染组件：角标 UI + 切换显示
- `src/components/ai/EvidencePanel.tsx` / 思考链区：随版本切换数据
- `electron/services/ai/ai-history.ts`：AiHistoryMessage 类型 + 双向拷贝 + 兼容
- 类型定义文件（shared types）

## 风险与回滚
- 风险等级：M1（数据模型加字段=向后兼容 schema 变化；跨渲染层/主进程/UI）
- 不可逆操作：无（新增字段，旧历史无需迁移；删除旧版支持后续做）
- 回滚方式：去掉 versions 字段读写即回退为现行为（regenerate 恢复删除式）；旧版本数据仍留在文件里可手工清