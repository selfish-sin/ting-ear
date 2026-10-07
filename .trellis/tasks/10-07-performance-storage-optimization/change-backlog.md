# 后续性能范围

- 用户已授权继续优化，外部校对稿的后台同书事务以及首次阅读/版本选择问题进入 follow-up.md。原四切片不改写，后续按 F1→F2→F3 执行。
- outline/vector 部分同步读取、AI history 序列化，以及大书 worker 结果结构化复制仍有成本；以 Electron profiler 结果安排下一轮，不迁移格式或重写 UI。
