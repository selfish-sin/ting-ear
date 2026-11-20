/**
 * 本地 sherpa-onnx ASR 手动体检（不进 npm test，需要本机模型与 python 环境）。
 *
 * 用法：
 *   npx tsx scripts/local-asr-check.ts "D:/path/sample.wav"
 *   npx tsx scripts/local-asr-check.ts "D:/path/sample.wav" "D:/models/firered-int8"
 *
 * 只验证：脚本能否拉起 python、模型能否加载、wav 能否解码出文本。
 */
import { readFileSync } from 'node:fs'
import {
  LocalSherpaAsrAdapter,
  detectLocalSherpaModelDir,
  shutdownLocalSherpaSidecars
} from '../electron/services/asr-engines/local-sherpa-adapter'

async function main(): Promise<void> {
  const wavPath = process.argv[2]
  if (!wavPath) {
    console.error('用法：npx tsx scripts/local-asr-check.ts <wav 路径> [模型目录]')
    process.exit(2)
  }
  const modelDir = process.argv[3] || detectLocalSherpaModelDir()
  const adapter = new LocalSherpaAsrAdapter({
    id: 'local-sherpa',
    name: '本地・FireRedASR2',
    type: 'local_sherpa',
    enabled: true,
    localModelDir: modelDir,
    localPython: 'python',
    localThreads: 4
  })
  console.log(`模型目录：${modelDir || '（未探测到）'}`)
  const probe = await adapter.testConnection()
  console.log(`环境检查：${probe.success ? 'ok' : `失败 - ${probe.error}`}`)
  if (!probe.success) process.exit(1)
  const audio = readFileSync(wavPath)
  const coldStart = Date.now()
  const first = await adapter.transcribe(audio, { format: 'wav' })
  const coldMs = Date.now() - coldStart
  if (!first.success) {
    console.error(`失败：${first.error}`)
    process.exit(1)
  }
  const warmStart = Date.now()
  const second = await adapter.transcribe(audio, { format: 'wav' })
  const warmMs = Date.now() - warmStart
  console.log(`音频：${(audio.byteLength / 32000).toFixed(1)}s`)
  console.log(`冷启动：${coldMs}ms`)
  console.log(`复用进程：${warmMs}ms${second.success ? '' : `（失败：${second.error}）`}`)
  console.log(`文本：${first.text}`)
  console.log(`二次一致：${second.success && second.text === first.text ? 'yes' : 'no'}`)
  // 常驻边车会拖住事件循环：体检结束必须主动收掉
  shutdownLocalSherpaSidecars()
  process.exit(0)
}

void main()
