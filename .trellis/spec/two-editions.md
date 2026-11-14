# 双版本环境与日常处理规范

> 适用范围：本仓库的一切开发、调试、打包、验收活动。最近核对：2026-11-08（实测目录、快捷方式指向、日常版 `settings.json` 的 `dataDir`）。
> **单一真理源**：本文件管「两版在哪 + 平时怎么处理」；`CONTEXT.md`「启动与数据」只留启动命令与实现机制，不重复维护目录清单。路径或启动方式变更时两处同步。

## 1. 认清两个运行实体

`%APPDATA%` = `C:\Users\21886\AppData\Roaming`。

| | 日常版（用户真实使用） | 开发版 |
|---|---|---|
| 桌面入口 | `听伴·日常版.lnk` → `D:\TingEar\app\win-unpacked\听伴.exe` | `听伴·开发版.lnk` → `D:\projects\ting-ear\启动听伴.vbs` → `start.bat` → `npm run dev` |
| 程序 | 打包产物：`听伴.exe` + `resources\app.asar`（不含源码） | 本仓库源码 + `node_modules` 里的 Electron，**没有独立 exe** |
| 配置 | `%APPDATA%\ting-ear\听伴\settings.json` / `engines.json` | `%APPDATA%\ting-ear\dev\听伴\settings.json` / `engines.json` |
| 业务数据 | `D:\TingEar\data\`（由日常版 `settings.json` 的 `dataDir` 指定，实测 `D:/TingEar/data`） | `%APPDATA%\ting-ear\dev\听伴\`（`library\`、`covers\`、`outlines\`、`ai-history.json` …） |
| 书库现状 | 2026-11-08 起从零开始，目前仅 `ai-history.json` / `albums.json` / `logs.json` | 有完整书库（`library\` 118 个 json、`covers\` 119 张 png） |
| 代码生效方式 | 需 `npm run package:daily` 重新构建 `app.asar` | 源码即运行代码，`npm run dev` 热更新 |

**目录树（速查）**：

```text
D:\TingEar\
├─ app\win-unpacked\        日常版程序（听伴.exe、resources\app.asar、locales\、dll…）
├─ data\                    日常版书库（dataDir）
├─ _配置备份\               2026-11-08 配置备份 *.bak-20261108
└─ _legacy\                 旧书库 old-book-data\ / 旧程序 old-portable-build\（归档，别当现用）

D:\projects\ting-ear\       开发版源码仓库（src\ electron\ scripts\ tests\ out\ …）

C:\Users\21886\AppData\Roaming\ting-ear\
├─ 听伴\                    日常版配置（settings.json / engines.json）+ Electron 缓存
└─ dev\听伴\                开发版配置 + 业务数据
```

`_legacy\`、`_配置备份\`、`%APPDATA%\ting-ear\` 根下的 `Cache\` / `Code Cache\` / `GPUCache\` / `Local State` 等都**不是**当前书库，别读错或写错。

**分离机制**：`electron/main.ts` 顶部对 dev 模式 `app.setPath('userData', …/dev/听伴)`（在单实例锁之前）→ 设置、书库、日志、单实例锁与日常版全分离，可同时双开。两窗口标题最终都显示「听伴」（`src/index.html` 的 `<title>` 覆盖），**不能靠标题分辨版本**，靠程序路径 / `dataDir` / 书库内容分辨。

## 2. 平时怎么处理（默认动作，按序遵守）

1. **代码只改仓库 `D:\projects\ting-ear\`**。`D:\TingEar\app\win-unpacked\` 是构建产物，禁止手改其中任何文件（不算源码修改，且会被下次打包覆盖）。
2. **改完默认只对开发版生效**。看效果用 `npm run dev` / 桌面「听伴·开发版」；门禁照跑 `npm run typecheck` → `npm run lint` → `npm test` → `npm run build`。
3. **日常版更新必须显式发布**：仅当用户本轮明确要求时执行 `npm run package:daily`（输出 `D:/TingEar/app/win-unpacked/`，不跑 NSIS），并告知需重启日常版。不要替用户启动或关闭日常版进程。
4. **两版数据、配置、Key 互不搬运**：`npm run sync:dev-data` 已停用且带防误跑保护；禁止手工复制 dev 书库 ↔ `D:\TingEar\data`，禁止把 dev 的 `settings.json` 覆盖到日常版。
5. **实验只在开发版**：测试导入、删书、清库、改模型 / TTS 配置、删除向量或大纲缓存等，一律不动日常版。
6. **碰 `settings.json` / `dataDir` 前先确认是哪一版**：日常版书库是 `dataDir` 覆盖值 `D:/TingEar/data`，而「默认数据目录 `%APPDATA%\ting-ear\听伴\`」只放配置，别把两者当一回事。
7. 修改启动脚本、`app.setPath`、`electron-builder.yml`、打包输出路径时，同步核对本文件、`CONTEXT.md`「启动与数据」与 `AGENTS.md`。

## 3. 验收口径

- UI / 功能改动：开发版真实路径亲测 + 自动门禁。**不得因「开发版正常」就宣称日常版已更新**；报告里必须写明生效范围。
- 发布到日常版：用户明确要求 → `npm run package:daily` → 说明产物路径与需重启；未发布就如实说「日常版尚未包含本次改动」。
- 用户展示的截图若来自日常版，先确认其版本，再判断「为什么没生效」。

## 4. 常见误判

| 现象 | 正确解释 |
|---|---|
| 改了源码，日常版没变 | 源码 ≠ `app.asar`，需 `npm run package:daily` |
| 日常版书库是空的 | 2026-11-08 起有意从零开始；旧书库在 `_legacy\old-book-data\` |
| 两个窗口都叫「听伴」 | 正常，靠路径 / 书库内容区分 |
| dev 有书、日常版没书 | 两版不同步是有意设计，不要「顺手同步」 |

## 5. 打包被占用时的降级路径（2026-11-14 实测）

`npm run package:daily` 的 electron-builder 会先清空 `win-unpacked`。若 `resources\app.asar` 被系统级句柄锁住（Defender / SearchIndexer 一类），会报 `remove … app.asar: The process cannot access the file because it is being used by another process`；此时用 `Get-CimInstance Win32_Process` 查不到任何 `听伴` / TingEar 进程也一样，**不要因此去关用户程序**。

排查顺序：① WMI 确认无日常版进程；② `[IO.File]::Open(path, Open, ReadWrite, None)` 判断独占锁；③ 重命名文件 / 目录（通常同样「访问被拒绝」）；④ 轮询等 60s 仍不释放就换输出目录。

降级发布（已验证可用）：

1. `npx electron-builder --win --dir --config.directories.output=D:/TingEar/app-staging`（新目录无需清空，必定成功）。
2. 验证 `app-staging\win-unpacked\resources\app.asar` 含本次代码标记，exe 与文件数齐全。
3. 备份旧 `app.asar` + `听伴.exe`，再用 `FileMode.Open + FileAccess.Write + FileShare.ReadWrite` 把 staging 的这两个文件**成对原地覆盖**——锁只禁止删除 / 改名，仍允许共享写。
4. **必须成对**：asar 完整性哈希嵌在 exe 里，只换 asar 会 `Asar integrity check failed` 起不来。
5. 校验 asar 逐字节 + exe SHA256 与 staging 一致，再告知用户重启。

红线不变：不替用户启动或关闭日常版进程、不动两版数据；`backup-*` 只作回滚点，`app-staging` 是临时产物，确认无误后由用户决定是否删除（批量删除会触发工具的 500 文件安全阈值，不要绕过）。
