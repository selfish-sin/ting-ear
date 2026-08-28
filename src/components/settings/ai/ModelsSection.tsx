import { useState } from 'react'
import {
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Zap
} from 'lucide-react'
import type { AiEmbeddingEngine, AiEngine, AiProvider, AiSettings } from '../../../global'
import { embeddingEngineToSettings } from '../../../aiSettings'
import {
  EMBEDDING_MODEL_PRESETS,
  PROVIDER_PRESETS,
  detectProvider,
  looksLikeEmbeddingModel
} from '../../../aiProvider'
import { settingsBtnClass } from '../primitives'
import {
  cardClass,
  engineBaseName,
  engineDisplayName,
  engineModels,
  hostHint,
  maskKey,
  newEngineId,
  providerLabel,
  statusDot
} from './shared'
import type { AsyncState } from './shared'

interface Props {
  value: AiSettings
  onChange: (value: AiSettings) => void
}

export default function ModelsSection({ value, onChange }: Props) {
  const [showKeys, setShowKeys] = useState<Set<string>>(new Set())
  const [modelsMap, setModelsMap] = useState<Record<string, string[]>>({})
  const [modelsState, setModelsState] = useState<Record<string, AsyncState>>({})
  const [testState, setTestState] = useState<Record<string, AsyncState>>({})
  const [embedTest, setEmbedTest] = useState<AsyncState>({ status: 'idle' })
  const [embedModels, setEmbedModels] = useState<string[]>([])
  const [embedModelsState, setEmbedModelsState] = useState<AsyncState>({ status: 'idle' })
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
    const id = newEngineId('engine')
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
    const id = newEngineId('embed')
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

  const chatEngineName = engineBaseName(
    engines.find((e) => e.id === (value.taskAssignment?.chat || engines[0]?.id)) || engines[0]
  )
  const outlineEngineName = engineBaseName(
    engines.find((e) => e.id === (value.taskAssignment?.outline || engines[0]?.id)) || engines[0]
  )

  return (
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
  )
}
