/**
 * 能量 VAD：把麦克风 RMS 序列切成「语音段」。
 * 纯状态机，不依赖 WebAudio，便于单测。
 */

export interface VadConfig {
  /** 连续静音多久判定段结束 */
  silenceMs: number
  /** 段内最短语音，过滤咳嗽/键盘声 */
  minSpeechMs: number
  /** 单段最长时长，超时强制切段（语音继续时立即接下一段） */
  maxSegmentMs: number
  /** 噪声底下限，防止安静环境阈值过低 */
  minRms: number
  /** 阈值 = 噪声底 × multiplier */
  noiseMultiplier: number
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  silenceMs: 1000,
  minSpeechMs: 800,
  /**
   * 单段上限 20s：云端 ASR 分片实证区间是 8–30s（youtube_tool_v2 的
   * ASR_CHUNK_MIN/MAX 与 silero max_speech 都取 20s），再短会拉低中文准确率与语种判定。
   * 20s 让文字更早出现，同时把强制切段次数压到 30s 的 2/3。
   */
  maxSegmentMs: 20_000,
  minRms: 0.008,
  noiseMultiplier: 2.6
}

export type VadEventType = 'speech-start' | 'segment-end'

export interface VadEvent {
  type: VadEventType
  /** 相对调用方时钟的毫秒值（hook 内统一使用 performance.now()） */
  startTime: number
  endTime: number
  /** 段内实际有声时长：消费方据此决定保留还是丢弃（短声也必须先停段） */
  voicedMs: number
  reason: 'silence' | 'max-duration'
}

export class VadSegmenter {
  private readonly config: VadConfig
  private speaking = false
  private segmentStart = 0
  private lastVoiceAt = 0
  private noiseFloor = 0.01
  private threshold = 0.012

  constructor(config: Partial<VadConfig> = {}) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config }
  }

  get isSpeaking(): boolean {
    return this.speaking
  }

  get currentThreshold(): number {
    return this.threshold
  }

  get configValue(): VadConfig {
    return this.config
  }

  /** 每帧调用一次；返回本帧产生的事件 */
  feed(rms: number, now: number): VadEvent[] {
    const events: VadEvent[] = []
    const level = Number.isFinite(rms) ? Math.max(0, rms) : 0
    const voiced = level > this.threshold

    if (!this.speaking) {
      // 安静期缓慢跟踪噪声底，避免风扇/空调把阈值抬死
      this.noiseFloor = this.noiseFloor * 0.98 + level * 0.02
      this.threshold = Math.max(
        this.config.minRms,
        this.noiseFloor * this.config.noiseMultiplier
      )
    }

    if (voiced) {
      if (!this.speaking) {
        this.speaking = true
        this.segmentStart = now
        this.lastVoiceAt = now
        events.push({
          type: 'speech-start',
          startTime: now,
          endTime: now,
          voicedMs: 0,
          reason: 'silence'
        })
      } else {
        this.lastVoiceAt = now
      }
    } else if (this.speaking && now - this.lastVoiceAt >= this.config.silenceMs) {
      // 短声也必须发结束事件：先关闭当前录音段，再由消费方按 voicedMs 决定保留或丢弃。
      // 只发 speech-start 不发结束后，录音器会一直录到下一次发声，产生超长静音段。
      events.push({
        type: 'segment-end',
        startTime: this.segmentStart,
        endTime: this.lastVoiceAt,
        voicedMs: Math.max(0, this.lastVoiceAt - this.segmentStart),
        reason: 'silence'
      })
      this.speaking = false
    }

    // 长段强制切：保持 speaking，段起点顺延
    if (this.speaking && now - this.segmentStart >= this.config.maxSegmentMs) {
      events.push({
        type: 'segment-end',
        startTime: this.segmentStart,
        endTime: now,
        voicedMs: Math.max(0, now - this.segmentStart),
        reason: 'max-duration'
      })
      this.segmentStart = now
      this.lastVoiceAt = now
    }

    return events
  }

  /** 当前未结束段的有声时长（停录收尾时用宽松上界，保证尾段不被误丢） */
  currentVoicedMs(now: number): number {
    if (!this.speaking) return 0
    return Math.max(0, now - this.segmentStart)
  }

  reset(): void {
    this.speaking = false
    this.segmentStart = 0
    this.lastVoiceAt = 0
    this.noiseFloor = 0.01
    this.threshold = 0.012
  }
}

/** TimeDomain Float32 → RMS（0..1） */
export function rmsFromTimeDomain(data: Float32Array): number {
  if (data.length === 0) return 0
  let sum = 0
  for (let index = 0; index < data.length; index++) {
    const value = data[index]
    sum += value * value
  }
  return Math.sqrt(sum / data.length)
}
