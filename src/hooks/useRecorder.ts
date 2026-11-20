import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_VAD_CONFIG, VadSegmenter, rmsFromTimeDomain } from '../utils/vad'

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

/** 保留阈值：短于它的段按噪声丢弃；400ms 以上的应答（嗯/对/是的）必须保留并标记 */
export const MIN_KEEP_VOICED_MS = 400
/** VAD 采样间隔：从 100ms 降到 50ms，起录判定最多再早 50ms（首音节损失的采样窗口） */
export const VAD_TICK_MS = 50
/** 手动停录前补录的尾巴：防止最后一个字被 stop 截断 */
const STOP_TAIL_PAD_MS = 150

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

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) || ''
}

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
 * 录音 + 能量 VAD：
 * - 同一路 getUserMedia 流喂 AnalyserNode；
 * - 检测到语音才启动 MediaRecorder，静音 1000ms 结束本段（保证每段是独立完整 webm）；
 * - 最长 20s 强制切段，语音继续时自动接下一段；
 * - 400ms 以上的短语音保留上传并打 shortSpeech 标记，不再静默丢弃；
 * - 停止时释放麦克风轨道与 AudioContext。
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
  const analyserRef = useRef<AnalyserNode | null>(null)
  const sampleBufferRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunkStateRef = useRef<{
    chunks: Blob[]
    startAt: number
    endAt: number
    /** VAD 判定的真实有声时长；短声段据此丢弃，不按整段（含静音）时长 */
    voicedMs: number
  } | null>(null)
  const segmenterRef = useRef(new VadSegmenter({
    silenceMs: options.silenceMs ?? DEFAULT_VAD_CONFIG.silenceMs,
    minSpeechMs: options.minSpeechMs ?? DEFAULT_VAD_CONFIG.minSpeechMs,
    maxSegmentMs: options.maxSegmentMs ?? DEFAULT_VAD_CONFIG.maxSegmentMs
  }))
  const sessionStartRef = useRef(0)
  const stoppingRef = useRef(false)
  const restartAfterStopRef = useRef(false)
  const pendingSegmentRef = useRef<Promise<void> | null>(null)
  const resolveSegmentRef = useRef<(() => void) | null>(null)
  const mimeTypeRef = useRef('')
  const lastLevelRef = useRef(0)

  const cleanup = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    timerRef.current = null
    elapsedTimerRef.current = null
    recorderRef.current = null
    chunkStateRef.current = null
    analyserRef.current = null
    sampleBufferRef.current = null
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

  const startSegment = useCallback((startAt: number) => {
    const stream = streamRef.current
    if (!stream || stoppingRef.current) return
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(
        stream,
        mimeTypeRef.current ? { mimeType: mimeTypeRef.current } : undefined
      )
    } catch (recorderError) {
      emitError({
        code: 'recorder_failed',
        message: `无法创建录音器：${recorderError instanceof Error ? recorderError.message : String(recorderError)}`
      })
      return
    }
    const state = { chunks: [] as Blob[], startAt, endAt: startAt, voicedMs: 0 }
    chunkStateRef.current = state
    let resolveSegment: () => void
    const completion = new Promise<void>((resolve) => { resolveSegment = resolve })
    pendingSegmentRef.current = completion
    const settleSegment = () => {
      resolveSegment()
      if (pendingSegmentRef.current === completion) {
        pendingSegmentRef.current = null
        resolveSegmentRef.current = null
      }
    }
    resolveSegmentRef.current = settleSegment
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) state.chunks.push(event.data)
    }
    recorder.onstop = () => {
      const endAt = state.endAt || performance.now()
      const durationMs = Math.round(endAt - state.startAt)
      const blob = new Blob(state.chunks, { type: recorder.mimeType || mimeTypeRef.current || 'audio/webm' })
      if (recorderRef.current === recorder) recorderRef.current = null
      // 只有真正的噪声才丢；400ms 以上的短语音保留上传并打标，不再静默消失。
      // 保留阈值不得高于调用方显式配置的 minSpeechMs（测试/特殊场景可能设得更低）。
      const speechFloor = options.minSpeechMs ?? DEFAULT_VAD_CONFIG.minSpeechMs
      const minKeep = Math.min(options.minKeepMs ?? MIN_KEEP_VOICED_MS, speechFloor)
      if (blob.size > 0 && state.voicedMs >= minKeep) {
        onSegmentRef.current({
          id: globalThis.crypto?.randomUUID?.() || `seg-${Date.now()}`,
          blob,
          mimeType: blob.type || 'audio/webm',
          startTime: Math.max(0, Math.round(state.startAt - sessionStartRef.current)),
          endTime: Math.max(0, Math.round(endAt - sessionStartRef.current)),
          durationMs,
          voicedMs: Math.round(state.voicedMs),
          ...(state.voicedMs < speechFloor ? { shortSpeech: true } : {})
        })
      } else if (blob.size > 0) {
        // 诊断计数：被当噪声丢弃的短促声，必须在界面上可解释
        onDiagnosticRef.current?.({ type: 'short-dropped', voicedMs: Math.round(state.voicedMs) })
      }
      settleSegment()
      if (stoppingRef.current) return
      if (restartAfterStopRef.current) {
        restartAfterStopRef.current = false
        startSegment(performance.now())
      }
    }
    recorder.onerror = () => {
      emitError({ code: 'recorder_failed', message: '录音器发生错误，当前段已停止。' })
      settleSegment()
    }
    recorderRef.current = recorder
    try {
      recorder.start()
    } catch (startError) {
      recorderRef.current = null
      settleSegment()
      emitError({
        code: 'recorder_failed',
        message: `录音启动失败：${startError instanceof Error ? startError.message : String(startError)}`
      })
    }
  }, [emitError, options.minKeepMs, options.minSpeechMs])

  const finishSegment = useCallback((endAt: number, voicedMs?: number) => {
    const recorder = recorderRef.current
    if (chunkStateRef.current) {
      chunkStateRef.current.endAt = endAt
      if (typeof voicedMs === 'number') {
        chunkStateRef.current.voicedMs = Math.max(chunkStateRef.current.voicedMs, voicedMs)
      }
    }
    if (!recorder || recorder.state === 'inactive') return
    try {
      recorder.stop()
    } catch (stopError) {
      recorderRef.current = null
      resolveSegmentRef.current?.()
      emitError({
        code: 'recorder_failed',
        message: `录音收尾失败：${stopError instanceof Error ? stopError.message : String(stopError)}`
      })
    }
  }, [emitError])

  const tick = useCallback(() => {
    const analyser = analyserRef.current
    const buffer = sampleBufferRef.current
    if (!analyser || !buffer) return
    analyser.getFloatTimeDomainData(buffer)
    const rms = rmsFromTimeDomain(buffer)
    if (Math.abs(rms - lastLevelRef.current) > 0.004) {
      lastLevelRef.current = rms
      setLevel(rms)
    }
    const now = performance.now()
    const events = segmenterRef.current.feed(rms, now)
    for (const event of events) {
      if (event.type === 'speech-start') {
        if (!recorderRef.current) {
          onDiagnosticRef.current?.({ type: 'speech-start' })
          startSegment(now)
        }
      } else {
        restartAfterStopRef.current =
          event.reason === 'max-duration' && Boolean(recorderRef.current)
        finishSegment(now, event.voicedMs)
      }
    }
  }, [finishSegment, startSegment])

  const start = useCallback(async () => {
    if (isRecording || isStarting) return
    setError(null)
    setIsStarting(true)
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        emitError({ code: 'unsupported', message: '当前环境不支持麦克风录音。' })
        return
      }
      mimeTypeRef.current = pickMimeType()
      if (!mimeTypeRef.current) {
        emitError({ code: 'unsupported', message: '当前环境不支持 webm/opus 录音。' })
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
      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.25
      source.connect(analyser)
      analyserRef.current = analyser
      sampleBufferRef.current = new Float32Array(analyser.fftSize)
      sessionStartRef.current = performance.now()
      stoppingRef.current = false
      restartAfterStopRef.current = false
      segmenterRef.current.reset()
      setIsRecording(true)
      setElapsedMs(0)
      timerRef.current = setInterval(tick, VAD_TICK_MS)
      elapsedTimerRef.current = setInterval(() => {
        setElapsedMs(Math.max(0, Math.round(performance.now() - sessionStartRef.current)))
      }, 500)
    } catch (startError) {
      emitError(classifyError(startError))
      cleanup()
    } finally {
      setIsStarting(false)
    }
  }, [cleanup, emitError, isRecording, isStarting, tick])

  const stop = useCallback(async () => {
    if (!isRecording && !pendingSegmentRef.current) return
    setIsRecording(false)
    if (timerRef.current) clearInterval(timerRef.current)
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    timerRef.current = null
    elapsedTimerRef.current = null
    stoppingRef.current = true
    restartAfterStopRef.current = false
    const completion = pendingSegmentRef.current
    // 用户往往说完就点停：先把收尾时刻记进段状态（onstop 若在补录期间先到也不会丢段），
    // 再补录 150ms 尾巴，避免最后一个字被 stop 截断。
    const state = chunkStateRef.current
    if (state && recorderRef.current) {
      const markNow = performance.now()
      state.endAt = markNow + STOP_TAIL_PAD_MS
      state.voicedMs = Math.max(state.voicedMs, segmenterRef.current.currentVoicedMs(markNow))
      await new Promise<void>((resolve) => setTimeout(resolve, STOP_TAIL_PAD_MS))
    }
    const now = performance.now()
    finishSegment(now, segmenterRef.current.currentVoicedMs(now))
    if (completion) await completion
    cleanup()
  }, [cleanup, finishSegment, isRecording])

  const toggle = useCallback(async () => {
    if (isRecording) await stop()
    else await start()
  }, [isRecording, start, stop])

  useEffect(() => {
    const segmenter = segmenterRef.current
    return () => {
      stoppingRef.current = true
      const now = performance.now()
      finishSegment(now, segmenter.currentVoicedMs(now))
      cleanup()
    }
  }, [cleanup, finishSegment])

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
