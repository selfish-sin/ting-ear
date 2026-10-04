# design — 09-13-player-level-speed

## 决策

语速单一权威源 = `playerStore.speed`；合成层恒 1.0x，播放层 `playbackRate` 是唯一变速出口。镜像既有音量模式（store 动作 → 直接改 currentAudio），不引入新状态。

## 数据流

```
setSpeed(v) [playerStore]
  ├─ set({ speed: clamp(v) })
  └─ setPlaybackSpeed(get().currentAudio, v)   ← 当前句即时生效（同 setVolume/toggleMute 模式）

useTTS speed effect
  └─ 只同步 speedRef，不再 invalidatePrefetch（原速音频跨倍速可复用）

playSentence / playRawWithOnlineTTS（句子开播）
  └─ setPlaybackSpeed(audio, speedRef.current) ← 每句起点对齐当前速度

updateTimeMapEntry（句子播完）
  └─ durMs = audio.duration * 1000 / audio.playbackRate（保持墙钟口径，估算函数已按 speed 折算，二者一致）
```

## 关键点

- `audioOutput.setPlaybackSpeed(audio, speed)`：clamp 到 SPEED_MIN/MAX、设 `playbackRate`、显式 `preservesPitch = true`（保音高）。audio 为空或 media 非法时静默安全（playbackRate 赋值本身安全）。
- IPC 不动：`ttsSynthesize(text, voice, speed, volume, engineId)` 恒传 `1.0`，主进程缓存 key 自然恒定，无碎片化。
- 系统语音（Web Speech）：`utterance.rate` 仍取 `speedRef.current`，逐句生效——接口无中途变速，明确接受。
- 预取失效只剩 voiceId / 引擎两个触发源（参数仍影响合成结果）；speed 从触发源移除。

## 实现顺序（= 单 commit）

1. `audioOutput.ts`：+`setPlaybackSpeed`
2. `playerStore.ts`：`setSpeed` 接入
3. `useTTS.ts`：三处合成恒 1.0、两处 playbackRate 改助手、timeMap 折算、speed effect 去 invalidate
4. 门禁：typecheck / lint / test

## 回滚

renderer-only 单 commit，revert 即回。
