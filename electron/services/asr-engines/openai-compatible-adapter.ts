import axios from 'axios'
import type {
  AsrCapabilities,
  AsrEngineConfig,
  AsrResult,
  AsrTestResult,
  AsrTranscribeOptions,
  IASRAdapter
} from './adapter'
import {
  emptyCapabilities,
  extForFormat,
  mimeForFormat,
  modelsEndpointFor,
  transcriptionEndpoint
} from './adapter'
import { buildMultipartBody, describeResponseError, readPath } from './multipart'

const SILICONFLOW_URL = 'https://api.siliconflow.cn/v1/audio/transcriptions'

/**
 * OpenAI-compatible 语音转写 adapter。
 * 星辰 /v1/audio/transcriptions 与 OpenAI 同形：multipart `file` + `model` → `{ text }`。
 */
export class OpenAICompatibleAsrAdapter implements IASRAdapter {
  readonly engineId: string
  readonly engineName: string
  readonly capabilities: AsrCapabilities

  constructor(private readonly config: AsrEngineConfig) {
    this.engineId = config.id
    this.engineName = config.name
    this.capabilities = emptyCapabilities(
      config.type === 'siliconflow'
        ? {
            mode: 'batch',
            twoPass: false,
            dynamicCorrection: false,
            hotwords: false,
            languages: ['zh', 'en', 'ja', 'ko'],
            maxAudioSeconds: 3600,
            maxAudioBytes: 50 * 1024 * 1024,
            ...(config.capabilities || {})
          }
        : { ...(config.capabilities || {}) }
    )
  }

  private endpoint(): string {
    return transcriptionEndpoint(this.config.apiUrl, SILICONFLOW_URL)
  }

  async transcribe(audio: Buffer, opts?: AsrTranscribeOptions): Promise<AsrResult> {
    const apiKey = (this.config.apiKey || '').trim()
    if (!apiKey) {
      return { success: false, error: '未填写 API Key，请在设置 → 模型 → 语音识别中配置' }
    }
    const maxBytes = this.capabilities.maxAudioBytes ?? 50 * 1024 * 1024
    if (audio.byteLength === 0) {
      return { success: false, error: '音频段为空，无法转写' }
    }
    if (audio.byteLength > maxBytes) {
      return {
        success: false,
        error: `音频段过大（${(audio.byteLength / 1024 / 1024).toFixed(1)}MB），上限 ${(maxBytes / 1024 / 1024).toFixed(0)}MB`
      }
    }

    const format = opts?.format || 'webm'
    const fields = [{ name: 'model', value: this.config.model || 'TeleAI/TeleSpeechASR' }]
    const { body, contentType } = buildMultipartBody(
      {
        field: 'file',
        filename: `segment.${extForFormat(format)}`,
        mime: mimeForFormat(format),
        data: audio
      },
      fields
    )

    try {
      const response = await axios.post(this.endpoint(), body, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': contentType
        },
        timeout: 120_000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
      })
      const traceId =
        headerValue(response.headers, 'x-siliconcloud-trace-id') ||
        headerValue(response.headers, 'x-trace-id')

      if (response.status >= 200 && response.status < 300) {
        const text =
          readPath(response.data, this.config.responseTextField || 'text') ??
          (typeof response.data === 'string' ? response.data : undefined)
        if (typeof text !== 'string' || !text.trim()) {
          return { success: false, error: '引擎返回成功但未包含文本字段', traceId }
        }
        return { success: true, text: text.trim(), traceId }
      }

      return {
        success: false,
        error: describeStatusError(response.status, response.data),
        traceId
      }
    } catch (error) {
      return {
        success: false,
        error: `转写请求失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  async testConnection(): Promise<AsrTestResult> {
    const apiKey = (this.config.apiKey || '').trim()
    if (!apiKey) return { success: false, error: '未填写 API Key' }
    const url = modelsEndpointFor(this.config.apiUrl, SILICONFLOW_URL)
    try {
      const response = await axios.get(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 15_000,
        validateStatus: () => true
      })
      if (response.status >= 200 && response.status < 300) return { success: true }
      if (response.status === 401 || response.status === 403) {
        return { success: false, error: 'API Key 无效或没有权限' }
      }
      return {
        success: false,
        error: `连接测试失败（HTTP ${response.status}）：${describeResponseError(response.data)}`
      }
    } catch (error) {
      return {
        success: false,
        error: `连接测试失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const record = headers as Record<string, unknown>
  const value = record[name] ?? record[name.toLowerCase()]
  return typeof value === 'string' ? value : undefined
}

export function describeStatusError(status: number, data: unknown): string {
  const details = describeResponseError(data)
  const suffix = details ? `：${details}` : ''
  if (status === 400) return `请求被拒绝（HTTP 400）${suffix}`
  if (status === 401) return `API Key 无效（HTTP 401）${suffix}`
  if (status === 403) return `没有访问权限（HTTP 403）${suffix}`
  if (status === 404) return `接口地址不存在（HTTP 404），请检查 API 地址${suffix}`
  if (status === 429) return `请求过于频繁（HTTP 429，可能触发 TPM 限制）${suffix}`
  if (status === 503) return `服务暂时过载（HTTP 503），请稍后重试${suffix}`
  if (status === 504) return `服务超时（HTTP 504），请稍后重试${suffix}`
  return `转写失败（HTTP ${status}）${suffix}`
}
