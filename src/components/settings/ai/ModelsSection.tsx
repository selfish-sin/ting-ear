import { useRef, useState } from 'react'
import {
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronLeft,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Zap
} from 'lucide-react'
import AnchoredDropdown, { type DropdownAnchor } from '../../ui/AnchoredDropdown'
import type {
  AiCoverEngine,
  AiEmbeddingEngine,
  AiEngine,
  AiProvider,
  AiSettings,
  AiThinkingProbeResult
} from '../../../global'
import { AI_DEFAULTS, embeddingEngineToSettings, resolveCoverEngine } from '../../../aiSettings'
import {
  COVER_PROVIDERS,
  COVER_PROVIDER_IDS,
  COVER_TEXT_MODES,
  COVER_TITLE_LAYOUTS,
  coverProviderMeta,
  describeCoverReadiness,
  type CoverProviderId
} from '../../../coverProviders'
import {
  COVER_ART_DIRECTIONS,
  normalizeCoverArtDirection
} from '../../../coverArtDirections'
import {
  COVER_FINISHES,
  COVER_TITLE_STYLES,
  normalizeCoverFinish,
  normalizeCoverTitleStyle
} from '../../../coverRenderStyles'
import {
  generateAiCoverDataUrl,
  generateGenerativeCoverDataUrl,
  generateNativeCoverDataUrl
} from '../../../utils/coverGenerator'
import {
  EMBEDDING_MODEL_PRESETS,
  PROVIDER_PRESETS,
  detectProvider,
  looksLikeEmbeddingModel
} from '../../../aiProvider'
import { settingsBtnClass, settingsFieldBtnClass } from '../primitives'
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

/** 「检测思考」结果的配色：能用=绿，需要人工处理=琥珀，失败=红 */
function thinkingTone(result: AiThinkingProbeResult): string {
  if (!result.ok || result.kind === 'error') return 'text-red-500'
  if (result.kind === 'off-ok' || result.kind === 'not-thinking') {
    return 'text-emerald-600 dark:text-emerald-400'
  }
  return 'text-amber-600 dark:text-amber-400'
}

interface ModelComboInputProps {
  value: string
  onChange: (value: string) => void
  suggestions: string[]
  placeholder: string
}

/**
 * 模型名组合输入：手输 + 可滚动候选面板。
 * 不用原生 datalist：弹层由浏览器自绘，不跟随窗口、条目多时无法滚动且只展示有限条；
 * 这里复用 portal 面板 AnchoredDropdown（自带 max-h-72 + overflow-y-auto）。
 */
function ModelComboInput({ value, onChange, suggestions, placeholder }: ModelComboInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [anchor, setAnchor] = useState<DropdownAnchor | null>(null)
  const [open, setOpen] = useState(false)

  const togglePanel = () => {
    const rect = inputRef.current?.getBoundingClientRect()
    if (!rect || open) {
      setOpen(false)
      return
    }
    setAnchor({ top: rect.bottom, left: rect.left, width: rect.width })
    setOpen(true)
  }

  return (
    <>
      {/* 下拉箭头放在输入框内，避免与 38px 的 field-input 混排出三种高度 */}
      <div className="relative min-w-0 flex-1">
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
          }}
          placeholder={placeholder}
          className="field-input pr-8"
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="button"
          onClick={togglePanel}
          title="选择已获取的模型"
          className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-muted dark:hover:bg-surface/10"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <AnchoredDropdown open={open} anchor={anchor} onClose={() => setOpen(false)} minWidth={260}>
        {suggestions.length === 0 ? (
          <p className="px-3 py-2 text-xs text-fg-subtle">还没有候选模型，先点「获取模型」</p>
        ) : (
          suggestions.map((modelId) => (
            <button
              key={modelId}
              type="button"
              onClick={() => {
                onChange(modelId)
                setOpen(false)
              }}
              className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-surface-muted dark:hover:bg-surface/10 ${
                modelId === value ? 'text-primary' : 'text-fg'
              }`}
            >
              <span className="truncate font-mono">{modelId}</span>
              {modelId === value && <Check className="h-3 w-3 shrink-0" />}
            </button>
          ))
        )}
      </AnchoredDropdown>
    </>
  )
}

export default function ModelsSection({ value, onChange }: Props) {
  const [showKeys, setShowKeys] = useState<Set<string>>(new Set())
  const [modelsMap, setModelsMap] = useState<Record<string, string[]>>({})
  const [modelsState, setModelsState] = useState<Record<string, AsyncState>>({})
  const [testState, setTestState] = useState<Record<string, AsyncState>>({})
  /** 「检测思考」结果：按引擎 id 缓存（点一次探一次，含 is-thinking / 禁用参数是否生效） */
  const [thinkingState, setThinkingState] = useState<Record<string, AiThinkingProbeResult>>({})
  /** 正在检测的引擎 id（null = 没有在跑） */
  const [thinkingBusy, setThinkingBusy] = useState<string | null>(null)
  const [embedTest, setEmbedTest] = useState<AsyncState>({ status: 'idle' })
  const [embedModels, setEmbedModels] = useState<string[]>([])
  const [embedModelsState, setEmbedModelsState] = useState<AsyncState>({ status: 'idle' })
  /** 当前展开编辑的引擎；null = 只显示缩略卡 */
  const [editingEngineId, setEditingEngineId] = useState<string | null>(null)
  /** 正在编辑的嵌入引擎 id；null = 只显示卡片 */
  const [editingEmbeddingId, setEditingEmbeddingId] = useState<string | null>(null)
  /** 封面插画：当前展开编辑的生图引擎 id；null = 显示卡片列表 */
  const [editingCoverId, setEditingCoverId] = useState<string | null>(null)
  /** 封面插画：Key 明文显示、测试生成状态与预览图 */
  const [showCoverKey, setShowCoverKey] = useState(false)
  const [coverTest, setCoverTest] = useState<AsyncState>({ status: 'idle' })
  const [coverPreview, setCoverPreview] = useState<string | null>(null)

  // ── 封面插画：多张生图引擎卡 + 一张默认卡（与对话/嵌入引擎同一形态）──
  const coverEngines: AiCoverEngine[] = value.coverEngines?.length
    ? value.coverEngines
    : AI_DEFAULTS.coverEngines
  const editingCover = coverEngines.find((e) => e.id === editingCoverId) || null
  // 编辑态看正在编辑的卡；列表态看默认卡
  const cover = editingCover || resolveCoverEngine(value)
  const coverMeta = coverProviderMeta(cover.provider)
  // 自定义源默认按 basic 保守提示；但 GPT Image 2.x 是文字第一梯队，不该误报「会糊字」
  const coverTextRendering =
    coverMeta.textRendering === 'basic' && /^gpt-image/i.test(cover.model)
      ? 'strong'
      : coverMeta.textRendering
  const coverReady = describeCoverReadiness(cover)
  // 当前尺寸可能手填过，不在预设里时也要能选回来
  const coverSizeOptions = Array.from(new Set([cover.size, ...coverMeta.sizePresets])).filter(Boolean)

  const commitCoverEngines = (next: AiCoverEngine[], activeId = value.coverActiveId) => {
    const active = next.find((e) => e.id === activeId) || next[0]
    onChange({ ...value, coverEngines: next, coverActiveId: active?.id || '' })
  }

  const updateCover = (patch: Partial<AiCoverEngine>) => {
    if (!editingCover) return
    commitCoverEngines(coverEngines.map((e) => (e.id === editingCover.id ? { ...e, ...patch } : e)))
  }

  const addCoverEngine = () => {
    const id = newEngineId('cover')
    const meta = COVER_PROVIDERS.sensenova
    commitCoverEngines([
      ...coverEngines,
      {
        id,
        name: '',
        enabled: false,
        provider: 'sensenova',
        baseUrl: meta.defaultBaseUrl,
        apiKey: '',
        model: meta.defaultModel,
        size: meta.sizePresets[0],
        // 空 = 自动，不预填模板
        stylePrompt: '',
        textMode: 'overlay',
        titleLayout: 'auto',
        artDirection: 'auto',
        finish: 'natural',
        titleStyle: 'classic',
        seriesDesign: true
      }
    ])
    setCoverPreview(null)
    setCoverTest({ status: 'idle' })
    setEditingCoverId(id)
  }

  const removeCoverEngine = (id: string) => {
    if (coverEngines.length <= 1) return
    const remaining = coverEngines.filter((e) => e.id !== id)
    // 删掉默认卡时自动落到剩余第一张，不让 activeId 指向空
    commitCoverEngines(remaining, value.coverActiveId === id ? remaining[0].id : value.coverActiveId)
    if (editingCoverId === id) setEditingCoverId(null)
  }

  const setDefaultCoverEngine = (id: string) => {
    onChange({ ...value, coverActiveId: id })
  }

  /** 切源时把地址/模型/尺寸换成该源默认值；自定义源保留已填地址便于改成中转站 */
  const switchCoverProvider = (id: CoverProviderId) => {
    const meta = COVER_PROVIDERS[id]
    updateCover({
      provider: id,
      baseUrl: meta.defaultBaseUrl || cover.baseUrl,
      model: meta.defaultModel,
      size: meta.sizePresets[0]
    })
    setCoverPreview(null)
    setCoverTest({ status: 'idle' })
  }

  const handleTestCover = async () => {
    setCoverTest({ status: 'loading' })
    setCoverPreview(null)
    try {
      // 用**当前编辑的卡**做草稿，不要求它已经是默认卡
      const res = await window.api?.testAiCover?.({
        provider: cover.provider,
        baseUrl: cover.baseUrl,
        apiKey: cover.apiKey,
        model: cover.model,
        size: cover.size,
        stylePrompt: cover.stylePrompt,
        textMode: cover.textMode,
        titleLayout: cover.titleLayout,
        artDirection: cover.artDirection,
        finish: cover.finish,
        titleStyle: cover.titleStyle,
        seriesDesign: cover.seriesDesign
      })
      if (!res?.ok || (!res.generative && !res.backgroundDataUrl)) {
        setCoverTest({ status: 'fail', error: res?.error || '生成失败' })
        return
      }
      // 预览按最终形态渲染：overlay 叠示例书名，native 直接看模型自己排的版
      const background = res.backgroundDataUrl || ''
      const preview = res.generative
        ? generateGenerativeCoverDataUrl('示例书名', '示例作者', { width: 180, height: 240 })
        : res.textMode === 'native'
          ? await generateNativeCoverDataUrl(background, { width: 180, height: 240 })
          : await generateAiCoverDataUrl('示例书名', '示例作者', background, {
              width: 180,
              height: 240,
              titleLayout: cover.titleLayout,
              finish: cover.finish,
              titleStyle: cover.titleStyle,
              seriesDesign: cover.seriesDesign
            })
      setCoverPreview(preview)
      setCoverTest({ status: 'ok' })
    } catch (error) {
      setCoverTest({
        status: 'fail',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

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
    if (taskAssignment.aux === id) taskAssignment.aux = 'auto'
    // 深度任务同样归零到 auto（跟随小任务），避免指向已删引擎
    if (taskAssignment.deep === id) taskAssignment.deep = 'auto'
    onChange({ ...value, engines: remaining, llm: remaining[0], taskAssignment })
    if (editingEngineId === id) setEditingEngineId(null)
  }

  const updateTaskAssignment = (
    task: 'chat' | 'aux' | 'deep' | 'embedding',
    engineId: string
  ) => {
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

  /**
   * 检测思考：真实打 1~2 次极小请求（max_tokens=64）。
   * 目的不是"能不能连"，而是回答两件事：是不是思考型、禁用参数在这个平台上生效吗。
   */
  const probeThinking = async (engine: AiEngine) => {
    setThinkingBusy(engine.id)
    try {
      const result = await window.api.aiThinkingProbe(engine)
      setThinkingState((prev) => ({ ...prev, [engine.id]: result }))
    } catch (error) {
      setThinkingState((prev) => ({
        ...prev,
        [engine.id]: {
          ok: false,
          kind: 'error',
          message: error instanceof Error ? error.message : String(error),
          latencyMs: 0
        }
      }))
    } finally {
      setThinkingBusy(null)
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

  const chatEngineId = value.taskAssignment?.chat || engines[0]?.id
  // aux='auto'（默认）跟随对话引擎（小任务：追问 / 章节名 / 标题精修 / 网页综合 / 封面意象）
  const auxRawId = value.taskAssignment?.aux
  const auxEngineId = !auxRawId || auxRawId === 'auto' ? chatEngineId : auxRawId
  // deep='auto'（默认）跟随小任务（深度：大纲 / 索引 / 转写分析 / 记忆整理）
  const deepRawId = value.taskAssignment?.deep
  const deepEngineId = !deepRawId || deepRawId === 'auto' ? auxEngineId : deepRawId
  const chatEngineName = engineBaseName(engines.find((e) => e.id === chatEngineId) || engines[0])
  const auxEngineName = engineBaseName(engines.find((e) => e.id === auxEngineId) || engines[0])
  const deepEngineName = engineBaseName(engines.find((e) => e.id === deepEngineId) || engines[0])

  return (
    <section className="space-y-2.5" data-settings-anchor="ai-engines">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h3 className="text-sm font-semibold text-fg">AI 引擎</h3>
          <span className="truncate text-[11px] text-fg-subtle">
            {engines.length} 个 · 对话 {chatEngineName} · 小任务 {auxEngineName} · 深度 {deepEngineName}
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
              if (chatEngineId === engine.id) roles.push('对话')
              if (auxEngineId === engine.id) roles.push('小任务')
              if (deepEngineId === engine.id) roles.push('深度')
              return (
                <div key={engine.id} className={cardClass}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-fg">
                        {engineDisplayName(engine)}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-fg-subtle">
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
                      {engine.disableThinking === true && (
                        <div className="mt-1.5">
                          <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                            <BrainCircuit className="h-2.5 w-2.5" />
                            已关思考
                          </span>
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
                        className={`${settingsBtnClass} border border-line bg-surface-muted text-fg hover:bg-surface-muted`}
                        title="编辑引擎"
                      >
                        <Pencil className="h-3 w-3" />
                        编辑
                      </button>
                      {engines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeEngine(engine.id)}
                          className="flex h-7 w-full items-center justify-center rounded-lg text-fg-subtle hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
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
                className={`${settingsBtnClass} text-fg-muted hover:bg-surface-muted dark:hover:bg-surface-raised`}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                返回列表
              </button>
              <span className="truncate text-xs text-fg-subtle">编辑引擎</span>
              {engines.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeEngine(editingEngine.id)}
                  className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg text-fg-subtle hover:bg-red-50 hover:text-red-500"
                  title="删除引擎"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">引擎名称</span>
              <input
                type="text"
                value={editingEngine.name}
                onChange={(e) => updateEngine(editingEngine.id, { name: e.target.value })}
                className="field-input font-medium"
                placeholder="如 阿里云通义"
              />
            </label>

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

            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">API 地址</span>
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
                placeholder="https://api.deepseek.com/v1"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            {editingEngine.baseUrl?.trim() ? (
              <p className="truncate text-[11px] text-fg-subtle">
                实际请求：
                {editingEngine.baseUrl.replace(/^["']|["']$/g, '').replace(/\/+$/, '')}
                /chat/completions
              </p>
            ) : (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                请填写服务地址（不要加引号），否则对话会失败
              </p>
            )}

            <div className="space-y-1.5">
              <span className="block text-[11px] text-fg-muted">API Key</span>
              <div className="relative">
                <input
                  type={showKeys.has(editingEngine.id) ? 'text' : 'password'}
                  value={editingEngine.apiKey}
                  onChange={(e) => updateEngine(editingEngine.id, { apiKey: e.target.value })}
                  className="field-input pr-8"
                  placeholder="sk-…"
                  autoComplete="off"
                />
                <button
                  type="button"
                  onClick={() => toggleKey(editingEngine.id)}
                  className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-fg-subtle"
                >
                  {showKeys.has(editingEngine.id) ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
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
                      className={settingsFieldBtnClass}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${mState?.status === 'loading' ? 'animate-spin' : ''}`}
                      />
                      获取模型
                    </button>

                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="shrink-0 text-xs text-fg-muted">
                        模型名
                      </span>
                      <ModelComboInput
                        value={editingEngine.model}
                        onChange={(next) => updateEngine(editingEngine.id, { model: next })}
                        suggestions={models}
                        placeholder={
                          PROVIDER_PRESETS.find((p) => p.provider === (editingEngine.provider || detectProvider(editingEngine.baseUrl)))?.defaultModel ||
                          '输入模型名'
                        }
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => void testConnection(editingEngine)}
                      disabled={tState?.status === 'loading'}
                      className={settingsFieldBtnClass}
                    >
                      <Zap className="h-3.5 w-3.5" />
                      测试连接
                    </button>
                    <button
                      type="button"
                      onClick={() => void probeThinking(editingEngine)}
                      disabled={thinkingBusy === editingEngine.id}
                      className={settingsFieldBtnClass}
                      title="真实发一次极小请求，判断是否思考型、以及能否关闭思考"
                    >
                      <BrainCircuit
                        className={`h-3.5 w-3.5 ${
                          thinkingBusy === editingEngine.id ? 'animate-pulse' : ''
                        }`}
                      />
                      检测思考
                    </button>
                  </div>
                  <p className="text-[10px] text-fg-subtle">
                    可直接输入任意模型名，不限于下拉列表
                  </p>
                  {thinkingState[editingEngine.id] && (
                    <p className={`text-[10px] ${thinkingTone(thinkingState[editingEngine.id])}`}>
                      思考模式：{thinkingState[editingEngine.id].message}
                      {thinkingState[editingEngine.id].latencyMs > 0
                        ? `（${thinkingState[editingEngine.id].latencyMs}ms）`
                        : ''}
                    </p>
                  )}

                  {(mState?.status === 'fail' ||
                    tState?.status === 'fail' ||
                    mState?.status === 'ok' ||
                    tState?.status === 'ok') && (
                    <div className="flex items-center gap-3 text-xs">
                      {mState && mState.status !== 'idle' && (
                        <span className="text-fg-muted">模型：{statusDot(mState)}</span>
                      )}
                      {tState && tState.status !== 'idle' && (
                        <span className="text-fg-muted">连接：{statusDot(tState)}</span>
                      )}
                    </div>
                  )}

                  {/* 关闭思考：只对这台引擎生效。推理也算 max_tokens，小预算任务会「成功但正文为空」 */}
                  <div className="flex items-start justify-between gap-3 rounded-lg bg-surface-muted/50 p-2.5 dark:bg-surface/10">
                    <div className="min-w-0">
                      <span className="text-xs font-medium text-fg">关闭模型思考（thinking）</span>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-fg-subtle">
                        对这台引擎的<b>对话与深度任务</b>生效（小任务档本来就固定关思考，不受此开关影响）。
                        已适配厂商（智谱 / 火山 / 通义 / 书生等）自动下发禁用参数；其他厂商先点上面「检测思考」
                        确认生效再打开。
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editingEngine.disableThinking === true}
                      aria-label="关闭模型思考"
                      onClick={() =>
                        updateEngine(editingEngine.id, {
                          disableThinking: !editingEngine.disableThinking
                        })
                      }
                      className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
                        editingEngine.disableThinking
                          ? 'bg-primary'
                          : 'bg-surface-muted dark:bg-surface/20'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-canvas shadow transition-all ${
                          editingEngine.disableThinking ? 'left-[18px]' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </>
              )
            })()}

            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">备用模型（可选）</span>
              <input
                type="text"
                value={editingEngine.fallbackModel}
                onChange={(e) =>
                  updateEngine(editingEngine.id, { fallbackModel: e.target.value })
                }
                className="field-input"
                placeholder="主模型失败时改用的模型名"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-[11px] text-fg-muted">温度</span>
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
                <span className="mb-1 block text-[11px] text-fg-muted">超时（秒）</span>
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

        {/* 任务分配：三档（对话 / 小任务 / 深度任务）。思考策略随档位：小任务固定关，深度保留 */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-fg-muted">AI 对话使用</span>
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
            <span className="mt-1 block text-[10px] text-fg-subtle">对话与工具调用，思考由会话开关决定</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-fg-muted">小任务使用</span>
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
            <span className="mt-1 block text-[10px] text-fg-subtle">
              追问 / 章节名 / 标题精修 / 网页综合 / 封面意象 · 固定关思考
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-fg-muted">深度任务使用</span>
            <select
              value={value.taskAssignment?.deep || 'auto'}
              onChange={(e) => updateTaskAssignment('deep', e.target.value)}
              className="field-input"
            >
              <option value="auto">跟随小任务（自动）</option>
              {engines.map((e) => (
                <option key={e.id} value={e.id}>
                  {engineDisplayName(e)}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[10px] text-fg-subtle">
              大纲 / 书籍索引 / 转写分析 / 记忆整理 · 保留思考
            </span>
          </label>
        </div>
        <p className="text-[10px] text-fg-subtle">
          小任务建议选免费或便宜档（如 glm-4-flash、deepseek-v4-flash）：输出只有几十~几百 token，思考会吃光预算
          （表现为「成功但正文为空」），所以固定关思考；深度任务输出上千 token 且本来就要等，思考可能有帮助，
          可单独指一台更强的模型。
        </p>

        {/* 嵌入模型：多台卡片 + 新增，ingest 用下面选中的那一台 */}
        <div data-settings-anchor="embedding" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-fg">嵌入模型</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-fg-subtle">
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
            <span className="mb-1 block text-[11px] font-medium text-fg-muted">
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
                        <div className="truncate text-sm font-medium text-fg">
                          {engine.model
                            ? `${engine.name || '嵌入引擎'} · ${engine.model}`
                            : engine.name || '未配置嵌入模型'}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-fg-muted">
                          {engine.local
                            ? '本地模型 · 进程内 GGUF'
                            : `${PROVIDER_PRESETS.find(
                                (p) => p.provider === (engine.provider || detectProvider(engine.baseUrl))
                              )?.label || '自定义'} · ${hostHint(engine.baseUrl)}`}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-fg-subtle">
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
                          <span className="rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] text-fg-muted ">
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
                          className={`${settingsBtnClass} border border-line bg-surface-muted text-fg hover:bg-surface-muted`}
                          title="编辑嵌入模型"
                        >
                          <Pencil className="h-3 w-3" />
                          编辑
                        </button>
                        {engine.id !== activeEmbedId && (
                          <button
                            type="button"
                            onClick={() => updateTaskAssignment('embedding', engine.id)}
                            className={`${settingsBtnClass} border border-line bg-surface-muted text-primary hover:bg-primary/10`}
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
                            className="flex h-7 w-full items-center justify-center rounded-lg text-fg-subtle hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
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
                  className={`${settingsBtnClass} text-fg-muted hover:bg-surface-muted dark:hover:bg-surface-raised`}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回列表
                </button>
                <span className="truncate text-xs text-fg-subtle">编辑嵌入模型</span>
                {embedEngines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeEmbedEngine(editingEmbed.id)}
                    className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg text-fg-subtle hover:bg-red-50 hover:text-red-500"
                    title="删除嵌入模型"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <label className="block">
                <span className="mb-1 block text-[11px] text-fg-muted">名称（可选）</span>
                <input
                  type="text"
                  value={editingEmbed.name}
                  onChange={(e) => updateEmbedEngine(editingEmbed.id, { name: e.target.value })}
                  className="field-input font-medium"
                  placeholder="如 本地 bge-m3"
                />
              </label>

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
                      className={settingsFieldBtnClass}
                    >
                      浏览…
                    </button>
                  </div>
                  <p className="text-[11px] text-fg-subtle">
                    进程内加载 GGUF 计算向量，不经过任何服务。首次加载约需十几秒，之后常驻内存。
                  </p>
                  {editingEmbed.model && (
                    <p className="text-[11px] text-fg-subtle">
                      模型标识：{editingEmbed.model}（用于向量库兼容校验，换模型后旧向量库需重建）
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void testEmbedding(editingEmbed)}
                      disabled={embedTest.status === 'loading'}
                      className={settingsFieldBtnClass}
                    >
                      <Zap className="h-3.5 w-3.5" />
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

                  <label className="block">
                    <span className="mb-1 block text-[11px] text-fg-muted">API 地址（/embeddings）</span>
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
                      placeholder="https://api.openai.com/v1"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  {editingEmbed.baseUrl?.trim() ? (
                    <p className="truncate text-[11px] text-fg-subtle">
                      实际请求：
                      {editingEmbed.baseUrl.replace(/^["']|["']$/g, '').replace(/\/+$/, '')}
                      /embeddings
                    </p>
                  ) : (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      请填写嵌入服务地址。这是 /embeddings，不要填成只支持对话的地址。
                    </p>
                  )}

                  <div className="space-y-1.5">
                    <span className="block text-[11px] text-fg-muted">API Key</span>
                    <div className="relative">
                      <input
                        type={showKeys.has(editingEmbed.id) ? 'text' : 'password'}
                        value={editingEmbed.apiKey}
                        onChange={(e) => updateEmbedEngine(editingEmbed.id, { apiKey: e.target.value })}
                        className="field-input pr-8"
                        placeholder="sk-…"
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        onClick={() => toggleKey(editingEmbed.id)}
                        className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-fg-subtle"
                      >
                        {showKeys.has(editingEmbed.id) ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchEmbedModels(editingEmbed)}
                      disabled={embedModelsState.status === 'loading'}
                      className={settingsFieldBtnClass}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${embedModelsState.status === 'loading' ? 'animate-spin' : ''}`}
                      />
                      获取模型
                    </button>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="shrink-0 text-xs text-fg-muted">嵌入模型</span>
                      <ModelComboInput
                        value={editingEmbed.model}
                        onChange={(next) =>
                          updateEmbedEngine(editingEmbed.id, { model: next })
                        }
                        suggestions={(() => {
                          const provider =
                            editingEmbed.provider || detectProvider(editingEmbed.baseUrl)
                          const preset = EMBEDDING_MODEL_PRESETS[provider]?.suggestions || []
                          const embedFirst = embedModels.filter(looksLikeEmbeddingModel)
                          const rest = embedModels.filter((id) => !looksLikeEmbeddingModel(id))
                          const set = new Set<string>()
                          const out: string[] = []
                          for (const id of [editingEmbed.model, ...preset, ...embedFirst, ...rest]) {
                            if (id && !set.has(id)) {
                              set.add(id)
                              out.push(id)
                            }
                          }
                          return out
                        })()}
                        placeholder={
                          EMBEDDING_MODEL_PRESETS[
                            editingEmbed.provider || detectProvider(editingEmbed.baseUrl)
                          ]?.model || 'text-embedding-3-small'
                        }
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void testEmbedding(editingEmbed)}
                      disabled={embedTest.status === 'loading'}
                      className={settingsFieldBtnClass}
                    >
                      <Zap className="h-3.5 w-3.5" />
                      测试连接
                    </button>
                  </div>
                  <p className="text-[10px] text-fg-subtle">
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
                    <span className="text-fg-muted">模型：{statusDot(embedModelsState)}</span>
                  )}
                  {embedTest.status !== 'idle' && (
                    <span className="text-fg-muted">连接：{statusDot(embedTest)}</span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-fg-muted">向量维度（0=模型默认）</span>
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
                  <span className="mb-1 block text-[11px] text-fg-muted">批量条数</span>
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
              <p className="text-[10px] text-fg-subtle">
                改模型或维度后，知识库里已建的书要点「重建向量库」，否则检索分数不可信。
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

        {/* 封面插画：AI 生图源（与对话/嵌入引擎解耦，走 /images/generations） */}
        <div data-settings-anchor="cover-image" className="space-y-2 border-t border-line pt-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-fg">封面插画（AI 封面）</h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-fg-subtle">
                {coverEngines.length} 个生图引擎 · 默认「{resolveCoverEngine(value).name || '默认生图'}」；
                书架 AI 封面只用默认卡的配置。
              </p>
            </div>
            {!editingCover && (
              <button
                type="button"
                onClick={addCoverEngine}
                className={`${settingsBtnClass} shrink-0 text-primary hover:bg-primary/10`}
              >
                <Plus className="h-3.5 w-3.5" />
                添加生图引擎
              </button>
            )}
          </div>

          {!editingCover && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {coverEngines.map((engine) => {
                const meta = coverProviderMeta(engine.provider)
                const isDefault = engine.id === value.coverActiveId
                return (
                  <div key={engine.id} className={cardClass}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-fg">
                          {engine.name || `生图 ${coverEngines.indexOf(engine) + 1}`}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-fg-subtle">
                          {meta.name} · {engine.model || '未填模型'} · {maskKey(engine.apiKey)}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-fg-subtle">
                          {engine.size} · {COVER_TEXT_MODES.find((m) => m.id === engine.textMode)?.name}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {isDefault && (
                            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              默认
                            </span>
                          )}
                          <span className="rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] text-fg-muted">
                            {engine.enabled ? '已启用' : '未启用'}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setCoverPreview(null)
                            setCoverTest({ status: 'idle' })
                            setEditingCoverId(engine.id)
                          }}
                          className={`${settingsBtnClass} border border-line bg-surface-muted text-fg hover:bg-surface-muted`}
                          title="编辑生图引擎"
                        >
                          <Pencil className="h-3 w-3" />
                          编辑
                        </button>
                        {!isDefault && (
                          <button
                            type="button"
                            onClick={() => setDefaultCoverEngine(engine.id)}
                            className={`${settingsBtnClass} border border-line text-fg-muted hover:text-primary`}
                            title="设为默认：书架 AI 封面改用这张卡"
                          >
                            <Check className="h-3 w-3" />
                            默认
                          </button>
                        )}
                        {coverEngines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeCoverEngine(engine.id)}
                            className="flex h-7 w-full items-center justify-center rounded-lg text-fg-subtle hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
                            title="删除生图引擎"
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

          {editingCover && (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCoverId(null)}
                  className={`${settingsBtnClass} text-fg-muted hover:bg-surface-muted dark:hover:bg-surface-raised`}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回列表
                </button>
                <span className="truncate text-xs text-fg-subtle">
                  编辑生图引擎{cover.id === value.coverActiveId ? ' · 默认' : ''}
                </span>
                <button
                  type="button"
                  disabled={coverTest.status === 'loading' || !coverReady.ready}
                  onClick={() => void handleTestCover()}
                  className={`${settingsBtnClass} ml-auto shrink-0 border border-line bg-surface-muted text-fg hover:bg-surface-muted disabled:opacity-50`}
                  title={coverReady.ready ? '用当前这张卡生成一张示例图' : coverReady.reason}
                >
                  <Zap className={`h-3.5 w-3.5 ${coverTest.status === 'loading' ? 'animate-pulse' : ''}`} />
                  {coverTest.status === 'loading' ? '生成中…' : '测试生成'}
                </button>
              </div>
              <p className="text-[10px] leading-relaxed text-fg-subtle">
                测试用这张正在编辑的卡；书架「AI 生成封面」用列表里标了「默认」的那张。两者可以不是同一张。
              </p>

              <label className="block">
                <span className="mb-1 block text-[11px] text-fg-muted">引擎名称</span>
                <input
                  type="text"
                  value={cover.name}
                  onChange={(e) => updateCover({ name: e.target.value })}
                  placeholder="如：硅基 Kolors 免费"
                  className="field-input"
                />
              </label>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-line/80 bg-surface/50 px-3 py-2">
            <span className="min-w-0">
              <span className="block text-xs font-medium text-fg">启用 AI 封面</span>
              <span className="mt-0.5 block text-[10px] text-fg-subtle">
                关闭后书架入口会直接提示去配置，不发请求
              </span>
            </span>
            <input
              type="checkbox"
              checked={cover.enabled}
              onChange={(e) => updateCover({ enabled: e.target.checked })}
              className="h-4 w-4 shrink-0 accent-primary"
            />
          </label>

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">生图源</span>
              <select
                value={cover.provider}
                onChange={(e) => switchCoverProvider(e.target.value as CoverProviderId)}
                className="field-input"
              >
                {COVER_PROVIDER_IDS.map((id) => (
                  <option key={id} value={id}>
                    {COVER_PROVIDERS[id].name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">尺寸</span>
              <select
                value={cover.size}
                onChange={(e) => updateCover({ size: e.target.value })}
                className="field-input"
              >
                {coverSizeOptions.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-[10px] leading-relaxed text-fg-subtle">
            {coverMeta.description}；{coverMeta.pricing}。
            {coverMeta.note ? ` ${coverMeta.note}。` : ''}
          </p>

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">API 地址</span>
              <input
                type="text"
                value={cover.baseUrl}
                onChange={(e) => updateCover({ baseUrl: e.target.value })}
                placeholder={coverMeta.defaultBaseUrl || 'https://example.com/v1'}
                className="field-input"
                spellCheck={false}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">模型名</span>
              <input
                type="text"
                value={cover.model}
                onChange={(e) => updateCover({ model: e.target.value })}
                placeholder={coverMeta.defaultModel || '生图模型名'}
                className="field-input"
                spellCheck={false}
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-[11px] text-fg-muted">API Key</span>
            <div className="relative">
              <input
                type={showCoverKey ? 'text' : 'password'}
                value={cover.apiKey}
                onChange={(e) => updateCover({ apiKey: e.target.value })}
                placeholder="仅保存在本机 settings.json"
                className="field-input pr-9"
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowCoverKey((v) => !v)}
                className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-muted"
                title={showCoverKey ? '隐藏 Key' : '显示 Key'}
              >
                {showCoverKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] text-fg-muted">文字策略</span>
            <select
              value={cover.textMode}
              onChange={(e) =>
                updateCover({ textMode: e.target.value === 'native' ? 'native' : 'overlay' })
              }
              className="field-input"
            >
              {COVER_TEXT_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.name}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[10px] leading-relaxed text-fg-subtle">
            {COVER_TEXT_MODES.find((m) => m.id === cover.textMode)?.description}
          </p>
          {cover.textMode === 'overlay' && (
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">标题排法</span>
              <select
                value={cover.titleLayout}
                onChange={(e) =>
                  updateCover({
                    titleLayout:
                      e.target.value === 'horizontal' || e.target.value === 'vertical'
                        ? e.target.value
                        : 'auto'
                  })
                }
                className="field-input"
              >
                {COVER_TITLE_LAYOUTS.map((layout) => (
                  <option key={layout.id} value={layout.id}>
                    {layout.name}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[10px] leading-relaxed text-fg-subtle">
                {COVER_TITLE_LAYOUTS.find((l) => l.id === cover.titleLayout)?.description}
              </span>
            </label>
          )}
          <label className="block">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[11px] text-fg-muted">艺术方向</span>
              <span className="text-[10px] text-fg-subtle">自动 = 每本书换表现物</span>
            </div>
            <select
              value={cover.artDirection}
              onChange={(e) => updateCover({ artDirection: normalizeCoverArtDirection(e.target.value) })}
              className="field-input"
            >
              <option value="auto">自动（按书稳定轮换，重新生成时随机）</option>
              <option value="generative">程序化生成（不调用生图服务）</option>
              {COVER_ART_DIRECTIONS.map((direction) => (
                <option key={direction.id} value={direction.id}>
                  {direction.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[10px] leading-relaxed text-fg-subtle">
              {cover.artDirection === 'auto'
                ? '人物、静物、场景、符号、拼贴、框景等轮换，避免每本书都在相似位置放人物肖像'
                : cover.artDirection === 'generative'
                  ? '本地程序化绘制，不调用生图服务；适合没有 Key 或想快速统一风格'
                  : COVER_ART_DIRECTIONS.find((d) => d.id === cover.artDirection)?.description}
            </span>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">成品质感</span>
              <select
                value={cover.finish}
                onChange={(e) => updateCover({ finish: normalizeCoverFinish(e.target.value) })}
                className="field-input"
              >
                {COVER_FINISHES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-fg-muted">标题风格</span>
              <select
                value={cover.titleStyle}
                onChange={(e) => updateCover({ titleStyle: normalizeCoverTitleStyle(e.target.value) })}
                className="field-input"
              >
                {COVER_TITLE_STYLES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-fg-muted">
            <input
              type="checkbox"
              checked={cover.seriesDesign}
              onChange={(e) => updateCover({ seriesDesign: e.target.checked })}
            />
            系列化配色（同作者共用一套双色，整排书架更像一个出版系列）
          </label>
          {cover.textMode === 'native' && coverTextRendering === 'basic' && (
            <p className="text-[11px] leading-relaxed text-amber-600 dark:text-amber-400">
              当前源：{coverMeta.textRenderingNote}。中文书名可能糊字或错字 —— 建议改回「背景 + 程序叠字」，
              或把模型名换成文字能力更强的生图模型。
            </p>
          )}

          <label className="block">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[11px] text-fg-muted">画风（可选）</span>
              {cover.stylePrompt.trim() ? (
                <button
                  type="button"
                  onClick={() => updateCover({ stylePrompt: '' })}
                  className="text-[10px] text-fg-subtle hover:text-fg-muted"
                >
                  恢复自动
                </button>
              ) : (
                <span className="text-[10px] text-fg-subtle">当前：自动</span>
              )}
            </div>
            <textarea
              rows={2}
              value={cover.stylePrompt}
              onChange={(e) => updateCover({ stylePrompt: e.target.value })}
              placeholder="留空即自动。想固定画风时才写，例如：水墨写意 / 复古印刷 / 极简摄影"
              className="field-input resize-none"
              spellCheck={false}
            />
          </label>
          <p className="text-[10px] leading-relaxed text-fg-subtle">
            不填最好。留空时由小任务引擎读书名、版权页与正文，判断真正的书名/作者，
            并给出题材、人物、辅助元素、场景、氛围、媒介、构图、光线与配色；这里只负责画风，填了就以你为准。
          </p>

          {(coverTest.status !== 'idle' || coverPreview) && (
            <div className="flex items-center gap-3">
              {coverPreview && (
                <img
                  src={coverPreview}
                  alt="AI 封面预览"
                  className="h-40 w-auto rounded-lg border border-line"
                />
              )}
              <span className="text-xs text-fg-muted">{statusDot(coverTest)}</span>
            </div>
          )}

              <button
                type="button"
                onClick={() => setEditingCoverId(null)}
                className="btn-primary w-full"
              >
                完成编辑
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
