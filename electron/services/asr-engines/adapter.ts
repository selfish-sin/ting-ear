/**
 * ASR Engine Adapter Interface.
 * 镜像 TTS `ITTSAdapter`：可插拔引擎 + capabilities 驱动 UI。
 */

export type AsrEngineType = 'siliconflow' | 'openai' | 'http' | 'local' | 'local_sherpa'

export interface AsrCapabilities {
  /** batch = 整段上传；streaming = 预留流式会话 */
  mode: 'batch' | 'streaming'
  twoPass: boolean
  dynamicCorrection: boolean
  hotwords: boolean
  languages: string[]
  maxAudioSeconds?: number
  maxAudioBytes?: number
}

export interface AsrEngineConfig {
  id: string
  name: string
  type: AsrEngineType
  enabled: boolean
  apiUrl?: string
  apiKey?: string
  model?: string
  requestMethod?: 'POST' | 'GET'
  /** 通用 http：multipart 文件字段名 */
  fileField?: string
  /** 通用 http：模型字段名，空串表示不发送 */
  modelField?: string
  /** 通用 http：额外表单字段 */
  extraFormFields?: Record<string, string>
  /** 响应文本字段路径，支持 a.b.0.c；默认 text */
  responseTextField?: string
  capabilities?: Partial<AsrCapabilities>
  sortOrder?: number
  /** local 预留 */
  localCommand?: string
  localWorkDir?: string
  /** local_sherpa：FireRedASR2 int8 模型目录（含 encoder/decoder/tokens） */
  localModelDir?: string
  /** local_sherpa：Python 解释器（需能 import sherpa_onnx），缺省用 PATH 里的 python */
  localPython?: string
  /** local_sherpa：解码线程数 */
  localThreads?: number
}

export type AsrAudioFormat = 'webm' | 'wav' | 'mp3' | 'm4a' | 'ogg'

export interface AsrTranscribeOptions {
  format?: AsrAudioFormat
  language?: string
  hotwords?: string[]
}

export interface AsrResult {
  success: boolean
  text?: string
  /** 保留原始原因，禁止静默吞错 */
  error?: string
  traceId?: string
}

export interface AsrTestResult {
  success: boolean
  error?: string
}

export interface IASRAdapter {
  readonly engineId: string
  readonly engineName: string
  readonly capabilities: AsrCapabilities
  /** 批量：整段音频 → 文本（首版唯一实现路径） */
  transcribe(audio: Buffer, opts?: AsrTranscribeOptions): Promise<AsrResult>
  testConnection(): Promise<AsrTestResult>
  /** 流式后门：首版 batch 不实现，接口预留 */
  startStream?(cb: {
    onPartial: (text: string) => void
    onFinal: (text: string) => void
  }): Promise<{ push(chunk: Buffer): void; stop(): Promise<void> }>
}

export const DEFAULT_ASR_CAPABILITIES: AsrCapabilities = {
  mode: 'batch',
  twoPass: false,
  dynamicCorrection: false,
  hotwords: false,
  languages: ['zh', 'en'],
  maxAudioSeconds: 3600,
  maxAudioBytes: 50 * 1024 * 1024
}

const FORMAT_MIME: Record<AsrAudioFormat, string> = {
  webm: 'audio/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg'
}

const FORMAT_EXT: Record<AsrAudioFormat, string> = {
  webm: 'webm',
  wav: 'wav',
  mp3: 'mp3',
  m4a: 'm4a',
  ogg: 'ogg'
}

export function mimeForFormat(format: AsrAudioFormat): string {
  return FORMAT_MIME[format] || 'application/octet-stream'
}

export function extForFormat(format: AsrAudioFormat): string {
  return FORMAT_EXT[format] || 'webm'
}

/** 把用户填写的地址归一为实际的 transcriptions 端点 */
export function transcriptionEndpoint(apiUrl: string | undefined, fallback: string): string {
  const raw = (apiUrl || '').trim().replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, '')
  if (!raw) return fallback
  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(raw) ? raw : `https://${raw}`
  const trimmed = withProtocol.replace(/\/+$/, '')
  if (/\/audio\/transcriptions$/i.test(trimmed)) return trimmed
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/audio/transcriptions`
  return `${trimmed}/v1/audio/transcriptions`
}

/** 从 transcriptions 端点派生 /models 用于鉴权探测 */
export function modelsEndpointFor(apiUrl: string | undefined, fallback: string): string {
  const endpoint = transcriptionEndpoint(apiUrl, fallback)
  return endpoint.replace(/\/audio\/transcriptions$/i, '/models')
}

export function emptyCapabilities(partial?: Partial<AsrCapabilities>): AsrCapabilities {
  return { ...DEFAULT_ASR_CAPABILITIES, ...(partial || {}) }
}
