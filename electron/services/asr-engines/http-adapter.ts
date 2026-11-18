import axios from 'axios'
import type {
  AsrCapabilities,
  AsrEngineConfig,
  AsrResult,
  AsrTestResult,
  AsrTranscribeOptions,
  IASRAdapter
} from './adapter'
import { emptyCapabilities, extForFormat, mimeForFormat } from './adapter'
import { buildMultipartBody, describeResponseError, readPath } from './multipart'
import { describeStatusError } from './openai-compatible-adapter'

/**
 * 通用 HTTP ASR adapter（multipart）。
 * 与 TTS 的 JSON requestTemplate 不同：音频输入必须走二进制表单，因此显式声明文件字段。
 */
export class HttpAsrAdapter implements IASRAdapter {
  readonly engineId: string
  readonly engineName: string
  readonly capabilities: AsrCapabilities

  constructor(private readonly config: AsrEngineConfig) {
    this.engineId = config.id
    this.engineName = config.name
    this.capabilities = emptyCapabilities({
      mode: 'batch',
      languages: ['zh'],
      maxAudioSeconds: 3600,
      maxAudioBytes: 50 * 1024 * 1024,
      ...(config.capabilities || {})
    })
  }

  async transcribe(audio: Buffer, opts?: AsrTranscribeOptions): Promise<AsrResult> {
    const apiUrl = (this.config.apiUrl || '').trim()
    if (!apiUrl) return { success: false, error: '未填写 API 地址' }
    if (audio.byteLength === 0) return { success: false, error: '音频段为空，无法转写' }

    const format = opts?.format || 'webm'
    const fields = Object.entries(this.config.extraFormFields || {}).map(([name, value]) => ({
      name,
      value
    }))
    const modelField = this.config.modelField ?? 'model'
    if (this.config.model && modelField) {
      fields.push({ name: modelField, value: this.config.model })
    }

    const { body, contentType } = buildMultipartBody(
      {
        field: this.config.fileField || 'file',
        filename: `segment.${extForFormat(format)}`,
        mime: mimeForFormat(format),
        data: audio
      },
      fields
    )

    const headers: Record<string, string> = { 'Content-Type': contentType }
    const apiKey = (this.config.apiKey || '').trim()
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    try {
      const response = await axios.request({
        url: apiUrl,
        method: this.config.requestMethod || 'POST',
        headers,
        data: body,
        timeout: 120_000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
      })
      if (response.status >= 200 && response.status < 300) {
        const text = readPath(response.data, this.config.responseTextField || 'text')
        if (typeof text !== 'string' || !text.trim()) {
          return { success: false, error: '引擎返回成功但未找到文本字段，请检查「响应文本字段」' }
        }
        return { success: true, text: text.trim() }
      }
      return { success: false, error: describeStatusError(response.status, response.data) }
    } catch (error) {
      return {
        success: false,
        error: `转写请求失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  async testConnection(): Promise<AsrTestResult> {
    const apiUrl = (this.config.apiUrl || '').trim()
    if (!apiUrl) return { success: false, error: '未填写 API 地址' }
    try {
      const response = await axios.get(apiUrl, {
        headers: (this.config.apiKey || '').trim()
          ? { Authorization: `Bearer ${(this.config.apiKey || '').trim()}` }
          : undefined,
        timeout: 15_000,
        validateStatus: () => true
      })
      // 通用引擎可能只接受 POST，405 也说明地址可达
      if (
        (response.status >= 200 && response.status < 400) ||
        response.status === 405
      ) {
        return { success: true }
      }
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
