import { useState } from 'react'
import {
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  Globe,
  GraduationCap,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
  Zap
} from 'lucide-react'
import type {
  AiEmbeddingEngine,
  AiEngine,
  AiMcpServerConfig,
  AiProvider,
  AiSettings
} from '../../global'
import { embeddingEngineToSettings } from '../../aiSettings'
import { SettingsSwitch, settingsBtnClass } from './primitives'
import {
  EMBEDDING_MODEL_PRESETS,
  PROVIDER_PRESETS,
  detectProvider,
  looksLikeEmbeddingModel
} from '../../aiProvider'

export type AiSettingsSection = 'models' | 'chat' | 'tools' | 'kb'

interface AiSettingsPanelProps {
  value: AiSettings
  onChange: (value: AiSettings) => void
  /** 设置壳按页切开；缺省=模型（兼容旧测试只渲引擎列表） */
  section?: AiSettingsSection
}

const cardClass =
  'rounded-xl border border-gray-200/80 bg-white/50 p-3 shadow-sm dark:border-gray-600/80 dark:bg-white/5'

type AsyncState = { status: 'idle' | 'loading' | 'ok' | 'fail'; error?: string }

let engineIdCounter = 0
function newEngineId(): string {
  return `engine-${Date.now()}-${++engineIdCounter}`
}

function engineModels(engine: AiEngine, fetched: string[]): string[] {
  const set = new Set<string>()
  if (engine.model) set.add(engine.model)
  if (engine.fallbackModel) set.add(engine.fallbackModel)
  for (const modelId of fetched) set.add(modelId)
  return [...set]
}

function providerLabel(engine: AiEngine): string {
  const id = engine.provider || detectProvider(engine.baseUrl)
  return PROVIDER_PRESETS.find((p) => p.provider === id)?.label || id || '自定义'
}

/** 引擎记忆名：有自定义名用自定义名，否则适配提供商标签 */
function engineBaseName(engine: AiEngine): string {
  if (engine.name) return engine.name
  const pid = engine.provider || detectProvider(engine.baseUrl)
  return pid && pid !== 'other' ? providerLabel(engine) : '自定义引擎'
}

/** 引擎显示名：记忆名 + 当前模型名（缺模型时只显示记忆名） */
function engineDisplayName(engine: AiEngine): string {
  const base = engineBaseName(engine)
  return engine.model ? `${base} · ${engine.model}` : base
}

function hostHint(url: string): string {
  const cleaned = (url || '').replace(/^["']|["']$/g, '').trim()
  if (!cleaned) return '未配置地址'
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
    return new URL(withProto).host
  } catch {
    return cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned
  }
}

function maskKey(key: string): string {
  const t = (key || '').trim()
  if (!t) return '未填 Key'
  if (t.length <= 8) return '已配置 ···'
  return `${t.slice(0, 3)}···${t.slice(-4)}`
}

export default function AiSettingsPanel({ value, onChange, section = 'models' }: AiSettingsPanelProps) {
  const [showKeys, setShowKeys] = useState<Set<string>>(new Set())
  const [modelsMap, setModelsMap] = useState<Record<string, string[]>>({})
  const [modelsState, setModelsState] = useState<Record<string, AsyncState>>({})
  const [testState, setTestState] = useState<Record<string, AsyncState>>({})
  const [nmemTest, setNmemTest] = useState<AsyncState>({ status: 'idle' })
  const [embedTest, setEmbedTest] = useState<AsyncState>({ status: 'idle' })
  const [embedModels, setEmbedModels] = useState<string[]>([])
  const [embedModelsState, setEmbedModelsState] = useState<AsyncState>({ status: 'idle' })
  const [mcpProbe, setMcpProbe] = useState<Record<string, AsyncState>>({})
  const [mcpListState, setMcpListState] = useState<AsyncState & { tools?: string[] }>({
    status: 'idle'
  })
  /** 当前展开编辑的引擎；null = 只显示缩略卡 */
  const [editingEngineId, setEditingEngineId] = useState<string | null>(null)
  /** 正在编辑的嵌入引擎 id；null = 只显示卡片 */
  const [editingEmbeddingId, setEditingEmbeddingId] = useState<string | null>(null)

  const engines = value.engines?.length ? value.engines : [{ id: 'default', name: '默认引擎', ...value.llm }]
  const editingEngine = engines.find((e) => e.id === editingEngineId) || null

  const updateEngines = (next: AiEngine[]) => {
    onChange({ ...value, engines: next, llm: next[0] || value.llm })
  }

  const updateEngine = (id: string, partial: Partial<AiEngine>) => {
    updateEngines(engines.map((e) => (e.id === id ? { ...e, ...partial } : e)))
  }

  const addEngine = () => {
    const id = newEngineId()
    updateEngines([
      ...engines,
      {
        id,
        name: '',
        baseUrl: '',
        apiKey: '',
        model: '',
        fallbackModel: '',
        temperature: 0.3,
        timeoutMs: 60000
      }
    ])
    setEditingEmbeddingId(null)
    setEditingEngineId(id)
  }

  const removeEngine = (id: string) => {
    if (engines.length <= 1) return
    const remaining = engines.filter((e) => e.id !== id)
    const taskAssignment = { ...value.taskAssignment }
    if (taskAssignment.chat === id) taskAssignment.chat = remaining[0].id
    if (taskAssignment.outline === id) taskAssignment.outline = remaining[0].id
    if (taskAssignment.aux === id) taskAssignment.aux = 'auto'
    onChange({ ...value, engines: remaining, llm: remaining[0], taskAssignment })
    if (editingEngineId === id) setEditingEngineId(null)
  }

  const updateTaskAssignment = (task: 'chat' | 'outline' | 'aux' | 'embedding', engineId: string) => {
    if (task === 'embedding') {
      const engines = value.embeddingEngines?.length
        ? value.embeddingEngines
        : [{ id: 'default-embed', name: '默认嵌入', ...value.embedding }]
      const active = engines.find((e) => e.id === engineId) || engines[0]
      onChange({
        ...value,
        embedding: embeddingEngineToSettings(active),
        taskAssignment: { ...value.taskAssignment, embedding: active.id }
      })
      return
    }
    onChange({ ...value, taskAssignment: { ...value.taskAssignment, [task]: engineId } })
  }

  const updateChat = (partial: Partial<AiSettings['chat']>) => {
    onChange({ ...value, chat: { ...value.chat, ...partial } })
  }

  const updateNmem = (partial: Partial<AiSettings['nmem']>) => {
    onChange({ ...value, nmem: { ...value.nmem, ...partial } })
  }

  const updateRetrieval = (partial: Partial<AiSettings['retrieval']>) => {
    onChange({ ...value, retrieval: { ...value.retrieval, ...partial } })
  }

  const embedEngines: AiEmbeddingEngine[] = value.embeddingEngines?.length
    ? value.embeddingEngines
    : [{ id: 'default-embed', name: '默认嵌入', ...value.embedding }]
  const editingEmbed = embedEngines.find((e) => e.id === editingEmbeddingId) || null
  const activeEmbedId = value.taskAssignment?.embedding || embedEngines[0]?.id

  const commitEmbedEngines = (next: AiEmbeddingEngine[], activeId = activeEmbedId) => {
    const active = next.find((e) => e.id === activeId) || next[0]
    onChange({
      ...value,
      embeddingEngines: next,
      embedding: active ? embeddingEngineToSettings(active) : value.embedding,
      taskAssignment: { ...value.taskAssignment, embedding: active?.id || '' }
    })
  }

  const updateEmbedEngine = (id: string, partial: Partial<AiEmbeddingEngine>) => {
    commitEmbedEngines(embedEngines.map((e) => (e.id === id ? { ...e, ...partial } : e)))
  }

  const addEmbedEngine = () => {
    const id = `embed-${Date.now()}-${++engineIdCounter}`
    commitEmbedEngines(
      [
        ...embedEngines,
        {
          id,
          name: '',
          baseUrl: '',
          apiKey: '',
          model: '',
          dimension: 0,
          batchSize: 32
        }
      ],
      activeEmbedId
    )
    setEditingEngineId(null)
    setEditingEmbeddingId(id)
  }

  const removeEmbedEngine = (id: string) => {
    if (embedEngines.length <= 1) return
    const remaining = embedEngines.filter((e) => e.id !== id)
    const nextActive = activeEmbedId === id ? remaining[0].id : activeEmbedId
    commitEmbedEngines(remaining, nextActive)
    if (editingEmbeddingId === id) setEditingEmbeddingId(null)
  }

  const updateMcp = (partial: Partial<AiSettings['mcp']>) => {
    onChange({
      ...value,
      mcp: {
        enabled: value.mcp?.enabled ?? false,
        servers: value.mcp?.servers ?? [],
        ...partial
      }
    })
  }

  const updateMcpServer = (id: string, partial: Partial<AiMcpServerConfig>) => {
    const servers = (value.mcp?.servers || []).map((s) =>
      s.id === id ? { ...s, ...partial } : s
    )
    updateMcp({ servers })
  }

  const updateAgent = (partial: Partial<AiSettings['agent']>) => {
    onChange({
      ...value,
      agent: {
        mode: value.agent?.mode || 'auto',
        maxToolRounds: value.agent?.maxToolRounds ?? 4,
        ...partial
      }
    })
  }

  const probeMcpServer = async (server: AiMcpServerConfig) => {
    setMcpProbe((prev) => ({ ...prev, [server.id]: { status: 'loading' } }))
    try {
      const result = await window.api?.aiMcpProbe?.(server)
      if (result?.ok) {
        setMcpProbe((prev) => ({
          ...prev,
          [server.id]: {
            status: 'ok',
            error: `可用 · ${result.toolCount} 个工具${result.tools?.length ? `：${result.tools.slice(0, 6).join(', ')}` : ''}`
          }
        }))
      } else {
        setMcpProbe((prev) => ({
          ...prev,
          [server.id]: { status: 'fail', error: result?.error || '探测失败' }
        }))
      }
    } catch (error) {
      setMcpProbe((prev) => ({
        ...prev,
        [server.id]: {
          status: 'fail',
          error: error instanceof Error ? error.message : String(error)
        }
      }))
    }
  }

  const listMcpTools = async () => {
    setMcpListState({ status: 'loading' })
    try {
      const result = await window.api?.aiMcpListTools?.()
      if (result?.success) {
        const count = result.tools?.length || 0
        const detail =
          result.message ||
          (count > 0
            ? `已加载 ${count} 个 MCP 工具`
            : '无可用 MCP 工具（检查总开关、各服务启用、command/URL）')
        // 0 工具但有错误信息 → 标红，避免「看起来成功其实全失败」
        if (count === 0 && (result.message || result.error)) {
          setMcpListState({ status: 'fail', error: detail })
        } else {
          setMcpListState({
            status: 'ok',
            tools: (result.tools || []).map((t) => t.exposedName),
            error: detail
          })
        }
      } else {
        setMcpListState({ status: 'fail', error: result?.error || '列出失败' })
      }
    } catch (error) {
      setMcpListState({
        status: 'fail',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const updateWebSearch = (partial: Partial<AiSettings['webSearch']>) => {
    onChange({
      ...value,
      webSearch: {
        ...value.webSearch,
        enabled: value.webSearch?.enabled ?? false,
        prompt: value.webSearch?.prompt || '',
        ...partial
      }
    })
  }

  const toggleKey = (id: string) => {
    setShowKeys((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const fetchModels = async (engine: AiEngine) => {
    setModelsState((prev) => ({ ...prev, [engine.id]: { status: 'loading' } }))
    try {
      const result = await window.api.aiListModels(engine)
      if (result.success && result.models) {
        setModelsMap((prev) => ({ ...prev, [engine.id]: result.models! }))
        setModelsState((prev) => ({ ...prev, [engine.id]: { status: 'ok' } }))
      } else {
        setModelsState((prev) => ({
          ...prev,
          [engine.id]: { status: 'fail', error: result.error || '获取失败' }
        }))
      }
    } catch (error) {
      setModelsState((prev) => ({
        ...prev,
        [engine.id]: { status: 'fail', error: error instanceof Error ? error.message : String(error) }
      }))
    }
  }

  const testConnection = async (engine: AiEngine) => {
    setTestState((prev) => ({ ...prev, [engine.id]: { status: 'loading' } }))
    try {
      const result = await window.api.aiTestModel(engine)
      if (result.success) {
        if (result.models) setModelsMap((prev) => ({ ...prev, [engine.id]: result.models! }))
        setTestState((prev) => ({ ...prev, [engine.id]: { status: 'ok' } }))
      } else {
        setTestState((prev) => ({
          ...prev,
          [engine.id]: { status: 'fail', error: result.error || '连接失败' }
        }))
      }
    } catch (error) {
      setTestState((prev) => ({
        ...prev,
        [engine.id]: { status: 'fail', error: error instanceof Error ? error.message : String(error) }
      }))
    }
  }

  const testNmem = async () => {
    setNmemTest({ status: 'loading' })
    try {
      const result = await window.api.aiNmemStatus(true)
      if (result.status === 'online') {
        setNmemTest({ status: 'ok' })
      } else {
        setNmemTest({ status: 'fail', error: result.error || '知识库离线' })
      }
    } catch (error) {
      setNmemTest({ status: 'fail', error: error instanceof Error ? error.message : String(error) })
    }
  }

  const testEmbedding = async (engine: AiEmbeddingEngine) => {
    setEmbedTest({ status: 'loading' })
    try {
      if (engine.local) {
        const result = await window.api.aiEmbedTest(engine)
        if (result.success) {
          setEmbedTest({
            status: 'ok',
            error: result.dimension ? `维度 ${result.dimension}` : undefined
          })
        } else {
          setEmbedTest({ status: 'fail', error: result.error || '连接失败' })
        }
        return
      }
      const config = {
        baseUrl: engine.baseUrl,
        apiKey: engine.apiKey,
        model: engine.model,
        fallbackModel: '',
        temperature: 0,
        timeoutMs: 30000
      }
      const result = await window.api.aiTestModel(config)
      if (result.success) {
        if (result.models) setEmbedModels(result.models)
        setEmbedTest({ status: 'ok' })
      } else {
        setEmbedTest({ status: 'fail', error: result.error || '连接失败' })
      }
    } catch (error) {
      setEmbedTest({ status: 'fail', error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** 本地模式：浏览选择 GGUF，并把模型标识设为文件名（不含量化后缀） */
  const pickLocalModel = async (engine: AiEmbeddingEngine) => {
    const files = await window.api.selectFile()
    if (!files || files.length === 0) return
    const filePath = files[0]
    const base = filePath.split(/[\\/]/).pop() || ''
    const modelName =
      base
        .replace(/\.gguf$/i, '')
        .replace(/[-_](?:q\d+[._]?\d*|[qf]\d+[._]?[a-z0-9_]*|fp16|f16|bf16|int8|int4|ggml)/i, '')
        .trim() || 'bge-m3'
    updateEmbedEngine(engine.id, { modelPath: filePath, model: modelName || engine.model })
  }

  const fetchEmbedModels = async (engine: AiEmbeddingEngine) => {
    setEmbedModelsState({ status: 'loading' })
    try {
      const config = {
        baseUrl: engine.baseUrl,
        apiKey: engine.apiKey,
        model: engine.model,
        fallbackModel: '',
        temperature: 0,
        timeoutMs: 30000
      }
      const result = await window.api.aiListModels(config)
      if (result.success && result.models) {
        setEmbedModels(result.models)
        setEmbedModelsState({ status: 'ok' })
      } else {
        setEmbedModelsState({ status: 'fail', error: result.error || '获取失败' })
      }
    } catch (error) {
      setEmbedModelsState({ status: 'fail', error: error instanceof Error ? error.message : String(error) })
    }
  }

  const statusDot = (state: AsyncState | undefined) => {
    if (!state || state.status === 'idle') return null
    if (state.status === 'loading') return <span className="text-xs text-gray-400">进行中…</span>
    if (state.status === 'ok') {
      return (
        <span className="text-xs text-green-600">
          {state.error ? `成功（${state.error}）` : '成功'}
        </span>
      )
    }
    return <span className="text-xs text-red-500">{state.error || '失败'}</span>
  }

  const chatEngineName =
    engineBaseName(engines.find((e) => e.id === (value.taskAssignment?.chat || engines[0]?.id)) || engines[0])
  const outlineEngineName =
    engineBaseName(engines.find((e) => e.id === (value.taskAssignment?.outline || engines[0]?.id)) || engines[0])

  const toolOn = (on: boolean) =>
    on
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
      : 'bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-500'

  const agentCard = (
        <div className={`${cardClass} space-y-2`} data-settings-anchor="agent">
          <div className="text-xs font-medium text-gray-800 dark:text-gray-100">工具调用模式</div>
          <p className="text-[10px] text-gray-400">
            auto：有可用工具时让模型自己选工具；tools：强制 agent；prefetch：旧行为（宿主先查再答）。
          </p>
          <div className="flex flex-wrap gap-2">
            {([
              ['auto', '自动 (推荐)'],
              ['tools', '强制工具'],
              ['prefetch', '预检索']
            ] as const).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => updateAgent({ mode })}
                className={`${settingsBtnClass} border ${
                  (value.agent?.mode || 'auto') === mode
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-gray-200 bg-white text-gray-600 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
            最大工具轮数
            <input
              type="number"
              min={1}
              max={8}
              value={value.agent?.maxToolRounds ?? 4}
              onChange={(e) =>
                updateAgent({ maxToolRounds: Math.min(8, Math.max(1, Number(e.target.value) || 4)) })
              }
              className="w-16 rounded border border-gray-200 px-2 py-1 dark:border-gray-600 dark:bg-gray-700"
            />
          </label>
        </div>
  )

  return (
    <div className="space-y-3">
      {/* ===== 模型 ===== */}
      {section === 'models' && (
      <section className="space-y-2.5" data-settings-anchor="ai-engines">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-100">AI 引擎</h3>
            <span className="truncate text-[11px] text-gray-400">
              {engines.length} 个 · 对话 {chatEngineName} · 大纲 {outlineEngineName}
            </span>
          </div>
          <button
            type="button"
            onClick={addEngine}
            className={`${settingsBtnClass} shrink-0 text-primary hover:bg-primary/10`}
          >
            <Plus className="h-3.5 w-3.5" />
            添加引擎
          </button>
        </div>

        <div className="space-y-2.5">
            {/* 缩略卡网格 */}
            {!editingEngine && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {engines.map((engine) => {
                  const tState = testState[engine.id]
                  const roles: string[] = []
                  if ((value.taskAssignment?.chat || engines[0]?.id) === engine.id) roles.push('对话')
                  if ((value.taskAssignment?.outline || engines[0]?.id) === engine.id) roles.push('大纲')
                  return (
                    <div key={engine.id} className={cardClass}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">
                            {engineDisplayName(engine)}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-gray-400">
                            {providerLabel(engine)} · {hostHint(engine.baseUrl)} · {maskKey(engine.apiKey)}
                          </div>
                          {roles.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {roles.map((r) => (
                                <span
                                  key={r}
                                  className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                                >
                                  {r}
                                </span>
                              ))}
                            </div>
                          )}
                          {tState && tState.status !== 'idle' && (
                            <div className="mt-1">{statusDot(tState)}</div>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingEmbeddingId(null)
                              setEditingEngineId(engine.id)
                            }}
                            className={`${settingsBtnClass} border border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                            title="编辑引擎"
                          >
                            <Pencil className="h-3 w-3" />
                            编辑
                          </button>
                          {engines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeEngine(engine.id)}
                              className="flex h-7 w-full items-center justify-center rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
                              title="删除引擎"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {/* 详情编辑：只展开当前一张，避免整页被表单撑满 */}
            {editingEngine && (
              <div className={`${cardClass} space-y-2.5 border-primary/30`}>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingEngineId(null)}
                    className={`${settingsBtnClass} text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700`}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    返回列表
                  </button>
                  <span className="truncate text-xs text-gray-400">编辑引擎</span>
                  {engines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeEngine(editingEngine.id)}
                      className="ml-auto flex h-7 w-7 items-center justify-center rounded text-gray-400 hover:bg-red-50 hover:text-red-500"
                      title="删除引擎"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  value={editingEngine.name}
                  onChange={(e) => updateEngine(editingEngine.id, { name: e.target.value })}
                  className="w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-xs font-medium text-gray-800 outline-none focus:border-primary dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
                  placeholder="引擎名称"
                />

                <select
                  value={editingEngine.provider || detectProvider(editingEngine.baseUrl)}
                  onChange={(e) => {
                    const preset = PROVIDER_PRESETS.find((p) => p.provider === e.target.value)
                    if (preset && preset.baseUrl) {
                      updateEngine(editingEngine.id, {
                        provider: preset.provider as AiProvider,
                        baseUrl: preset.baseUrl,
                        model: preset.defaultModel || editingEngine.model,
                        fallbackModel: preset.defaultFallback || editingEngine.fallbackModel
                      })
                    } else {
                      updateEngine(editingEngine.id, { provider: e.target.value as AiProvider })
                    }
                  }}
                  className="field-input"
                >
                  {PROVIDER_PRESETS.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label}
                    </option>
                  ))}
                </select>

                <input
                  type="text"
                  value={editingEngine.baseUrl}
                  onChange={(e) => updateEngine(editingEngine.id, { baseUrl: e.target.value })}
                  onBlur={(e) => {
                    let next = e.target.value
                      .replace(/^\uFEFF/, '')
                      .replace(/[\u200B-\u200D\uFEFF]/g, '')
                      .trim()
                    if (
                      (next.startsWith('"') && next.endsWith('"')) ||
                      (next.startsWith("'") && next.endsWith("'"))
                    ) {
                      next = next.slice(1, -1).trim()
                    }
                    next = next.replace(/\s+/g, '')
                    if (next !== editingEngine.baseUrl) {
                      updateEngine(editingEngine.id, { baseUrl: next })
                    }
                  }}
                  className="field-input"
                  placeholder="API 地址，如 https://api.deepseek.com/v1（不要带引号）"
                  spellCheck={false}
                  autoComplete="off"
                />
                {editingEngine.baseUrl?.trim() ? (
                  <p className="truncate text-[11px] text-gray-400 dark:text-gray-500">
                    实际请求：
                    {editingEngine.baseUrl.replace(/^["']|["']$/g, '').replace(/\/+$/, '')}
                    /chat/completions
                  </p>
                ) : (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">
                    请填写服务地址（不要加引号），否则对话会失败
                  </p>
                )}

                <div className="relative">
                  <input
                    type={showKeys.has(editingEngine.id) ? 'text' : 'password'}
                    value={editingEngine.apiKey}
                    onChange={(e) => updateEngine(editingEngine.id, { apiKey: e.target.value })}
                    className="field-input pr-8"
                    placeholder="API Key"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => toggleKey(editingEngine.id)}
                    className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                  >
                    {showKeys.has(editingEngine.id) ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                {(() => {
                  const models = engineModels(editingEngine, modelsMap[editingEngine.id] || [])
                  const mState = modelsState[editingEngine.id]
                  const tState = testState[editingEngine.id]
                  return (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void fetchModels(editingEngine)}
                          disabled={mState?.status === 'loading'}
                          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${mState?.status === 'loading' ? 'animate-spin' : ''}`}
                          />
                          获取模型
                        </button>

                        <label className="flex min-w-0 flex-1 items-center gap-1.5">
                          {/* 模型名支持任意手输，datalist 仅提供已获取的建议 */}
                          <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                            {PROVIDER_PRESETS.find((p) => p.provider === (editingEngine.provider || detectProvider(editingEngine.baseUrl)))?.label || '自定义'} 模型
                          </span>
                          <input
                            type="text"
                            list={`models-${editingEngine.id}`}
                            value={editingEngine.model}
                            onChange={(e) =>
                              updateEngine(editingEngine.id, { model: e.target.value })
                            }
                            placeholder={
                              PROVIDER_PRESETS.find((p) => p.provider === (editingEngine.provider || detectProvider(editingEngine.baseUrl)))?.defaultModel ||
                              '输入模型名'
                            }
                            className="field-input min-w-0 flex-1"
                            spellCheck={false}
                          />
                          <datalist id={`models-${editingEngine.id}`}>
                            {models.map((modelId) => (
                              <option key={modelId} value={modelId} />
                            ))}
                          </datalist>
                        </label>
                        <p className="w-full text-[10px] text-gray-400 dark:text-gray-500 -mt-1">
                          可直接输入任意模型名，不限于下拉列表
                        </p>

                        <button
                          type="button"
                          onClick={() => void testConnection(editingEngine)}
                          disabled={tState?.status === 'loading'}
                          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                        >
                          <Zap className="h-3 w-3" />
                          测试连接
                        </button>
                      </div>

                      {(mState?.status === 'fail' ||
                        tState?.status === 'fail' ||
                        mState?.status === 'ok' ||
                        tState?.status === 'ok') && (
                        <div className="flex items-center gap-3 text-xs">
                          {mState && mState.status !== 'idle' && (
                            <span className="text-gray-500">模型：{statusDot(mState)}</span>
                          )}
                          {tState && tState.status !== 'idle' && (
                            <span className="text-gray-500">连接：{statusDot(tState)}</span>
                          )}
                        </div>
                      )}
                    </>
                  )
                })()}

                <input
                  type="text"
                  value={editingEngine.fallbackModel}
                  onChange={(e) =>
                    updateEngine(editingEngine.id, { fallbackModel: e.target.value })
                  }
                  className="field-input"
                  placeholder="备用模型（可选）"
                />

                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-gray-500">温度</span>
                    <input
                      type="number"
                      min="0"
                      max="2"
                      step="0.1"
                      value={editingEngine.temperature}
                      onChange={(e) =>
                        updateEngine(editingEngine.id, { temperature: Number(e.target.value) })
                      }
                      className="field-input"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-gray-500">超时（秒）</span>
                    <input
                      type="number"
                      min="5"
                      max="600"
                      value={Math.round(editingEngine.timeoutMs / 1000)}
                      onChange={(e) =>
                        updateEngine(editingEngine.id, {
                          timeoutMs: Math.max(5000, Number(e.target.value) * 1000)
                        })
                      }
                      className="field-input"
                    />
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => setEditingEngineId(null)}
                  className="btn-primary w-full"
                >
                  完成编辑
                </button>
              </div>
            )}

            {/* 任务分配：始终紧凑一行 */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">AI 对话使用</span>
                <select
                  value={value.taskAssignment?.chat || engines[0]?.id}
                  onChange={(e) => updateTaskAssignment('chat', e.target.value)}
                  className="field-input"
                >
                  {engines.map((e) => (
                    <option key={e.id} value={e.id}>
                      {engineDisplayName(e)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">大纲生成使用</span>
                <select
                  value={value.taskAssignment?.outline || engines[0]?.id}
                  onChange={(e) => updateTaskAssignment('outline', e.target.value)}
                  className="field-input"
                >
                  {engines.map((e) => (
                    <option key={e.id} value={e.id}>
                      {engineDisplayName(e)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">辅助任务使用</span>
                <select
                  value={value.taskAssignment?.aux || 'auto'}
                  onChange={(e) => updateTaskAssignment('aux', e.target.value)}
                  className="field-input"
                >
                  <option value="auto">跟随对话引擎（自动）</option>
                  {engines.map((e) => (
                    <option key={e.id} value={e.id}>
                      {engineDisplayName(e)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="text-[10px] text-gray-400">
              辅助任务（推荐追问 / 对话标题精修）建议选免费或便宜档（如 glm-4-flash、deepseek-v4-flash），省 token 也够用。
            </p>

            {/* 嵌入模型：多台卡片 + 新增，ingest 用下面选中的那一台 */}
            <div data-settings-anchor="embedding" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-100">嵌入模型</h3>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-gray-400">
                    给书做本地向量检索。走 /embeddings。换模型或维度后，已建向量库必须重建。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addEmbedEngine}
                  className={`${settingsBtnClass} shrink-0 text-primary hover:bg-primary/10`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加嵌入
                </button>
              </div>

              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">
                  当前嵌入模型（知识库检索使用这一台）
                </span>
                <select
                  value={activeEmbedId}
                  onChange={(e) => updateTaskAssignment('embedding', e.target.value)}
                  className="field-input"
                >
                  {embedEngines.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.model ? `${e.name || '嵌入引擎'} · ${e.model}` : e.name || e.model || '未配置嵌入模型'}
                      {e.local ? '（本地 GGUF）' : ''}
                    </option>
                  ))}
                </select>
              </label>

              {!editingEmbed ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {embedEngines.map((engine) => {
                    const roles: string[] = []
                    if (engine.id === activeEmbedId) roles.push('当前')
                    return (
                      <div key={engine.id} className={cardClass}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">
                              {engine.model
                                ? `${engine.name || '嵌入引擎'} · ${engine.model}`
                                : engine.name || '未配置嵌入模型'}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-gray-500 dark:text-gray-400">
                              {engine.local
                                ? '本地模型 · 进程内 GGUF'
                                : `${PROVIDER_PRESETS.find(
                                    (p) => p.provider === (engine.provider || detectProvider(engine.baseUrl))
                                  )?.label || '自定义'} · ${hostHint(engine.baseUrl)}`}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-gray-400">
                              {engine.local
                                ? engine.modelPath || '未选择模型文件'
                                : maskKey(engine.apiKey)}
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {roles.map((r) => (
                                <span
                                  key={r}
                                  className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                                >
                                  {r}
                                </span>
                              ))}
                              <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 dark:bg-gray-700 dark:text-gray-300">
                                {engine.dimension > 0 ? `${engine.dimension} 维` : '默认维度'}
                              </span>
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingEngineId(null)
                                setEditingEmbeddingId(engine.id)
                              }}
                              className={`${settingsBtnClass} border border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                              title="编辑嵌入模型"
                            >
                              <Pencil className="h-3 w-3" />
                              编辑
                            </button>
                            {engine.id !== activeEmbedId && (
                              <button
                                type="button"
                                onClick={() => updateTaskAssignment('embedding', engine.id)}
                                className={`${settingsBtnClass} border border-gray-200 bg-gray-50 text-primary hover:bg-primary/10 dark:border-gray-600 dark:bg-gray-700`}
                                title="设为当前嵌入模型（知识库检索使用）"
                              >
                                <Check className="h-3 w-3" />
                                设为当前
                              </button>
                            )}
                            {embedEngines.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeEmbedEngine(engine.id)}
                                className="flex h-7 w-full items-center justify-center rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
                                title="删除嵌入模型"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : editingEmbed ? (
                <div className={`${cardClass} space-y-2.5 border-primary/30`}>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingEmbeddingId(null)}
                      className={`${settingsBtnClass} text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700`}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      返回列表
                    </button>
                    <span className="truncate text-xs text-gray-400">编辑嵌入模型</span>
                    {embedEngines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeEmbedEngine(editingEmbed.id)}
                        className="ml-auto flex h-7 w-7 items-center justify-center rounded text-gray-400 hover:bg-red-50 hover:text-red-500"
                        title="删除嵌入模型"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <input
                    type="text"
                    value={editingEmbed.name}
                    onChange={(e) => updateEmbedEngine(editingEmbed.id, { name: e.target.value })}
                    className="w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-xs font-medium text-gray-800 outline-none focus:border-primary dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
                    placeholder="名称（可选）"
                  />

                  <select
                    value={editingEmbed.local ? 'local' : 'remote'}
                    onChange={(e) =>
                      updateEmbedEngine(editingEmbed.id, { local: e.target.value === 'local' })
                    }
                    className="field-input"
                  >
                    <option value="remote">远程 API（OpenAI 兼容 /embeddings）</option>
                    <option value="local">本地模型（node-llama-cpp 加载 GGUF）</option>
                  </select>

                  {editingEmbed.local ? (
                    <>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editingEmbed.modelPath || ''}
                          onChange={(e) =>
                            updateEmbedEngine(editingEmbed.id, { modelPath: e.target.value })
                          }
                          className="field-input min-w-0 flex-1"
                          placeholder="GGUF 文件路径，如 D:/projects/ting-ear/data/models/bge-m3-q8_0.gguf"
                          spellCheck={false}
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() => void pickLocalModel(editingEmbed)}
                          className={`${settingsBtnClass} shrink-0 border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                        >
                          浏览…
                        </button>
                      </div>
                      <p className="text-[11px] text-gray-400 dark:text-gray-500">
                        进程内加载 GGUF 计算向量，不经过任何服务。首次加载约需十几秒，之后常驻内存。
                      </p>
                      {editingEmbed.model && (
                        <p className="text-[11px] text-gray-400">
                          模型标识：{editingEmbed.model}（用于向量库兼容校验，换模型后旧向量库需重建）
                        </p>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void testEmbedding(editingEmbed)}
                          disabled={embedTest.status === 'loading'}
                          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                        >
                          <Zap className="h-3 w-3" />
                          测试连接
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                  <select
                    value={editingEmbed.provider || detectProvider(editingEmbed.baseUrl)}
                    onChange={(e) => {
                      const preset = PROVIDER_PRESETS.find((p) => p.provider === e.target.value)
                      const embedPreset =
                        EMBEDDING_MODEL_PRESETS[(e.target.value || 'other') as AiProvider]
                      if (preset && preset.baseUrl) {
                        updateEmbedEngine(editingEmbed.id, {
                          provider: preset.provider,
                          baseUrl: preset.baseUrl,
                          model: embedPreset?.model || editingEmbed.model
                        })
                      } else {
                        updateEmbedEngine(editingEmbed.id, {
                          provider: e.target.value as AiProvider,
                          model: embedPreset?.model || editingEmbed.model
                        })
                      }
                    }}
                    className="field-input"
                  >
                    {PROVIDER_PRESETS.map((p) => (
                      <option key={p.provider} value={p.provider}>
                        {p.label}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={editingEmbed.baseUrl}
                    onChange={(e) => updateEmbedEngine(editingEmbed.id, { baseUrl: e.target.value })}
                    onBlur={(e) => {
                      let next = e.target.value
                        .replace(/^\uFEFF/, '')
                        .replace(/[\u200B-\u200D\uFEFF]/g, '')
                        .trim()
                      if (
                        (next.startsWith('"') && next.endsWith('"')) ||
                        (next.startsWith("'") && next.endsWith("'"))
                      ) {
                        next = next.slice(1, -1).trim()
                      }
                      next = next.replace(/\s+/g, '')
                      if (next !== editingEmbed.baseUrl) {
                        updateEmbedEngine(editingEmbed.id, { baseUrl: next })
                      }
                    }}
                    className="field-input"
                    placeholder="API 地址，如 https://api.openai.com/v1（不要带引号）"
                    spellCheck={false}
                    autoComplete="off"
                  />
                  {editingEmbed.baseUrl?.trim() ? (
                    <p className="truncate text-[11px] text-gray-400 dark:text-gray-500">
                      实际请求：
                      {editingEmbed.baseUrl.replace(/^["']|["']$/g, '').replace(/\/+$/, '')}
                      /embeddings
                    </p>
                  ) : (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      请填写嵌入服务地址。这是 /embeddings，不要填成只支持对话的地址。
                    </p>
                  )}

                  <div className="relative">
                    <input
                      type={showKeys.has(editingEmbed.id) ? 'text' : 'password'}
                      value={editingEmbed.apiKey}
                      onChange={(e) => updateEmbedEngine(editingEmbed.id, { apiKey: e.target.value })}
                      className="field-input pr-8"
                      placeholder="API Key"
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => toggleKey(editingEmbed.id)}
                      className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                    >
                      {showKeys.has(editingEmbed.id) ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchEmbedModels(editingEmbed)}
                      disabled={embedModelsState.status === 'loading'}
                      className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${embedModelsState.status === 'loading' ? 'animate-spin' : ''}`}
                      />
                      获取模型
                    </button>
                    <label className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">嵌入模型</span>
                      <input
                        type="text"
                        list={`embedding-models-${editingEmbed.id}`}
                        value={editingEmbed.model}
                        onChange={(e) => updateEmbedEngine(editingEmbed.id, { model: e.target.value })}
                        placeholder={
                          EMBEDDING_MODEL_PRESETS[
                            editingEmbed.provider || detectProvider(editingEmbed.baseUrl)
                          ]?.model || 'text-embedding-3-small'
                        }
                        className="field-input min-w-0 flex-1"
                        spellCheck={false}
                      />
                      <datalist id={`embedding-models-${editingEmbed.id}`}>
                        {(() => {
                          const provider =
                            editingEmbed.provider || detectProvider(editingEmbed.baseUrl)
                          const preset = EMBEDDING_MODEL_PRESETS[provider]?.suggestions || []
                          const fetched = embedModels
                          const embedFirst = fetched.filter(looksLikeEmbeddingModel)
                          const rest = fetched.filter((id) => !looksLikeEmbeddingModel(id))
                          const set = new Set<string>()
                          const out: string[] = []
                          for (const id of [editingEmbed.model, ...preset, ...embedFirst, ...rest]) {
                            if (id && !set.has(id)) {
                              set.add(id)
                              out.push(id)
                            }
                          }
                          return out.map((m) => <option key={m} value={m} />)
                        })()}
                      </datalist>
                    </label>
                    <button
                      type="button"
                      onClick={() => void testEmbedding(editingEmbed)}
                      disabled={embedTest.status === 'loading'}
                      className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                    >
                      <Zap className="h-3 w-3" />
                      测试连接
                    </button>
                  </div>
                  <p className="text-[10px] text-gray-400">
                    必须填嵌入模型名。对话模型（如 gpt-4o、glm-4）不能用来建向量库。
                  </p>
                  {editingEmbed.model && !looksLikeEmbeddingModel(editingEmbed.model) && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      「{editingEmbed.model}」看起来不像嵌入模型，向量化可能失败或得到垃圾分数。
                    </p>
                  )}
                    </>
                  )}

                  {(embedTest.status !== 'idle' || embedModelsState.status !== 'idle') && (
                    <div className="flex items-center gap-3 text-xs">
                      {embedModelsState.status !== 'idle' && (
                        <span className="text-gray-500">模型：{statusDot(embedModelsState)}</span>
                      )}
                      {embedTest.status !== 'idle' && (
                        <span className="text-gray-500">连接：{statusDot(embedTest)}</span>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-gray-500">向量维度（0=模型默认）</span>
                      <input
                        type="number"
                        min={0}
                        value={editingEmbed.dimension}
                        onChange={(e) =>
                          updateEmbedEngine(editingEmbed.id, {
                            dimension: Number(e.target.value) || 0
                          })
                        }
                        className="field-input"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-gray-500">批量条数</span>
                      <input
                        type="number"
                        min={1}
                        value={editingEmbed.batchSize}
                        onChange={(e) =>
                          updateEmbedEngine(editingEmbed.id, {
                            batchSize: Math.max(1, Number(e.target.value) || 32)
                          })
                        }
                        className="field-input"
                      />
                    </label>
                  </div>
                  <p className="text-[10px] text-gray-400">
                    改模型或维度后，知识库里已建的书要点「重建向量库」，否则检索分数不可信。没有温度和备用模型。
                  </p>

                  <button
                    type="button"
                    onClick={() => setEditingEmbeddingId(null)}
                    className="btn-primary w-full"
                  >
                    完成编辑
                  </button>
                </div>
              ) : null}
            </div>
          </div>
      </section>
      )}

      {/* ===== 工具服务：联网 / 论文 / MCP（知识库存知识库页） ===== */}
      {section === 'tools' && (
      <section className="space-y-3">
        {/* MCP 宿主 */}
        <div className={`${cardClass} space-y-2.5`} data-settings-anchor="mcp">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-gray-800 dark:text-gray-100">
                我的文献库 / 自定义服务（MCP 协议）
              </div>
              <p className="text-[10px] text-gray-400">
                可接 Zotero 等外部工具（自填 command/URL）。工具名形如 mcp_服务名_工具名，对话中可被模型调用。
              </p>
            </div>
            <SettingsSwitch
              on={value.mcp?.enabled ?? false}
              onChange={(v) => updateMcp({ enabled: v })}
              label="MCP 总开关"
            />
          </div>
          <details className="group rounded-lg border border-gray-100 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/40">
            <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
              服务配置
            </summary>
            <div className="space-y-2 px-2.5 pb-2.5 pt-1">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void listMcpTools()}
                  disabled={mcpListState.status === 'loading'}
                  className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                >
                  <RefreshCw className={`h-3 w-3 ${mcpListState.status === 'loading' ? 'animate-spin' : ''}`} />
                  列出已启用工具
                </button>
                {mcpListState.status === 'ok' && (
                  <span className="text-[10px] text-emerald-600">{mcpListState.error}</span>
                )}
                {mcpListState.status === 'fail' && (
                  <span className="text-[10px] text-red-500">{mcpListState.error}</span>
                )}
              </div>
              {(value.mcp?.servers || []).map((server) => (
                <div
                  key={server.id}
                  className="space-y-2 rounded-lg border border-gray-100 bg-gray-50 p-2.5 dark:border-gray-700 dark:bg-gray-900/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-800 dark:text-gray-100">
                        {server.name || server.id}
                      </div>
                      {server.description ? (
                        <p className="text-[10px] text-gray-400">{server.description}</p>
                      ) : null}
                    </div>
                    <label className="flex shrink-0 items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={server.enabled}
                        onChange={(e) => updateMcpServer(server.id, { enabled: e.target.checked })}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      启用
                    </label>
                  </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-[10px] text-gray-500">
                  传输
                  <select
                    value={server.transport}
                    onChange={(e) =>
                      updateMcpServer(server.id, {
                        transport: e.target.value === 'http' ? 'http' : 'stdio'
                      })
                    }
                    className="field-input mt-0.5"
                  >
                    <option value="stdio">stdio（本地进程）</option>
                    <option value="http">HTTP JSON-RPC</option>
                  </select>
                </label>
                {server.transport === 'stdio' ? (
                  <>
                    <label className="text-[10px] text-gray-500">
                      command
                      <input
                        type="text"
                        value={server.command || ''}
                        onChange={(e) => updateMcpServer(server.id, { command: e.target.value })}
                        placeholder="uvx / npx / python"
                        className="field-input mt-0.5"
                        spellCheck={false}
                      />
                    </label>
                    <label className="text-[10px] text-gray-500 sm:col-span-2">
                      args（空格分隔）
                      <input
                        type="text"
                        value={(server.args || []).join(' ')}
                        onChange={(e) =>
                          updateMcpServer(server.id, {
                            args: e.target.value.trim() ? e.target.value.trim().split(/\s+/) : []
                          })
                        }
                        placeholder="如：some-mcp-server"
                        className="field-input mt-0.5"
                        spellCheck={false}
                      />
                    </label>
                  </>
                ) : (
                  <label className="text-[10px] text-gray-500 sm:col-span-2">
                    URL
                    <input
                      type="text"
                      value={server.url || ''}
                      onChange={(e) => updateMcpServer(server.id, { url: e.target.value })}
                      placeholder="http://127.0.0.1:3000/mcp"
                      className="field-input mt-0.5"
                      spellCheck={false}
                    />
                  </label>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void probeMcpServer(server)}
                  disabled={mcpProbe[server.id]?.status === 'loading'}
                  className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                >
                  <Zap className="h-3 w-3" />
                  测试连通
                </button>
                {mcpProbe[server.id]?.status === 'ok' && (
                  <span className="text-[10px] text-emerald-600">{mcpProbe[server.id]?.error}</span>
                )}
                {mcpProbe[server.id]?.status === 'fail' && (
                  <span className="text-[10px] text-red-500">{mcpProbe[server.id]?.error}</span>
                )}
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              const id = `mcp-${Date.now().toString(36)}`
              updateMcp({
                servers: [
                  ...(value.mcp?.servers || []),
                  {
                    id,
                    name: '自定义 MCP',
                    enabled: false,
                    transport: 'stdio',
                    command: '',
                    args: [],
                    env: {},
                    timeoutMs: 30000,
                    description: ''
                  }
                ]
              })
            }}
            className={`${settingsBtnClass} border border-dashed border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300`}
          >
            <Plus className="h-3 w-3" />
            添加 MCP 服务
          </button>
            </div>
          </details>
        </div>

      {/* 外部信息源：网页 / 论文 两条意图入口；MCP（自定义服务）在上方 */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold text-gray-700 dark:text-gray-200">外部信息源</h4>
          <span className="truncate text-[10px] text-gray-400">
            {value.webSearch?.enabled ? '网页开' : '网页关'} ·{' '}
            {value.webSearch?.academicEnabled || value.webSearch?.sciverseEnabled ? '论文开' : '论文关'}
          </span>
        </div>
        <p className="text-[10px] leading-5 text-gray-400">
          开关即用；渠道、条数与 Key 收进各条目的展开区，平时不用看。
        </p>

        {/* 网页（外部搜索） */}
        <div className={`${cardClass} space-y-2`} data-settings-anchor="web">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Globe className="h-4 w-4 shrink-0 text-sky-600" />
              <div className="min-w-0">
                <span className="text-xs font-medium text-gray-800 dark:text-gray-100">
                  网页（外部搜索）
                </span>
                <p className="mt-0.5 truncate text-[10px] text-gray-400">
                  {value.webSearch?.enabled ? '已启用' : '已关闭'}
                  {value.webSearch?.enabled && value.webSearch?.backend && value.webSearch.backend !== 'auto'
                    ? ` · ${value.webSearch.backend}`
                    : ''}
                </p>
              </div>
            </div>
            <SettingsSwitch
              on={value.webSearch?.enabled ?? false}
              onChange={(v) => updateWebSearch({ enabled: v })}
              label="网页搜索开关"
            />
          </div>

          <details className="group rounded-lg border border-gray-100 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/40">
            <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
              渠道与 Key 配置
            </summary>
            <div className="space-y-2 px-2.5 pb-2.5 pt-1">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-gray-500">搜索渠道</span>
                  <select
                    value={value.webSearch?.backend || 'auto'}
                    onChange={(e) =>
                      updateWebSearch({
                        backend: e.target.value as NonNullable<AiSettings['webSearch']['backend']>
                      })
                    }
                    className="field-input"
                  >
                    <option value="auto">自动（推荐：Ollama → 智谱 → DDG）</option>
                    <option value="ollama">Ollama（需 Key）</option>
                    <option value="zhipu">智谱（需 Key）</option>
                    <option value="ddg">DuckDuckGo（免费无 Key）</option>
                    <option value="none">关闭真实搜索</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-gray-500">每次条数（1～10）</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={value.webSearch?.maxResults ?? 5}
                    onChange={(e) =>
                      updateWebSearch({
                        maxResults: Math.min(10, Math.max(1, Number(e.target.value) || 5))
                      })
                    }
                    className="field-input"
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-gray-600 dark:text-gray-300">
                  Ollama（ollama.com/settings/keys 申请）
                </span>
                <div className="relative">
                  <input
                    type={showKeys.has('ollama-ws') ? 'text' : 'password'}
                    autoComplete="off"
                    value={value.webSearch?.ollamaApiKey || ''}
                    onChange={(e) => updateWebSearch({ ollamaApiKey: e.target.value })}
                    placeholder="Ollama API Key"
                    className="field-input pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => toggleKey('ollama-ws')}
                    className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                  >
                    {showKeys.has('ollama-ws') ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <input
                  type="text"
                  value={value.webSearch?.ollamaBaseUrl || 'https://ollama.com'}
                  onChange={(e) => updateWebSearch({ ollamaBaseUrl: e.target.value })}
                  placeholder="https://ollama.com"
                  className="field-input"
                  spellCheck={false}
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-gray-600 dark:text-gray-300">
                  智谱（不填时回退「引擎列表」里智谱引擎的 Key）
                </span>
                <div className="relative">
                  <input
                    type={showKeys.has('zhipu-ws') ? 'text' : 'password'}
                    autoComplete="off"
                    value={value.webSearch?.zhipuApiKey || ''}
                    onChange={(e) => updateWebSearch({ zhipuApiKey: e.target.value })}
                    placeholder="智谱 API Key（可选，专用搜索）"
                    className="field-input pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => toggleKey('zhipu-ws')}
                    className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                  >
                    {showKeys.has('zhipu-ws') ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <input
                  type="text"
                  value={value.webSearch?.zhipuBaseUrl || 'https://open.bigmodel.cn/api/paas/v4'}
                  onChange={(e) => updateWebSearch({ zhipuBaseUrl: e.target.value })}
                  placeholder="https://open.bigmodel.cn/api/paas/v4"
                  className="field-input"
                  spellCheck={false}
                />
              </div>

              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">联网提示词</span>
                <textarea
                  rows={2}
                  value={value.webSearch?.prompt || ''}
                  onChange={(e) => updateWebSearch({ prompt: e.target.value })}
                  className="field-input resize-y leading-6"
                />
              </label>
            </div>
          </details>
          <p className="text-[10px] leading-5 text-gray-400">
            开启后每轮对话前宿主自动预取（搜索词由你的问题自动提炼，聚焦主题）。提示词只影响回答时的引用风格，不改变搜索词本身；闲聊可关闭本开关。
          </p>
        </div>

        {/* 论文（学术检索） */}
        <div className={`${cardClass} space-y-2`} data-settings-anchor="academic">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <GraduationCap className="h-4 w-4 shrink-0 text-amber-600" />
              <div className="min-w-0">
                <span className="text-xs font-medium text-gray-800 dark:text-gray-100">
                  论文（学术检索）
                </span>
                <p className="mt-0.5 truncate text-[10px] text-gray-400">
                  {value.webSearch?.academicEnabled || value.webSearch?.sciverseEnabled
                    ? '已启用'
                    : '已关闭'}
                </p>
              </div>
            </div>
            <SettingsSwitch
              on={Boolean(
                value.webSearch?.academicEnabled || value.webSearch?.sciverseEnabled
              )}
              onChange={(next) =>
                updateWebSearch({
                  academicEnabled: next,
                  sciverseEnabled: next
                    ? Boolean(value.webSearch?.sciverseApiKey?.trim()) ||
                      Boolean(value.webSearch?.sciverseEnabled)
                    : false
                })
              }
              label="论文检索开关"
            />
          </div>

          <details className="group rounded-lg border border-gray-100 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/40">
            <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
              论文来源与 Token 配置
            </summary>
            <div className="space-y-2 px-2.5 pb-2.5 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-gray-600 dark:text-gray-300">
                  免费论文库（Semantic Scholar，无需 Key）
                </span>
                <label className="flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={value.webSearch?.academicEnabled ?? false}
                    onChange={(e) => updateWebSearch({ academicEnabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  启用
                </label>
              </div>
              <div className="relative">
                <input
                  type={showKeys.has('s2-key') ? 'text' : 'password'}
                  autoComplete="off"
                  value={value.webSearch?.semanticScholarApiKey || ''}
                  onChange={(e) => updateWebSearch({ semanticScholarApiKey: e.target.value })}
                  placeholder="可选 API Key（提高配额，semanticscholar.org/product/api）"
                  className="field-input pr-8"
                />
                <button
                  type="button"
                  onClick={() => toggleKey('s2-key')}
                  className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                >
                  {showKeys.has('s2-key') ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div className="space-y-1.5 border-t border-gray-100 pt-2 dark:border-gray-700">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-gray-600 dark:text-gray-300">
                    第二来源（SciVerse，需 Token）
                  </span>
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={value.webSearch?.sciverseEnabled ?? false}
                      onChange={(e) => updateWebSearch({ sciverseEnabled: e.target.checked })}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    启用
                  </label>
                </div>
                <div className="relative">
                  <input
                    type={showKeys.has('sciverse-key') ? 'text' : 'password'}
                    autoComplete="off"
                    value={value.webSearch?.sciverseApiKey || ''}
                    onChange={(e) => updateWebSearch({ sciverseApiKey: e.target.value })}
                    placeholder="Token（sci_…，sciverse.space 控制台申请）"
                    className="field-input pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => toggleKey('sciverse-key')}
                    className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center text-gray-400"
                  >
                    {showKeys.has('sciverse-key') ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <input
                  type="text"
                  value={value.webSearch?.sciverseBaseUrl || 'https://api.sciverse.space'}
                  onChange={(e) => updateWebSearch({ sciverseBaseUrl: e.target.value })}
                  placeholder="https://api.sciverse.space"
                  className="field-input"
                  spellCheck={false}
                />
                {value.webSearch?.sciverseEnabled && !value.webSearch?.sciverseApiKey?.trim() && (
                  <p className="text-[10px] text-amber-600">
                    已启用但未填 Token，检索不会调用第二来源
                  </p>
                )}
              </div>
            </div>
          </details>
        </div>
      </div>
      </section>
      )}

      {/* ===== 对话参数 ===== */}
      {section === 'chat' && (
      <section className="space-y-3">
        {agentCard}

        <div className={`${cardClass} space-y-2.5`} data-settings-anchor="retrieval-params">
          <span className="text-xs font-medium text-gray-700 dark:text-gray-200">检索与引用参数</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="block">
              <span className="mb-1 block text-[11px] text-gray-500">本轮引用条数 topK</span>
              <input
                type="number"
                min={1}
                max={20}
                value={value.retrieval.topK}
                onChange={(e) =>
                  updateRetrieval({
                    topK: Math.min(20, Math.max(1, Number(e.target.value) || 1))
                  })
                }
                className="field-input"
              />
              <span className="mt-0.5 block text-[10px] text-gray-400">默认 6</span>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-gray-500">证据字符上限</span>
              <input
                type="number"
                min={1000}
                max={50000}
                step={1000}
                value={value.retrieval.maxContextChars}
                onChange={(e) =>
                  updateRetrieval({
                    maxContextChars: Math.min(
                      50000,
                      Math.max(1000, Number(e.target.value) || 1000)
                    )
                  })
                }
                className="field-input"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-gray-500">本章注入上限</span>
              <input
                type="number"
                min={1000}
                max={200000}
                step={1000}
                value={value.chat.fullTextMaxChars ?? 15000}
                onChange={(e) =>
                  updateChat({
                    fullTextMaxChars: Math.max(
                      1000,
                      Math.min(200000, Number(e.target.value) || 15000)
                    )
                  })
                }
                className="field-input"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-gray-500">保留历史条数</span>
              <input
                type="number"
                min={2}
                max={100}
                step={2}
                value={value.chat.maxHistoryMessages}
                onChange={(e) =>
                  updateChat({ maxHistoryMessages: Math.max(2, Number(e.target.value) || 2) })
                }
                className="field-input"
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-gray-700 dark:text-gray-200">
                对话标题自动精修
              </span>
              <p className="text-[10px] text-gray-400">
                新对话时用「辅助任务」引擎把首问加工成更凝练的标题（规则标题即时兜底，精修失败不影响）。
              </p>
            </div>
            <SettingsSwitch
              on={value.chat.titlePolish ?? false}
              onChange={(v) => updateChat({ titlePolish: v })}
              label="标题精修"
            />
          </div>
        </div>

        <div className={`${cardClass} space-y-3`} data-settings-anchor="prompts">
          <span className="text-xs font-medium text-gray-700 dark:text-gray-200">提示词</span>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-gray-500">系统提示词</span>
            <textarea
              rows={3}
              value={value.chat.systemPrompt}
              onChange={(e) => updateChat({ systemPrompt: e.target.value })}
              className="field-input resize-y leading-6"
            />
          </label>
          {(
            [
              ['evidencePrompt', '书内证据提示词'],
              ['readerContextPrompt', '阅读上下文提示词'],
              ['selectionPrompt', '选区引用提示词'],
              ['fullTextInjectPrompt', '本章注入提示词']
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="block">
              <span className="mb-1 block text-[11px] font-medium text-gray-500">{label}</span>
              <textarea
                rows={2}
                value={value.chat[key]}
                onChange={(e) => updateChat({ [key]: e.target.value })}
                className="field-input resize-y leading-6"
              />
            </label>
          ))}
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-gray-500">大纲生成提示词（{`{N}`} = 目标字数，运行时自动替换）</span>
            <textarea
              rows={5}
              value={value.chat.outlineSystemPrompt}
              onChange={(e) => updateChat({ outlineSystemPrompt: e.target.value })}
              className="field-input resize-y font-mono text-[11px] leading-5"
            />
          </label>
          {/* 字数路由表：按章节字符数分档决定目标字数 */}
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-gray-500">
              简述字数路由（章字符数 ≤ 阈值 → 目标字数；0 = 不生成）
            </span>
            <div className="space-y-1">
              {value.chat.outlineLengthTiers.map((tier, idx) => {
                const isLast = idx === value.chat.outlineLengthTiers.length - 1
                return (
                  <div key={idx} className="flex items-center gap-1.5">
                    <span className="shrink-0 text-[10px] text-gray-400">≤</span>
                    <input
                      type="text"
                      value={isLast ? '∞' : String(tier.maxChars)}
                      disabled={isLast}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (!Number.isFinite(n) || n <= 0) return
                        const tiers = value.chat.outlineLengthTiers.map((t, i) =>
                          i === idx ? { ...t, maxChars: n } : t
                        )
                        updateChat({ outlineLengthTiers: tiers })
                      }}
                      className={`field-input w-20 px-1.5 py-0.5 text-[11px] ${isLast ? 'opacity-50' : ''}`}
                    />
                    <span className="shrink-0 text-[10px] text-gray-400">字 →</span>
                    <input
                      type="number"
                      min={0}
                      value={tier.targetWords}
                      onChange={(e) => {
                        const n = Math.max(0, Math.floor(Number(e.target.value) || 0))
                        const tiers = value.chat.outlineLengthTiers.map((t, i) =>
                          i === idx ? { ...t, targetWords: n } : t
                        )
                        updateChat({ outlineLengthTiers: tiers })
                      }}
                      className="field-input w-20 px-1.5 py-0.5 text-[11px]"
                    />
                    <span className="shrink-0 text-[10px] text-gray-400">字简述</span>
                    {!isLast && (
                      <button
                        type="button"
                        className="icon-btn h-5 w-5 shrink-0 text-gray-400 hover:text-red-500"
                        title="删除此档"
                        onClick={() => {
                          const tiers = value.chat.outlineLengthTiers.filter((_, i) => i !== idx)
                          updateChat({ outlineLengthTiers: tiers })
                        }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            <button
              type="button"
              className="text-[10px] text-primary hover:underline"
              onClick={() => {
                const tiers = [...value.chat.outlineLengthTiers]
                const last = tiers.pop()!
                tiers.push({ maxChars: Math.floor(last.maxChars / 2) || 10000, targetWords: 300 })
                tiers.push(last)
                updateChat({ outlineLengthTiers: tiers })
              }}
            >
              + 添加档位
            </button>
          </div>
        </div>

        <details className={`${cardClass}`} data-settings-anchor="routing">
          <summary className="cursor-pointer select-none text-xs font-medium text-gray-700 dark:text-gray-200">
            问题分类正则（一般不用改）
          </summary>
          <div className="mt-3 space-y-3">
            {(
              [
                ['greetingPatterns', '问候语路由正则'],
                ['chapterPatterns', '当前章路由正则'],
                ['bookWidePatterns', '全书路由正则']
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">{label}</span>
                <textarea
                  rows={2}
                  value={value.chat[key].join('\n')}
                  onChange={(e) =>
                    updateChat({
                      [key]: e.target.value
                        .split(/\r?\n/)
                        .map((p) => p.trim())
                        .filter(Boolean)
                    })
                  }
                  className="field-input resize-y font-mono leading-6"
                />
              </label>
            ))}
          </div>
        </details>
      </section>
      )}

      {/* ===== 知识库配置：钥匙和仓库在同一页 ===== */}
      {section === 'kb' && (
      <section className="space-y-3">
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          <span className={`rounded-md px-2 py-1 text-center text-[10px] font-medium ${toolOn(value.retrieval.enabled)}`}>
            书内检索 {value.retrieval.enabled ? '开' : '关'}
          </span>
          <span className={`rounded-md px-2 py-1 text-center text-[10px] font-medium ${toolOn(value.nmem.enabled)}`}>
            NMEM {value.nmem.enabled ? '开' : '关'}
          </span>
          <span className={`rounded-md px-2 py-1 text-center text-[10px] font-medium ${toolOn(Boolean(value.embedding.baseUrl))}`}>
            本地向量 {value.embedding.baseUrl ? '已配' : '未配'}
          </span>
        </div>

        <div className={cardClass} data-settings-anchor="kb-retrieval">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-gray-800 dark:text-gray-100">书内检索总开关</div>
              <div className="text-[10px] text-gray-400">关闭后对话不再查知识库（仍可用本章正文）</div>
            </div>
            <SettingsSwitch
              on={value.retrieval.enabled}
              onChange={(v) => updateRetrieval({ enabled: v })}
              label="书内检索总开关"
            />
          </div>
        </div>

        <div className={`${cardClass} space-y-2.5`} data-settings-anchor="nmem">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-xs font-medium text-gray-700 dark:text-gray-200">
                NMEM 外部知识库
              </span>
              <span className="shrink-0 text-[10px] text-gray-400">{hostHint(value.nmem.baseUrl)}</span>
            </div>
            <SettingsSwitch
              on={value.nmem.enabled}
              onChange={(v) => updateNmem({ enabled: v })}
              label="NMEM 开关"
            />
          </div>
          <input
            type="url"
            value={value.nmem.baseUrl}
            onChange={(e) => updateNmem({ baseUrl: e.target.value })}
            className="field-input"
            placeholder="http://127.0.0.1:14242"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void testNmem()}
              disabled={nmemTest.status === 'loading'}
              className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
            >
              <Zap className="h-3 w-3" />
              测试连接
            </button>
            {statusDot(nmemTest)}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ['healthTimeoutMs', '连接超时'],
                ['searchTimeoutMs', '检索超时'],
                ['ingestTimeoutMs', '导入超时'],
                ['statusCacheMs', '状态缓存']
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="block">
                <span className="mb-1 block text-[11px] font-medium text-gray-500">
                  {label}（秒）
                </span>
                <input
                  type="number"
                  min="1"
                  max="600"
                  value={Math.round(value.nmem[key] / 1000)}
                  onChange={(e) =>
                    updateNmem({ [key]: Math.max(1000, Number(e.target.value) * 1000) })
                  }
                  className="field-input"
                />
              </label>
            ))}
          </div>
        </div>

        <p className="text-[11px] text-gray-400">
          嵌入模型在「模型」页配置
          {value.embedding.model ? `（当前 ${value.embedding.model}）` : '（尚未配置）'}
          。换模型后请在下方重建向量库。
        </p>
      </section>
      )}
    </div>
  )
}
