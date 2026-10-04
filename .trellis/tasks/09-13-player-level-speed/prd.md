# 09-13-player-level-speed

## Goal

倍速从「TTS 合成参数」改为「播放器属性」：改倍速立即作用于正在播的这一句，像真正的播放器；后续句子复用同一份原速音频，不再因倍速变化重新合成。

## 背景

- 现状：每句合成时把 speed 传给 TTS 引擎（`useTTS.ts` 三处 `ttsSynthesize` 调用），`audio.playbackRate` 硬编码 1.0（两处）。改倍速 → 当前句不变、预取缓存全清（`invalidatePrefetch`）、主进程缓存 key 含 speed（`http-adapter.ts:40`）导致批量重合成。
- 用户实际引擎为自定义部署 `custom-deploy`（非系统语音），走 HTMLAudioElement 播放路径，playbackRate 方案适用。
- 音量已验证为播放器级实时（GainNode），本任务不动。

## Requirements

1. 播放中改倍速（ControlBar 下拉 / 全局快捷键 / 恢复默认），当前句立即按新倍速继续播，不重启句子。
2. 合成永远按 1.0x 原速出音频，语速纯由播放层 `playbackRate` 决定（单一权威源 = `playerStore.speed`）。
3. 倍速变化不再作废预取缓存（原速音频与倍速无关，可跨倍速复用）。
4. 音量行为保持现状；系统语音（Web Speech）路径维持 `utterance.rate` 逐句生效（浏览器限制，明确接受）。
5. 进度条时长口径保持墙钟毫秒：timeMap 记录时按 `playbackRate` 折算（`audio.duration / rate`）。

## Acceptance Criteria

- [ ] 播放中把倍速从 1.0 调到 1.5（滑条/下拉/快捷键 `Ctrl+Alt+↑` 任一），正在播的句子语速立即变化，句子不重头播。
- [ ] 改倍速后下一句无重新合成等待（预取存活）；DevTools Network 无突发批量 tts 合成请求。
- [ ] 改倍速后进度条与时间显示连续合理（无成倍跳变）。
- [ ] AI 阅读模式（AiPlaybackCapsule / 正文朗读 raw speech）同样即时生效。
- [ ] 系统语音路径仍可变速（逐句生效，与现状一致，不回归）。
- [ ] `npm run typecheck` / `npm run lint` / `npm test` 全绿。

## 不做项

- 音量链路任何改动。
- Web Speech 中途变速/变音量（接口硬限制）。
- IPC 契约变更（`ttsSynthesize(text, voice, speed, volume, engineId)` 签名保持，speed 恒传 1.0）。
- 旧语速磁盘缓存清理（`edge_cache/`、`cache_custom-*/` 孤儿条目，仅占盘无行为影响）。
- 引擎原生 speed 音质保留（设计上放弃，见 design.md 权衡）。

## 影响范围

- `src/hooks/useTTS.ts`（合成调用恒 1.0、playbackRate 设定、timeMap 折算、speed effect 去 invalidate）
- `src/stores/playerStore.ts`（`setSpeed` 镜像 `setVolume` 模式实时应用到 currentAudio）
- `src/utils/audioOutput.ts`（新增 `setPlaybackSpeed` 助手，含 `preservesPitch`）

## 风险与回滚

- 风险1：极高速（>2.5x）时间伸缩听感不如引擎原生气速——用户已拍板接受（常用 0.8–2x 区间差异很小）。
- 风险2：历史 timeMap（旧合成口径）与新口径混合，进度估算有近似误差——现状本就混合域，非回归，随句子重播自愈。
- 回滚：renderer-only 单 commit，出问题直接 revert。
