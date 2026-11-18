/**
 * ASR 引擎基础测试（multipart / 端点归一 / 导入探测 / local 守卫）。
 * Run: npx tsx tests/asrEngine.test.ts
 */
import {
  modelsEndpointFor,
  transcriptionEndpoint
} from '../electron/services/asr-engines/adapter'
import { buildMultipartBody, readPath } from '../electron/services/asr-engines/multipart'
import { AsrEngineManager } from '../electron/services/asr-engines/asr-engine-manager'
import type { AsrEngineConfig } from '../electron/services/asr-engines/adapter'

let passed = 0
let failed = 0

function assert(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

type TestManager = AsrEngineManager & {
  config: AsrEngineConfig[]
  adapters: Map<string, unknown>
}

function createManager(): TestManager {
  const manager = Object.create(AsrEngineManager.prototype) as TestManager
  manager.config = [
    {
      id: 'siliconflow',
      name: '星辰',
      type: 'siliconflow',
      enabled: true,
      apiUrl: 'https://api.siliconflow.cn/v1/audio/transcriptions'
    }
  ]
  manager.adapters = new Map()
  return manager
}

console.log('\nASR engine')

assert('multipart body contains fields and file bytes', () => {
  const audio = Buffer.from([1, 2, 3, 4])
  const { body, contentType } = buildMultipartBody(
    { field: 'file', filename: 'segment.webm', mime: 'audio/webm', data: audio },
    [{ name: 'model', value: 'TeleAI/TeleSpeechASR' }]
  )
  return (
    contentType.startsWith('multipart/form-data; boundary=') &&
    body.includes(Buffer.from('name="model"')) &&
    body.includes(Buffer.from('filename="segment.webm"')) &&
    body.includes(audio)
  )
})

assert('readPath supports dotted object and array indexes', () => {
  return (
    readPath({ data: { result: [{ text: 'hello' }] } }, 'data.result.0.text') === 'hello' &&
    readPath({ text: 'ok' }, 'text') === 'ok' &&
    readPath({ text: 'ok' }, 'missing') === undefined
  )
})

assert('transcription endpoint normalizes base/v1/full URLs', () => {
  return (
    transcriptionEndpoint('https://api.siliconflow.cn/v1', 'x') ===
      'https://api.siliconflow.cn/v1/audio/transcriptions' &&
    transcriptionEndpoint('https://api.openai.com/v1/audio/transcriptions', 'x') ===
      'https://api.openai.com/v1/audio/transcriptions' &&
    transcriptionEndpoint('api.example.com', 'x') ===
      'https://api.example.com/v1/audio/transcriptions'
  )
})

assert('models endpoint derives from transcriptions endpoint', () => {
  return (
    modelsEndpointFor('https://api.siliconflow.cn/v1/audio/transcriptions', 'x') ===
    'https://api.siliconflow.cn/v1/models'
  )
})

assert('importEngine normalizes flat config and assigns unique id', () => {
  const manager = createManager()
  const result = manager.importEngine(
    JSON.stringify({
      name: 'Local Whisper',
      baseUrl: 'http://127.0.0.1:9000/v1',
      type: 'http',
      model: 'whisper-1',
      fileField: 'audio'
    })
  )
  return Boolean(
    result.success &&
      result.config?.type === 'http' &&
      result.config.id === 'local-whisper' &&
      result.config.apiUrl === 'http://127.0.0.1:9000/v1' &&
      result.config.fileField === 'audio'
  )
})

assert('importEngine rejects config without apiUrl', () => {
  const manager = createManager()
  const result = manager.importEngine(JSON.stringify({ name: 'bad' }))
  return result.success === false && Boolean(result.error)
})

assert('local engine cannot be activated', () => {
  const manager = createManager()
  manager.config.push({
    id: 'funasr',
    name: 'FunASR',
    type: 'local',
    enabled: true
  })
  const result = manager.setActiveEngine('funasr')
  return result.success === false && Boolean(result.error?.includes('本地'))
})

assert('unknown engine activation fails with reason', () => {
  const manager = createManager()
  const result = manager.setActiveEngine('nope')
  return result.success === false && Boolean(result.error?.includes('未知'))
})

console.log(`\nASR engine: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
