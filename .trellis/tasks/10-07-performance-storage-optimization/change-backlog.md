# 后续性能范围（不扩大本轮方案）

- 外部校对稿 handlers 仍同步解析/重建/落盘；需在下一任务移入 worker 的同书事务。不要宣称所有改书入口已串行化。本轮新增 book save/patch/import/reprocess 按队列，校对并发写入仍需专项治理。
- outline/vector 部分同步读取、AI history 序列化，以及大书 worker 结果结构化复制仍有成本；以 Electron profiler 结果安排下一轮，不迁移格式或重写 UI。
