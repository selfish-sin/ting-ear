# 系统级播放控制：媒体键与播放防挂起

## Goal

借鉴「哲启明思」把播放状态接到系统层的做法，让听伴在后台播放时可以用键盘媒体键控制，并阻止 Windows 在播放期间挂起应用。

## Requirements

1. 注册 `MediaPlayPause`、`MediaNextTrack`、`MediaPreviousTrack` 三个全局媒体键，分别复用现有 `tray:toggle-play`、`tray:next-sentence`、`tray:prev-sentence` 事件；不新增 IPC 通道，不改 preload / global.d.ts 契约。
2. 播放开始时使用 `powerSaveBlocker.start('prevent-app-suspension')` 保持系统活跃（允许关屏），暂停/停止/退出时调用 `stop`，重复调用幂等（用 `isStarted` 判重）。
3. 注册失败、blocker 启停均写 `logService`，便于排查媒体键被占用或 blocker 未释放。
4. 只改开发版源码，不动书库/数据模型/日常版数据。

## Acceptance Criteria

- [x] `npm run typecheck` 与 `npm run lint` 通过，`npm run build` 通过（2026-11-28 实跑）。
- [ ] 开发版启动后，按键盘媒体键可播放/暂停、切上一句/下一句（Electron 亲测，**待用户验收**，agent 无法模拟系统级按键）。
- [ ] 播放时 blocker 处于 started，暂停、停止、退出后均释放（日志可查，**待用户验收**，代码已写 info/debug 日志与 quit 释放）。
- [x] 工作树中既存的封面相关改动未被触碰或提交（提交仅含 4 个业务文件）。

## Notes

- S 级轻量任务，PRD-only，不写 design.md。
- 业务代码已提交：`feat(player): 接入系统媒体键与播放防挂起`（fde2179）。
- 档案：外部项目 `desktop/main.mjs`；听伴现有落点 `electron/main.ts:180-182,226-254,592`、`electron/preload.ts:439-457`、`src/App.tsx:413-419`。
- Electron 官方文档：`prevent-app-suspension` 保持系统活跃但允许屏幕关闭，官方举例即播放音频。
- 用户验收方法：开发版 `npm run dev` 启动 → 选中一本书开始朗读 → 按键盘媒体键观察播放/暂停/切句；查 `Hotkey` 日志中「系统媒体键注册完成：N/3」与 `System` 日志中「播放防挂起已启动/已释放」。
- **2026-11-28 用户反馈："这个体验变化其实一般，我不知道有啥用"，明确指示转入其他功能。按键亲测与 blocker 运行态验收未执行（非通过），功能代码已提交、自动门禁全绿。按用户指示归档，不宣称该项已验收。**
