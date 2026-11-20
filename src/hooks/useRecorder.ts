import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_VAD_CONFIG, VadSegmenter, rmsFromTimeDomain } from '../utils/vad'
import {
  PcmRingBuffer,
  concatSamples,
  downsampleTo16k,
  encodeWav16k
} from '../utils/pcmCapture'

export type RecorderErrorCode =
  | 'permission_denied'
  | 'no_device'
  | 'device_busy'
  | 'unsupported'
  | 'recorder_failed'
  | 'unknown'

export interface RecorderError {
  code: RecorderErrorCode
  message: string
}

export interface RecordedSegment {
  id: string
  blob: Blob
  mimeType: string
  /** 上传/落盘格式：PCM 采集固定为 wav */
  format: 'wav' | 'webm'
  /** 相对会话开始的毫秒数 */
  startTime: number
  endTime: number
  durationMs: number
  /** 有声时长低于"正常语音"下限（如"嗯/对"）：保留上传但需要标记，不能静默丢 */
  shortSpeech?: boolean
  /** VAD 判定的有声时长（诊断用） */
  voicedMs?: number
}

export interface UseRecorderOptions {
  onSegment: (segment: RecordedSegment) => void
  onError?: (error: RecorderError) => void
  /** 诊断计数（不改采集行为）：语音起点、短促声被当作噪声丢弃 */
  onDiagnostic?: (event: { type: 'speech-start' | 'short-dropped'; voicedMs?: number }) => void
  silenceMs?: number
  /** 正常语音时长下限：低于它只是打 shortSpeech 标记，不再丢弃 */
  minSpeechMs?: number
  /** 保留下限：低于它的短促噪声仍丢弃（键盘/咳嗽） */
  minKeepMs?: number
  maxSegmentMs?: number
}

export interface UseRecorderResult {
  isRecording: boolean
  isStarting: boolean
  level: number
  elapsedMs: number
  deviceLabel: string
  error: RecorderError | null
  start: () => Promise<void>
  stop: () => Promise<void>
  toggle: () => Promise<void>
}

/** 保留阈值：短于它的段按噪声丢弃；400ms 以上的应答（嗯/对/是的）必须保留并标记 */
export const MIN_KEEP_VOICED_MS = 400
/** 起录前回捞的音频：VAD 越过阈值才判定发声，阈值之前的首音节在这里补回 */
export const PRE_ROLL_MS = 400
/** 手动停录前补录的尾巴：防止最后一个字被 stop 截断 */
const STOP_TAIL_PAD_MS = 150
/** 段尾保留的静音（VAD 要等 silenceMs 才收尾，全留会把静音也上传） */
const END_PAD_MS = 250
/** ScriptProcessor 缓冲帧数：48k 下约 85ms 一帧 */
const FRAME_SAMPLES = 4096

function classifyError(error: unknown): RecorderError {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return {
      code: 'permission_denied',
      message: '麦克风权限被拒绝。请在系统设置中允许「听伴」使用麦克风后重试。'
    }
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return { code: 'no_device', message: '未找到可用的麦克风设备。' }
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return { code: 'device_busy', message: '麦克风被其他程序占用或暂时不可用。' }
  }
  return {
    code: 'unknown',
    message: `录音启动失败：${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * 录音 + 能量 VAD（PCM 连续采集）：
 * - 同一路 getUserMedia 流 → ScriptProcessor 连续拿 PCM，VAD 只做「分段裁决」，不再起停编码器；
 * - 起录前回捞 `PRE_ROLL_MS`（默认 400ms）环形缓冲，补回首音节；
 * - 最长 20s 强制切段：直接切缓冲，无重启缝隙；
 * - 每段编码成 16k 单声道 WAV（可直接上传、可直接重转）；
 * - 400ms 以上的短语音保留并打 shortSpeech 标记，只有更短的噪声才丢。
 */
export function useRecorder(options: UseRecorderOptions): UseRecorderResult {
  const onSegmentRef = useRef(options.onSegment)
  const onErrorRef = useRef(options.onError)
  const onDiagnosticRef = useRef(options.onDiagnostic)
  onSegmentRef.current = options.onSegment
  onErrorRef.current = options.onError
  onDiagnosticRef.current = options.onDiagnostic

  const [isRecording, setIsRecording] = useState(false)
  const [isStarting, setIsStarting] = useState(false)
  const [level, setLevel] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [deviceLabel, setDeviceLabel] = useState('')
  const [error, setError] = useState<RecorderError | null>(null)

  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sinkRef = useRef<GainNode | null>(null)
  const ringRef = useRef<PcmRingBuffer | null>(null)
  const segmentRef = useRef<{
    chunks: Float32Array[]
    /** 含 pre-roll 的段起点（文件时间轴用） */
    startAt: number
    /** VAD 判定发声的时刻（有声时长从这算，不含 pre-roll） */
    voiceStartAt: number
    lastVoiceAt: number
    voicedMs: number
  } | null>(null)
  const segmenterRef = useRef(new VadSegmenter({
    silenceMs: options.silenceMs ?? DEFAULT_VAD_CONFIG.silenceMs,
    minSpeechMs: options.minSpeechMs ?? DEFAULT_VAD_CONFIG.minSpeechMs,
    maxSegmentMs: options.maxSegmentMs ?? DEFAULT_VAD_CONFIG.maxSegmentMs
  }))
  const sampleRateRef = useRef(48_000)
  const sessionStartRef = useRef(0)
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const stoppingRef = useRef(false)
  const lastLevelRef = useRef(0)

  const cleanup = useCallback(() => {
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    elapsedTimerRef.current = null
    const processor = processorRef.current
    if (processor) {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
      } catch {
        // 已断开时忽略
      }
    }
    processorRef.current = null
    try {
      sinkRef.current?.disconnect()
    } catch {
      // 忽略
    }
    sinkRef.current = null
    ringRef.current = null
    segmentRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => undefined)
      audioContextRef.current = null
    }
    segmenterRef.current.reset()
    setLevel(0)
    lastLevelRef.current = 0
  }, [])

  const emitError = useCallback((next: RecorderError) => {
    setError(next)
    onErrorRef.current?.(next)
  }, [])

  /** 当前段编成 WAV 并上报；keepSamples 之外的部分（静音尾巴）丢掉 */
  const flushSegment = useCallback(
    (endAt: number, voicedMs: number, keepSamples?: number) => {
      const segment = segmentRef.current
      segmentRef.current = null
      if (!segment) return
      const raw = concatSamples(segment.chunks)
      segment.chunks = []
      if (raw.length === 0) return
      const keep = Math.max(0, Math.min(raw.length, keepSamples ?? raw.length))
      if (keep === 0) return
      const pcm16k = downsampleTo16k(raw.subarray(0, keep), sampleRateRef.current)
      if (pcm16k.length === 0) return
      const wav = encodeWav16k(pcm16k)
      const blob = new Blob([wav], { type: 'audio/wav' })
      const speechFloor = options.minSpeechMs ?? DEFAULT_VAD_CONFIG.minSpeechMs
      const minKeep = Math.min(options.minKeepMs ?? MIN_KEEP_VOICED_MS, speechFloor)
      if (voicedMs < minKeep) {
        // 只有真噪声才丢，并且必须让界面能解释
        onDiagnosticRef.current?.({ type: 'short-dropped', voicedMs: Math.round(voicedMs) })
        return
      }
      onSegmentRef.current({
        id: globalThis.crypto?.randomUUID?.() || `seg-${Date.now()}`,
        blob,
        mimeType: 'audio/wav',
        format: 'wav',
        startTime: Math.max(0, Math.round(segment.startAt - sessionStartRef.current)),
        endTime: Math.max(0, Math.round(endAt - sessionStartRef.current)),
        durationMs: Math.round(endAt - segment.startAt),
        voicedMs: Math.round(voicedMs),
        ...(voicedMs < speechFloor ? { shortSpeech: true } : {})
      })
    },
    [options.minKeepMs, options.minSpeechMs]
  )

  const beginSegment = useCallback(
    (now: number) => {
      const ring = ringRef.current
      const rate = sampleRateRef.current
      const preRollSamples = Math.round((PRE_ROLL_MS / 1000) * rate)
      const preRoll = ring ? ring.takeLast(preRollSamples) : new Float32Array(0)
      segmentRef.current = {
        chunks: preRoll.length ? [preRoll] : [],
        startAt: now - (preRoll.length / rate) * 1000,
        voiceStartAt: now,
        lastVoiceAt: now,
        voicedMs: 0
      }
    },
    []
  )

  /** 每帧 PCM：先入环形缓冲，再走 VAD；start/end 都只切缓冲 */
  const handleFrame = useCallback(
    (frame: Float32Array) => {
      const now = performance.now()
      const rate = sampleRateRef.current
      ringRef.current?.push(frame)
      const rms = rmsFromTimeDomain(frame)
      if (Math.abs(rms - lastLevelRef.current) > 0.004) {
        lastLevelRef.current = rms
        setLevel(rms)
      }
      const wasSpeaking = segmenterRef.current.isSpeaking
      const events = segmenterRef.current.feed(rms, now)
      let startedThisFrame = false
      for (const event of events) {
        if (event.type === 'speech-start') {
          startedThisFrame = true
          onDiagnosticRef.current?.({ type: 'speech-start' })
          beginSegment(now)
        } else {
          const segment = segmentRef.current
          if (!segment) continue
          // 段尾只留 END_PAD_MS 静音；max-duration 时 lastVoice≈now，等于原样收尾
          const keepMs = Math.max(0, segment.lastVoiceAt - segment.startAt + END_PAD_MS)
          const keepSamples = Math.round((keepMs / 1000) * rate)
          flushSegment(now, event.voicedMs, keepSamples)
          // 30s 边界继续说话：新段从当前时刻开始，缓冲天然连续，无缝隙
          if (event.reason === 'max-duration' && segmenterRef.current.isSpeaking) {
            segmentRef.current = {
              chunks: [],
              startAt: now,
              voiceStartAt: now,
              lastVoiceAt: now,
              voicedMs: 0
            }
            startedThisFrame = true
          }
        }
      }
      const segment = segmentRef.current
      if (!segment) {
        if (wasSpeaking && !segmenterRef.current.isSpeaking) return
        return
      }
      if (segmenterRef.current.isSpeaking && rms > segmenterRef.current.currentThreshold) {
        segment.lastVoiceAt = now
      }
      if (!startedThisFrame) segment.chunks.push(frame)
    },
    [beginSegment, flushSegment]
  )

  const start = useCallback(async () => {
    if (isRecording || isStarting) return
    setError(null)
    setIsStarting(true)
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        emitError({ code: 'unsupported', message: '当前环境不支持麦克风录音。' })
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false
        }
      })
      streamRef.current = stream
      setDeviceLabel(stream.getAudioTracks()[0]?.label || '默认麦克风')
      const context = new AudioContext()
      audioContextRef.current = context
      if (context.state === 'suspended') await context.resume()
      sampleRateRef.current = context.sampleRate || 48_000
      const source = context.createMediaStreamSource(stream)
      if (typeof context.createScriptProcessor !== 'function') {
        emitError({ code: 'unsupported', message: '当前环境不支持 PCM 采集（ScriptProcessor 缺失）。' })
        cleanup()
        return
      }
      const processor = context.createScriptProcessor(FRAME_SAMPLES, 1, 1)
      processor.onaudioprocess = (event) => handleFrame(event.inputBuffer.getChannelData(0))
      // ScriptProcessor 必须接到 destination 才会持续回调；用 0 增益静音，避免回声
      const sink = context.createGain()
      sink.gain.value = 0
      source.connect(processor)
      processor.connect(sink)
      sink.connect(context.destination)
      processorRef.current = processor
      sinkRef.current = sink
      const rate = sampleRateRef.current
      ringRef.current = new PcmRingBuffer(
        Math.ceil((PRE_ROLL_MS / 1000) * rate) + FRAME_SAMPLES * 2
      )
      sessionStartRef.current = performance.now()
      stoppingRef.current = false
      segmenterRef.current.reset()
      segmentRef.current = null
      setIsRecording(true)
      setElapsedMs(0)
      elapsedTimerRef.current = setInterval(() => {
        setElapsedMs(Math.max(0, Math.round(performance.now() - sessionStartRef.current)))
      }, 500)
    } catch (startError) {
      emitError(classifyError(startError))
      cleanup()
    } finally {
      setIsStarting(false)
    }
  }, [cleanup, emitError, handleFrame, isRecording, isStarting])

  const finishCurrent = useCallback(
    (endAt: number) => {
      const segment = segmentRef.current
      if (!segment) return
      const rate = sampleRateRef.current
      // 有声时长从 VAD 判定发声算起（不含 pre-roll），否则纯噪声段会被 pre-roll 撑成"有声"
      const voicedMs = Math.max(0, endAt - segment.voiceStartAt)
      const keepMs = Math.max(0, endAt - segment.startAt)
      flushSegment(endAt, Math.max(voicedMs, segment.voicedMs), Math.round((keepMs / 1000) * rate))
    },
    [flushSegment]
  )

  const stop = useCallback(async () => {
    if (!isRecording && !segmentRef.current) return
    setIsRecording(false)
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    elapsedTimerRef.current = null
    stoppingRef.current = true
    // 用户往往说完就点停：先补录 150ms 尾巴，避免最后一个字被截断
    if (segmentRef.current) {
      await new Promise<void>((resolve) => setTimeout(resolve, STOP_TAIL_PAD_MS))
    }
    finishCurrent(performance.now())
    cleanup()
  }, [cleanup, finishCurrent, isRecording])

  const toggle = useCallback(async () => {
    if (isRecording) await stop()
    else await start()
  }, [isRecording, start, stop])

  useEffect(() => {
    return () => {
      stoppingRef.current = true
      finishCurrent(performance.now())
      cleanup()
    }
  }, [cleanup, finishCurrent])

  return {
    isRecording,
    isStarting,
    level,
    elapsedMs,
    deviceLabel,
    error,
    start,
    stop,
    toggle
  }
}
