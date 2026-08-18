/**
 * 千问 DashScope TTS 引擎预设。
 * 千问已从内置引擎降级为普通自定义引擎（type: http），
 * 此预设是主进程迁移旧配置与前端「添加引擎」表单的唯一模板来源。
 */

export const QWEN_DASHSCOPE_URL =
  'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-to-speech/generation'

export const QWEN_DASHSCOPE_PRESET = {
  id: 'qwen',
  name: '千问 TTS（阿里云）',
  type: 'http' as const,
  apiUrl: QWEN_DASHSCOPE_URL,
  requestMethod: 'POST' as const,
  requestTemplate: {
    model: 'qwen3-tts-flash',
    input: { text: '{text}' },
    parameters: { voice: '{voice}' }
  },
  responseFormat: 'url' as const,
  responseAudioField: 'output.audio.url'
}
