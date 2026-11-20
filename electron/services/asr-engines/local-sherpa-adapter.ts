import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AsrEngineConfig,
  AsrResult,
  AsrTestResult,
  AsrTranscribeOptions,
  IASRAdapter
} from './adapter'
import { emptyCapabilities } from './adapter'

/**
 * 本地 ASR：FireRedASR2-AED（sherpa-onnx int8，CPU，不依赖 torch）。
 *
 * 为什么走 Python 边车：`sherpa-onnx-node` 是原生插件，对 Electron ABI 需要重编译；
 * 本机已装好 `sherpa_onnx` 与模型，用子进程最省事，也不阻塞主进程事件循环。
 *
 * 关键取舍：**模型只加载一次**。每段都 spawn 一个 python 会重读 1.2GB 模型
 * （实测单段 10s 音频 11s，几乎全是加载），所以用常驻边车 + stdin/stdout 行协议，
 * 请求在适配器内串行（真并发反而会抢 CPU）。
 *
 * 约束：只接受 16k 单声道 16-bit WAV（录音已统一为 PCM→WAV）。
 */

/** 常驻边车脚本：从 stdin 读 JSON 请求，逐行输出 JSON 结果 */
const SIDECAR_SCRIPT = String.raw`
import array, json, os, sys, wave

# Windows 下 Python 默认用本地编码（cp936）写 stdout，Node 按 utf-8 解码会变乱码
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')

def read_wav(path):
    with wave.open(path, 'rb') as handle:
        rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        frames = handle.readframes(handle.getnframes())
    if width != 2:
        raise ValueError('only 16-bit PCM wav is supported')
    pcm = array.array('h')
    pcm.frombytes(frames)
    if channels > 1:
        pcm = array.array('h', [
            int(sum(pcm[index:index + channels]) / channels)
            for index in range(0, len(pcm), channels)
        ])
    return rate, [sample / 32768.0 for sample in pcm]

def create_recognizer(sherpa, model_dir, threads):
    return sherpa.OfflineRecognizer.from_fire_red_asr(
        encoder=os.path.join(model_dir, 'encoder.int8.onnx'),
        decoder=os.path.join(model_dir, 'decoder.int8.onnx'),
        tokens=os.path.join(model_dir, 'tokens.txt'),
        num_threads=max(1, threads),
        decoding_method='greedy_search',
        provider='cpu',
    )

def main():
    recognizer = None
    signature = None
    sherpa = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get('id')
            model_dir = request['model_dir']
            threads = int(request.get('threads', 4))
            key = (model_dir, threads)
            if sherpa is None:
                import sherpa_onnx
                sherpa = sherpa_onnx
            if recognizer is None or signature != key:
                recognizer = create_recognizer(sherpa, model_dir, threads)
                signature = key
            rate, samples = read_wav(request['wav'])
            if rate != 16000:
                raise ValueError('expect 16k wav, got %s' % rate)
            stream = recognizer.create_stream()
            stream.accept_waveform(rate, samples)
            recognizer.decode_stream(stream)
            text = (stream.result.text or '').strip()
            print(json.dumps({'id': request_id, 'text': text}, ensure_ascii=False), flush=True)
        except Exception as error:
            print(json.dumps({'id': request_id, 'error': str(error)}, ensure_ascii=False), flush=True)

main()
`

const MODEL_FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'tokens.txt']
const REQUEST_TIMEOUT_MS = 180_000
const START_TIMEOUT_MS = 30_000

/** 默认模型目录候选：本机已下载的 FireRed int8 目录 */
export const LOCAL_SHERPA_MODEL_CANDIDATES = [
  'D:/projects/youtube_tool_v2/models/firered_asr2_aed/sherpa-onnx-fire-red-asr2-zh_en-int8-2026-02-26'
]

export function detectLocalSherpaModelDir(): string {
  for (const candidate of LOCAL_SHERPA_MODEL_CANDIDATES) {
    try {
      if (MODEL_FILES.every((file) => existsSync(join(candidate, file)))) return candidate
    } catch {
      // 权限/路径异常时继续找下一个
    }
  }
  return ''
}

/** 模型解压后可能多一层目录：向下找一层含三件套的子目录 */
function resolveModelDir(config: AsrEngineConfig): string {
  const configured = (config.localModelDir || '').trim()
  if (configured) {
    if (MODEL_FILES.every((file) => existsSync(join(configured, file)))) return configured
    if (existsSync(configured)) {
      try {
        for (const entry of readdirSync(configured, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const nested = join(configured, entry.name)
          if (MODEL_FILES.every((file) => existsSync(join(nested, file)))) return nested
        }
      } catch {
        // 目录不可读时按原配置返回，由调用方报错
      }
    }
    return configured
  }
  return detectLocalSherpaModelDir()
}

function writeScript(): string {
  const target = join(tmpdir(), 'ting-ear-local-asr.py')
  writeFileSync(target, SIDECAR_SCRIPT, 'utf-8')
  return target
}

interface PendingRequest {
  resolve: (value: { text?: string; error?: string }) => void
  timer: ReturnType<typeof setTimeout>
}

/** 常驻边车：一次加载模型，之后按行收发 */
class SherpaSidecar {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending = new Map<string, PendingRequest>()
  private chain: Promise<unknown> = Promise.resolve()
  private signature = ''
  private stderrTail = ''

  constructor(
    private readonly python: string,
    private readonly modelDir: string,
    private readonly threads: number
  ) {
    const signature = `${python}|${modelDir}|${threads}`
    this.signature = signature
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child
    const script = writeScript()
    const child = spawn(this.python, ['-u', script], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    })
    this.stderrTail = ''
    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk))
    child.stderr.on('data', (chunk) => {
      this.stderrTail = `${this.stderrTail}${String(chunk)}`.slice(-800)
    })
    child.on('exit', (code) => {
      this.child = null
      const reason = `本地识别进程已退出（code ${code ?? 'null'}）${this.stderrTail ? `：${this.stderrTail.slice(-300)}` : ''}`
      for (const [, request] of this.pending) {
        clearTimeout(request.timer)
        request.resolve({ error: reason })
      }
      this.pending.clear()
    })
    child.stdin.on('error', () => {
      // 子进程已退出时 write 会报错，由 exit 回调统一处理
    })
    this.child = child
    return child
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      index = this.buffer.indexOf('\n')
      if (!line) continue
      let parsed: { id?: string; text?: string; error?: string }
      try {
        parsed = JSON.parse(line) as { id?: string; text?: string; error?: string }
      } catch {
        // 库自身的日志行忽略
        continue
      }
      const id = parsed.id
      if (!id) continue
      const request = this.pending.get(id)
      if (!request) continue
      clearTimeout(request.timer)
      this.pending.delete(id)
      request.resolve(parsed)
    }
  }

  transcribe(wavPath: string): Promise<{ text?: string; error?: string }> {
    // 串行：多个段同时进来会抢 CPU，也会打乱 stdout 顺序
    const run = this.chain.then(() => this.request(wavPath))
    this.chain = run.catch(() => undefined)
    return run
  }

  private request(wavPath: string): Promise<{ text?: string; error?: string }> {
    const child = this.ensureChild()
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.kill()
        resolve({ error: `本地识别超时（${REQUEST_TIMEOUT_MS}ms），已重启识别进程` })
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, timer })
      try {
        child.stdin.write(
          `${JSON.stringify({
            id,
            wav: wavPath,
            model_dir: this.modelDir,
            threads: this.threads
          })}\n`
        )
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve({ error: `写入识别请求失败：${error instanceof Error ? error.message : String(error)}` })
      }
    })
  }

  kill(): void {
    const child = this.child
    this.child = null
    if (!child) return
    try {
      child.kill()
    } catch {
      // 已退出
    }
  }

  get identity(): string {
    return this.signature
  }
}

const sidecars = new Map<string, SherpaSidecar>()

/** 退出/测试时主动收掉边车（否则 Node 进程会因为子进程句柄而不退出） */
export function shutdownLocalSherpaSidecars(): void {
  for (const [, sidecar] of sidecars) sidecar.kill()
  sidecars.clear()
}

process.once('exit', () => shutdownLocalSherpaSidecars())

export class LocalSherpaAsrAdapter implements IASRAdapter {
  readonly engineId: string
  readonly engineName: string
  readonly capabilities
  /** 本适配器当前使用的边车 key（配置变化时用来回收旧进程） */
  private sidecarKey = ''

  constructor(private readonly config: AsrEngineConfig) {
    this.engineId = config.id
    this.engineName = config.name
    this.capabilities = emptyCapabilities({
      mode: 'batch',
      languages: ['zh', 'en'],
      // 录音单段上限 20s；留足余量，长音频由前端分段
      maxAudioSeconds: 60,
      maxAudioBytes: 20 * 1024 * 1024,
      ...(config.capabilities || {})
    })
  }

  private python(): string {
    return (this.config.localPython || '').trim() || (process.platform === 'win32' ? 'python' : 'python3')
  }

  private missingFiles(): string[] {
    const dir = resolveModelDir(this.config)
    if (!dir) return ['模型目录未配置']
    return MODEL_FILES.filter((file) => !existsSync(join(dir, file)))
  }

  private sidecar(): SherpaSidecar {
    const python = this.python()
    const modelDir = resolveModelDir(this.config)
    const threads = Number(this.config.localThreads) > 0 ? Number(this.config.localThreads) : 4
    const key = `${python}|${modelDir}|${threads}`
    // 改过配置（模型目录/解释器/线程）就收掉旧进程，避免常驻 Python 越攒越多
    if (this.sidecarKey && this.sidecarKey !== key) {
      sidecars.get(this.sidecarKey)?.kill()
      sidecars.delete(this.sidecarKey)
    }
    this.sidecarKey = key
    const existing = sidecars.get(key)
    if (existing) return existing
    const created = new SherpaSidecar(python, modelDir, threads)
    sidecars.set(key, created)
    return created
  }

  async transcribe(audio: Buffer, opts?: AsrTranscribeOptions): Promise<AsrResult> {
    const format = opts?.format || 'wav'
    if (format !== 'wav') {
      return {
        success: false,
        error: '本地引擎只接受 wav（当前录音已是 16k wav；历史 webm 段请改用云端或重转）'
      }
    }
    if (audio.byteLength === 0) return { success: false, error: '音频段为空，无法转写' }
    const missing = this.missingFiles()
    if (missing.length > 0) {
      return {
        success: false,
        error: `本地模型缺失：${missing.join('、')}（设置 → 模型 → 语音识别 里填模型目录）`
      }
    }
    const wavPath = join(tmpdir(), `ting-ear-asr-${randomUUID()}.wav`)
    writeFileSync(wavPath, audio)
    try {
      const payload = await this.sidecar().transcribe(wavPath)
      if (payload.error) return { success: false, error: `本地识别失败：${payload.error}` }
      const text = (payload.text || '').trim()
      if (!text) return { success: false, error: '本地引擎返回空文本（可能是静音或过短）' }
      return { success: true, text }
    } catch (error) {
      return {
        success: false,
        error: `本地识别异常：${error instanceof Error ? error.message : String(error)}`
      }
    } finally {
      try {
        unlinkSync(wavPath)
      } catch {
        // 临时文件清理失败不影响结果
      }
    }
  }

  async testConnection(): Promise<AsrTestResult> {
    const missing = this.missingFiles()
    if (missing.length > 0) return { success: false, error: `本地模型缺失：${missing.join('、')}` }
    const result = await new Promise<{ code: number; stderr: string }>((resolve) => {
      const child = spawn(this.python(), ['-c', 'import sherpa_onnx'], { windowsHide: true })
      let stderr = ''
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // 已退出
        }
        resolve({ code: -1, stderr: `${stderr}\n检查超时（${START_TIMEOUT_MS}ms）` })
      }, START_TIMEOUT_MS)
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk)
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        resolve({ code: -1, stderr: `${stderr}\n${String(error)}` })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code: typeof code === 'number' ? code : -1, stderr })
      })
    })
    if (result.code !== 0) {
      return {
        success: false,
        error: `解释器「${this.python()}」无法导入 sherpa_onnx：${result.stderr.trim().slice(-200) || '未知错误'}`
      }
    }
    return { success: true }
  }
}
