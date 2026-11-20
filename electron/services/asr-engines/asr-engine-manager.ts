import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getDataDir } from '../../ipc/fileHandlers'
import type {
  AsrEngineConfig,
  AsrResult,
  AsrTestResult,
  AsrTranscribeOptions,
  IASRAdapter
} from './adapter'
import { DEFAULT_ASR_CAPABILITIES } from './adapter'
import { HttpAsrAdapter } from './http-adapter'
import { LocalSherpaAsrAdapter, detectLocalSherpaModelDir } from './local-sherpa-adapter'
import { OpenAICompatibleAsrAdapter } from './openai-compatible-adapter'

const CONFIG_FILE = 'asr-engines.json'
const BUILTIN_ID = 'siliconflow'
const LOCAL_SHERPA_ID = 'local-sherpa'

/** 本地引擎内置项：模型目录能自动探测就填上，探测不到留空由用户在设置里填 */
function localSherpaDefault(): AsrEngineConfig {
  return {
    id: LOCAL_SHERPA_ID,
    name: '本地・FireRedASR2（sherpa-onnx）',
    type: 'local_sherpa',
    enabled: true,
    model: 'fire-red-asr2-zh_en-int8',
    localModelDir: detectLocalSherpaModelDir(),
    localPython: 'python',
    localThreads: 4,
    sortOrder: 1,
    capabilities: { ...DEFAULT_ASR_CAPABILITIES, languages: ['zh', 'en'], maxAudioSeconds: 60 }
  }
}

const BUILTIN_SILICONFLOW: AsrEngineConfig = {
  id: BUILTIN_ID,
  name: '硅基流动・星辰 ASR（免费）',
  type: 'siliconflow',
  enabled: true,
  apiUrl: 'https://api.siliconflow.cn/v1/audio/transcriptions',
  model: 'TeleAI/TeleSpeechASR',
  sortOrder: 0,
  capabilities: { ...DEFAULT_ASR_CAPABILITIES }
}

interface StoredConfig {
  activeEngineId?: string
  engines?: AsrEngineConfig[]
}

/**
 * ASR 引擎管理器（镜像 TTS EngineManager）。
 * 与 TTS 的差异：配置保存失败必须抛出（禁止静默吞错），由 IPC 层转为用户可见错误。
 */
export class AsrEngineManager {
  private adapters = new Map<string, IASRAdapter>()
  private config: AsrEngineConfig[] = []
  private activeEngineId: string = BUILTIN_ID

  constructor() {
    this.loadConfig()
    this.init()
  }

  private getConfigPath(): string {
    const dir = getDataDir()
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return join(dir, CONFIG_FILE)
  }

  private loadConfig(): void {
    try {
      const path = this.getConfigPath()
      if (!existsSync(path)) {
        this.config = [cloneConfig(BUILTIN_SILICONFLOW), localSherpaDefault()]
        return
      }
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
      const stored: StoredConfig = Array.isArray(parsed)
        ? { engines: parsed as AsrEngineConfig[] }
        : ((parsed || {}) as StoredConfig)
      this.config = mergeBuiltin(Array.isArray(stored.engines) ? stored.engines : [])
      if (typeof stored.activeEngineId === 'string') {
        this.activeEngineId = stored.activeEngineId
      }
    } catch (error) {
      console.error('[AsrEngineManager] 读取 asr-engines.json 失败，使用默认配置', error)
      this.config = [cloneConfig(BUILTIN_SILICONFLOW), localSherpaDefault()]
    }
  }

  /** 保存失败向上抛，不被 IPC 静默吞掉；tmp+rename 原子写 */
  private saveConfig(): void {
    const payload: StoredConfig = {
      activeEngineId: this.activeEngineId,
      engines: this.config
    }
    const path = this.getConfigPath()
    const tmp = `${path}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8')
    try {
      renameSync(tmp, path)
    } finally {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    }
  }

  private init(): void {
    for (const cfg of this.config) this.registerAdapter(cfg)
  }

  private registerAdapter(cfg: AsrEngineConfig): void {
    if (cfg.type === 'local') return
    if (cfg.type === 'siliconflow' || cfg.type === 'openai') {
      this.adapters.set(cfg.id, new OpenAICompatibleAsrAdapter(cfg))
      return
    }
    if (cfg.type === 'local_sherpa') {
      this.adapters.set(cfg.id, new LocalSherpaAsrAdapter(cfg))
      return
    }
    if (cfg.type === 'http') {
      this.adapters.set(cfg.id, new HttpAsrAdapter(cfg))
    }
  }

  getEngineConfigs(): AsrEngineConfig[] {
    return [...this.config]
      .sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99))
      .map(cloneConfig)
  }

  getActiveEngineId(): string {
    return this.activeEngineId
  }

  setActiveEngine(engineId: string): { success: boolean; error?: string } {
    const cfg = this.config.find((item) => item.id === engineId)
    if (!cfg) return { success: false, error: `未知的转写引擎：${engineId}` }
    if (cfg.type === 'local') {
      return { success: false, error: '这个本地引擎是旧占位项，请改用「本地・FireRedASR2」' }
    }
    if (!this.adapters.has(engineId)) {
      return { success: false, error: `引擎未注册：${engineId}` }
    }
    this.activeEngineId = engineId
    try {
      this.saveConfig()
      return { success: true }
    } catch (error) {
      return { success: false, error: `保存引擎配置失败：${errorText(error)}` }
    }
  }

  async transcribe(
    audio: Buffer,
    opts?: AsrTranscribeOptions,
    engineId?: string
  ): Promise<AsrResult> {
    const target = engineId || this.activeEngineId
    const adapter = this.adapters.get(target)
    if (!adapter) {
      const cfg = this.config.find((item) => item.id === target)
      return {
        success: false,
        error:
          cfg?.type === 'local'
            ? '这个本地引擎是旧占位项，请改用「本地・FireRedASR2」'
            : `转写引擎不可用：${target}`
      }
    }
    try {
      return await adapter.transcribe(audio, opts)
    } catch (error) {
      return { success: false, error: `转写异常：${errorText(error)}` }
    }
  }

  async testConnection(engineId?: string): Promise<AsrTestResult> {
    const target = engineId || this.activeEngineId
    const adapter = this.adapters.get(target)
    if (!adapter) {
      return { success: false, error: `引擎不可用：${target}` }
    }
    try {
      return await adapter.testConnection()
    } catch (error) {
      return { success: false, error: `连接测试异常：${errorText(error)}` }
    }
  }

  addCustomEngine(config: AsrEngineConfig): void {
    validateConfig(config)
    if (config.id === BUILTIN_ID) {
      throw new Error('内置引擎 id 不可用于自定义引擎')
    }
    if (this.config.some((item) => item.id === config.id)) {
      this.updateCustomEngine(config)
      return
    }
    this.config.push(cloneConfig(config))
    this.registerAdapter(config)
    this.saveConfig()
  }

  updateCustomEngine(config: AsrEngineConfig): void {
    validateConfig(config)
    const index = this.config.findIndex((item) => item.id === config.id)
    if (index < 0) throw new Error(`引擎不存在：${config.id}`)
    const existing = this.config[index]
    // 内置引擎保留身份字段，只允许改连接参数
    const next: AsrEngineConfig =
      existing.id === BUILTIN_ID
        ? { ...existing, ...cloneConfig(config), id: BUILTIN_ID, type: 'siliconflow', name: config.name || existing.name }
        : cloneConfig(config)
    this.config[index] = next
    this.registerAdapter(next)
    this.saveConfig()
  }

  deleteCustomEngine(engineId: string): void {
    if (engineId === BUILTIN_ID) throw new Error('内置引擎不可删除')
    if (engineId === LOCAL_SHERPA_ID) throw new Error('本地引擎为内置项，不可删除（可改模型目录）')
    this.config = this.config.filter((item) => item.id !== engineId)
    this.adapters.delete(engineId)
    if (this.activeEngineId === engineId) this.activeEngineId = BUILTIN_ID
    this.saveConfig()
  }

  updateSortOrder(orderedIds: string[]): void {
    for (const cfg of this.config) {
      const index = orderedIds.indexOf(cfg.id)
      if (index >= 0) cfg.sortOrder = index
    }
    this.saveConfig()
  }

  /** 支持从 curl / Python 片段中提取到的 JSON，或标准引擎 JSON */
  importEngine(jsonStr: string): { success: boolean; error?: string; config?: AsrEngineConfig; detectedFormat?: string } {
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonStr)
    } catch (error) {
      return { success: false, error: `JSON 解析失败：${errorText(error)}` }
    }
    const record = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
    const source = (record.engine && typeof record.engine === 'object'
      ? record.engine
      : record) as Record<string, unknown>
    const apiUrl =
      stringValue(source.apiUrl) || stringValue(source.baseUrl) || stringValue(source.url)
    if (!apiUrl) return { success: false, error: '部署配置缺少 apiUrl / baseUrl' }
    const type = normalizeType(source.type)
    const name = stringValue(source.name) || '自定义转写引擎'
    const config: AsrEngineConfig = {
      id: uniqueId(this.config, slugId(stringValue(source.id) || name)),
      name,
      type,
      enabled: true,
      apiUrl,
      apiKey: stringValue(source.apiKey) || stringValue(source.key) || undefined,
      model: stringValue(source.model) || undefined,
      fileField: stringValue(source.fileField) || undefined,
      modelField: stringValue(source.modelField) || undefined,
      responseTextField: stringValue(source.responseTextField) || undefined,
      extraFormFields:
        source.extraFormFields && typeof source.extraFormFields === 'object'
          ? (source.extraFormFields as Record<string, string>)
          : undefined,
      sortOrder: this.config.length,
      capabilities:
        source.capabilities && typeof source.capabilities === 'object'
          ? (source.capabilities as AsrEngineConfig['capabilities'])
          : undefined
    }
    return { success: true, config, detectedFormat: record.engine ? 'engine' : 'flat' }
  }

  exportEngine(engineId: string): string | null {
    const cfg = this.config.find((item) => item.id === engineId)
    if (!cfg) return null
    return JSON.stringify(cloneConfig(cfg), null, 2)
  }

  probeEngineUrl(apiUrl: string): {
    suggestedName: string
    suggestedType: 'siliconflow' | 'openai' | 'http'
    isOpenAICompatible: boolean
  } {
    const url = (apiUrl || '').toLowerCase()
    if (url.includes('siliconflow')) {
      return { suggestedName: '硅基流动・星辰 ASR', suggestedType: 'siliconflow', isOpenAICompatible: true }
    }
    if (url.includes('/v1/audio/transcriptions') || url.includes('openai')) {
      return { suggestedName: 'OpenAI 兼容转写', suggestedType: 'openai', isOpenAICompatible: true }
    }
    return { suggestedName: '自定义转写引擎', suggestedType: 'http', isOpenAICompatible: false }
  }
}

function mergeBuiltin(stored: AsrEngineConfig[]): AsrEngineConfig[] {
  const builtinStored = stored.find((item) => item.id === BUILTIN_ID)
  const builtin: AsrEngineConfig = {
    ...cloneConfig(BUILTIN_SILICONFLOW),
    ...(builtinStored ? cloneConfig(builtinStored) : {}),
    id: BUILTIN_ID,
    type: 'siliconflow',
    name: builtinStored?.name || BUILTIN_SILICONFLOW.name,
    enabled: builtinStored?.enabled ?? true,
    apiUrl: builtinStored?.apiUrl || BUILTIN_SILICONFLOW.apiUrl
  }
  const localStored = stored.find((item) => item.id === LOCAL_SHERPA_ID)
  const local: AsrEngineConfig = {
    ...localSherpaDefault(),
    ...(localStored ? cloneConfig(localStored) : {}),
    id: LOCAL_SHERPA_ID,
    type: 'local_sherpa',
    name: localStored?.name || localSherpaDefault().name
  }
  if (!local.localModelDir) local.localModelDir = detectLocalSherpaModelDir()
  const custom = stored
    .filter((item) => item.id !== BUILTIN_ID && item.id !== LOCAL_SHERPA_ID)
    .map((item) => ({ ...cloneConfig(item), type: normalizeType(item.type) }))
  return [builtin, local, ...custom]
}

function cloneConfig(config: AsrEngineConfig): AsrEngineConfig {
  return {
    ...config,
    capabilities: config.capabilities ? { ...config.capabilities } : undefined,
    extraFormFields: config.extraFormFields ? { ...config.extraFormFields } : undefined
  }
}

function normalizeType(value: unknown): AsrEngineConfig['type'] {
  return value === 'openai' ||
    value === 'http' ||
    value === 'local' ||
    value === 'local_sherpa' ||
    value === 'siliconflow'
    ? value
    : 'http'
}

function validateConfig(config: AsrEngineConfig): void {
  if (!config || typeof config !== 'object') throw new Error('引擎配置无效')
  if (!config.id || !/^[a-zA-Z0-9._-]+$/.test(config.id)) {
    throw new Error('引擎 id 只能包含字母、数字、点、下划线、短横线')
  }
  if (!config.name?.trim()) throw new Error('引擎名称不能为空')
  if (config.type === 'local_sherpa') {
    if (!config.localModelDir?.trim()) throw new Error('本地引擎需要填写模型目录')
    return
  }
  if (config.type !== 'local' && !config.apiUrl?.trim()) throw new Error('API 地址不能为空')
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function slugId(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'custom-asr'
}

function uniqueId(configs: AsrEngineConfig[], base: string): string {
  if (!configs.some((item) => item.id === base)) return base
  let index = 2
  while (configs.some((item) => item.id === `${base}-${index}`)) index++
  return `${base}-${index}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
