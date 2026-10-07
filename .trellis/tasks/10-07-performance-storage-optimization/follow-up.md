# 用户授权的后续检查与优化

2026-10-07：四切片内测完成后，用户明确要求「做完再看看有没有其他问题、可优化的地方等，以及有没有优化体验的建议，然后直接顺手做吧」。该指令授权后续定位和修复，保留 M2 等级、原始四切片工件和不做项；不推送、不发布、不提前归档。

## 实施顺序与验收

1. F1 阅读入口与版本：无有效预选时默认当前正文，不猜最后一条编辑记录；同句数不同文本可明确选择当前/原始版本；`__current__` 使用主本进度。分章只计算正在展示的模式，未改变的主本章节复用结构，偏好校验仅读规范本句数。测试覆盖同句数校对备份、原文/记录切换、章节元信息、范围/全局索引和缓存引用；真实 Electron 对比首次打开与缓存重开长任务。
2. F2 校对事务：沿用四个现有 IPC 契约，文件选择仍在主进程；导出、预览、导入的全文读取/解析/统计/写盘移入 BookTaskService。文件选择完成后在同书队列中读取最新正文，备份 latest 文本，保留较新的标题/章节/进度和原文锚点，原子写/.bak。真实 worker 测并发 patch→导入→patch、重开、空文件失败不写、预览不写；typecheck 检查三方契约。
3. F3 全量复核：检查受影响入口的失败反馈与加载体验，只有可复现且不改变总体设计的缺陷直接修复；其它建议写 backlog。全量 typecheck/lint/test/build，本地打包 worker smoke 和真实 Electron 验证。同步结果文档/CONTEXT/spec，逐逻辑单元提交。

## 根因证据

- RangeSelector 只比较当前句数与 originalSentences.length，句数相等时默认最后一条 editHistory；external 记录恰好是导入前备份，因此同句数校对内容会默认回退。
- RangeSelector mount 提前构建 original/merged/smart；App handleChapterConfirm 对新数组一律重建 pseudo、normalize/heal/save，即使章节与已加载主本完全等价。
- versionSentenceCount 注释要求轻量 `.length`，实现却对真实数组 normalizeSentences；偏好校验会扫描正文。
- proofreadHandlers 在 await 文件选择前 sync loadSingleBook，随后同步读文件/重建/保存，存在等待对话框期间旧快照覆盖新元数据的问题。

回滚按对应提交 revert；JSON 格式不迁移，真实数据只读复制后测试。用户个人验收仍待完成。

## F3 版本体验与数据安全复核

真实 Electron 补充复现：阅读页版本菜单只有原文/记录，无法返回当前正文；主本改分章被标为 `__original__`；1000 句原文→4 句校对稿后回看原文，布局 heal 会将临时原文写回主本。修复遵循原 AC7：主本用 null，任何 transient（包括原文）禁止内容写回；两种阅读模式补当前正文入口。从 transient 重选范围以缓存主本为所有者，传递当前版本，不能把展示快照当主本，已验证。

F1/F2/F3 实施与自动门禁、真实 Electron 内测已完成。详细证据在 research/evidence.md，用户个人配置手感/验收后归档。最终额外处理真实 Windows 共享锁，持续失败不覆盖旧书；剩余首次全文复制与未证实热点进入 backlog。
