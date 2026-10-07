# 性能优化与存储正确性修复

## 目标与授权

- 用户反馈「多个场景都卡顿」，要求整体明显提速并修 bug。2026-10-07 回复「做吧」，随后明确同意创建任务并推进。
- 初始等级 M2：主进程、IPC、renderer store、AI/TTS 多模块；主会话 inline 按切片执行。需求/设计工件确认后才进入 Build。
- 基线 f5bac4c，参考 `docs/quality-performance-audit-2026-10-07.md`：277 本约 323MiB，全库同步读取阻塞约 3.36s；最大书读取 166–195ms。

## 需求与例子

1. 章节改名、批量 AI 章节名和删除版本记录，保存成功后重启仍有效；正文身份指纹不得掩盖元数据变更。
2. 保存 A 不得让未提交的 B 从索引/进度中消失；非法或重复 id 集合整体拒绝；stub 不覆盖完整文件。
3. 目录设置保存为下次启动生效；当前会话继续使用实际目录，避免旧缓存/待写任务污染目标目录。
4. 手动同步 A 只读 A；批量同步按目标逐本读取/释放；一书一源和 skipped/failed/synced 语义不变，错误可见。
5. 大型 parse/normalize/clean 工作由后台 worker 执行；现有分句、治愈规则和版本数据不变。
6. 章名、书名、版本删除使用轻量定点更新；全文修改仅保存该书。完整书缓存最多 3 本，当前会话有效，未完成保存不淘汰。
7. AI chunk 合并更新但不丢字、不打乱思考/工具时间线，done/error/cancel 刷新剩余内容。
8. TTS 缓存异步读写，优先传 Uint8Array；兼容 base64，保持预取、MP3/WAV 识别、暂停、raw 互斥和临时系统兜底。
9. 使用真实数据副本与 Electron 路径记录前后性能证据。

## 验收标准

- [ ] AC1：真实 store→保存桥接→storage 修改章名/删除 editHistory，重新创建 storage 后读盘仍保留结果。
- [ ] AC2：A/B 库仅保存 A 后 B 的索引/全文/进度保留；重复/非法输入无部分写；stub 不覆盖正文。
- [ ] AC3：A 会话保存 B 设置后仍只写 A；新实例使用 B；A/B 已有历史、进度与待写 timer 不交叉覆盖。
- [ ] AC4：同步单本时未选书全文读取次数 0；重复 id 去重；已最新跳过、force/缺失/失败计数正确且可行动。
- [ ] AC5：大书加载/清洗使用真实 worker；线程异常/退出/非法输入可见失败，不静默同步兜底；dev/本地打包路径可用。
- [ ] AC6：元数据操作 IPC 不含正文；全文保存仅包含目标书；连续开书后完整库内主本数 ≤3。
- [ ] AC7：版本/范围/跨章/autoResume/字幕/TTS 全局句索引不变；淘汰后 reload 可用。
- [ ] AC8：连续/乱序 chunk、done/error/cancel/换请求无丢字串流；正常 chunk 的 store 提交显著少于 chunk 数。
- [ ] AC9：Uint8Array/base64 均可播 MP3/WAV；缓存异步；坏数据只临时系统兜底；旧 blob URL 可释放。
- [ ] AC10：typecheck/lint/test/build 全绿，真实 Electron 开书、编辑/重开、同步、播放亲测，console 无未解释 error。
- [ ] AC11：同环境副本测量消除原全库调用，分别记录 Node 微基准、Electron IPC/主线程延迟/renderer 长任务，不承诺固定倍数。

## 不做项

不迁移数据库/分章格式，不重写 UI/换框架，不改分句清洗规则、AI/搜索策略、模型费用或知识库纯手动同步。扫描 PDF/OCR、Calibre 能力保持。GPU、向量格式等未证实优化进入 backlog。不提交本机数据/密钥/日志/trace/out/dist，不推送、不发布。

## 影响范围与风险

storage、目录生效接线、scheduler、worker、file/textClean handlers、preload/global.d.ts、bookStore/版本操作、aiStore/ChatMessages、TTS/useTTS、构建与测试。

worker 仍有复制成本，优先轻量 patch；同书修改串行、原子替换、重要旧文件保留 .bak。缓存淘汰不丢待写主本或当前版本。无批量格式迁移，逐逻辑单元 commit 可独立 revert；所有破坏性验证使用临时副本。

完成需验收标准、自动门禁、真实路径、用户亲自验收与逐片提交满足；归档回写 spec/CONTEXT。push 另需本轮明确批准。
