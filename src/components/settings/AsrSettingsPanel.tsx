import { useCallback, useEffect, useRef, useState } from 'react'
import { ClipboardCopy, Pencil, Plus, RefreshCw, Trash2, Zap } from 'lucide-react'
import type { AppSettings, AsrEngineConfig, DreamStatus } from '../../global'
import type { SettingsToast } from './types'
import { SettingsCard, settingsBtnClass, settingsInputClass } from './primitives'
import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings, resolveEngine } from '../../aiSettings'
import { engineDisplayName } from './ai/shared'

interface Props {
  showToast: SettingsToast
}

const TYPE_OPTIONS: Array<{ value: AsrEngineConfig['type']; label: string; disabled?: boolean }> = [
  { value: 'siliconflow', label: '硅基流动・星辰' },
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'http', label: '通用 HTTP' },
  { value: 'local_sherpa', label: '本地・FireRedASR2（sherpa-onnx）' },
  { value: 'local', label: '本地（旧占位，勿用）', disabled: true }
]

function hostHint(url?: string): string {
  const cleaned = (url || '').replace(/^["']|["']$/g, '').trim()
  if (!cleaned) return '未配置地址'
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
    return new URL(withProto).host
  } catch {
    return cleaned.length > 30 ? `${cleaned.slice(0, 30)}…` : cleaned
  }
}

function maskKey(key?: string): string {
  const text = (key || '').trim()
  if (!text) return '未填 Key'
  if (text.length <= 8) return '已配置 ···'
  return `${text.slice(0, 3)}···${text.slice(-4)}`
}

function typeLabel(type: AsrEngineConfig['type']): string {
  if (type === 'siliconflow') return '星辰'
  if (type === 'openai') return 'OpenAI 兼容'
  if (type === 'local_sherpa') return '本地 sherpa-onnx'
  if (type === 'local') return '本地（旧占位）'
  return 'HTTP'
}

function capabilityBadges(config: AsrEngineConfig): string[] {
  const caps = config.capabilities
  const badges: string[] = []
  if (caps?.mode === 'streaming') badges.push('流式')
  else badges.push('批量')
  if (caps?.hotwords) badges.push('热词')
  else badges.push('无热词')
  if (caps?.twoPass) badges.push('两遍校对')
  if (caps?.dynamicCorrection) badges.push('动态修正')
  if (caps?.maxAudioSeconds) badges.push(`≤${Math.round(caps.maxAudioSeconds / 60)} 分钟/段`)
  return badges
}

export default function AsrSettingsPanel({ showToast }: Props) {
  const [engines, setEngines] = useState<AsrEngineConfig[]>([])
  const [activeId, setActiveId] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Partial<AsrEngineConfig>>({})
  const [testingId, setTestingId] = useState<string | null>(null)
  const [showDeploy, setShowDeploy] = useState(false)
  const [deployJson, setDeployJson] = useState('')
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [savingRetention, setSavingRetention] = useState(false)
  const [dreamStatus, setDreamStatus] = useState<DreamStatus | null>(null)
  const [dreamBusy, setDreamBusy] = useState(false)
  const [dreamError, setDreamError] = useState<string | null>(null)
  const retentionSavingRef = useRef(false)
  const aux = resolveEngine(mergeAiSettings(settings?.ai), 'aux')
  const auxEngine = settings?.ai?.engines.find((engine) =>
    engine.baseUrl === aux.baseUrl && engine.model === aux.model)

  const loadSettings = useCallback(async () => {
    const current = await window.api?.loadSettings()
    if (current) setSettings(current)
  }, [])

  const load = useCallback(async () => {
    const list = await window.api?.asrGetEngines()
    if (list) setEngines(list)
    const active = await window.api?.asrGetActiveEngine()
    if (active) setActiveId(active)
  }, [])

  useEffect(() => {
    void load()
    void loadSettings()
  }, [load, loadSettings])

  const refreshDream = useCallback(async () => {
    try {
      const status = await window.api?.memoryDreamStatus()
      if (status) {
        setDreamStatus(status)
        setDreamBusy(status.running)
        setDreamError(null)
      }
    } catch (error) {
      setDreamError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void refreshDream()
    return window.api?.onMemoryDreamChanged((status) => {
      setDreamStatus(status)
      setDreamBusy(status.running)
    })
  }, [refreshDream])

  const runDreamNow = useCallback(async () => {
    setDreamBusy(true)
    try {
      const result = await window.api?.memoryDreamRun()
      if (result && !result.ok) {
        showToast('warning', result.error || '整理未能完成')
      } else {
        showToast('success', '整理已结束')
      }
    } catch (error) {
      showToast('error', `整理失败：${String(error)}`)
    } finally {
      await refreshDream()
    }
  }, [refreshDream, showToast])

  const adding = editingId === '_add'
  const editing = editingId && editingId !== '_add'
    ? engines.find((item) => item.id === editingId) || null
    : null
  const isBuiltin = editing?.id === 'siliconflow'

  const startAdd = () => {
    setShowDeploy(false)
    setForm({
      type: 'openai',
      name: '',
      apiUrl: '',
      apiKey: '',
      model: '',
      fileField: 'file',
      modelField: 'model',
      responseTextField: 'text'
    })
    setEditingId('_add')
  }

  const startEdit = (engine: AsrEngineConfig) => {
    setShowDeploy(false)
    setForm({ ...engine })
    setEditingId(engine.id)
  }

  const save = async () => {
    const name = (form.name || '').trim()
    const apiUrl = (form.apiUrl || '').trim()
    if (!name) {
      showToast('warning', '引擎名称不能为空')
      return
    }
    const local = form.type === 'local_sherpa'
    const modelDir = (form.localModelDir || '').trim()
    if (local && !modelDir) {
      showToast('warning', '本地引擎需要填写模型目录（含 encoder.int8.onnx/decoder.int8.onnx/tokens.txt）')
      return
    }
    if (!local && form.type !== 'local' && !apiUrl) {
      showToast('warning', 'API 地址不能为空')
      return
    }
    if (form.type === 'local') {
      showToast('warning', '本地（旧占位）不可用，请选「本地・FireRedASR2」')
      return
    }
    const payload: AsrEngineConfig = {
      id: editing?.id || `asr-${Date.now()}`,
      name,
      type: form.type || 'openai',
      enabled: true,
      apiUrl: local ? undefined : apiUrl,
      apiKey: local ? undefined : form.apiKey?.trim() || undefined,
      model: form.model?.trim() || undefined,
      fileField: form.fileField?.trim() || undefined,
      modelField: form.modelField?.trim() || undefined,
      responseTextField: form.responseTextField?.trim() || undefined,
      ...(local
        ? {
            localModelDir: modelDir,
            localPython: (form.localPython || '').trim() || 'python',
            localThreads: Number(form.localThreads) > 0 ? Number(form.localThreads) : 4
          }
        : {}),
      sortOrder: form.sortOrder
    }
    const result = adding
      ? await window.api?.asrAddEngine(payload)
      : await window.api?.asrUpdateEngine(payload)
    if (result?.success) {
      showToast('success', adding ? '转写引擎已添加' : '转写引擎已更新')
      setEditingId(null)
      await load()
    } else {
      showToast('error', result?.error || '保存失败')
    }
  }

  const remove = async (engine: AsrEngineConfig) => {
    const result = await window.api?.asrDeleteEngine(engine.id)
    if (result?.success) {
      showToast('success', '转写引擎已删除')
      await load()
    } else {
      showToast('error', result?.error || '删除失败')
    }
  }

  const test = async (engine: AsrEngineConfig) => {
    setTestingId(engine.id)
    try {
      const result = await window.api?.asrTestEngine(engine.id)
      if (result?.success) showToast('success', `${engine.name} 连接成功`)
      else showToast('error', `${engine.name} 连接失败：${result?.error || '未知错误'}`)
    } catch (error) {
      showToast('error', `${engine.name} 测试异常：${String(error)}`)
    } finally {
      setTestingId(null)
    }
  }

  const activate = async (engine: AsrEngineConfig) => {
    const result = await window.api?.asrSetActiveEngine(engine.id)
    if (result?.success) {
      setActiveId(engine.id)
      showToast('success', `已切换到 ${engine.name}`)
    } else {
      showToast('error', result?.error || '切换失败')
    }
  }

  const exportConfig = async (engine: AsrEngineConfig) => {
    const json = await window.api?.asrExportEngine(engine.id)
    if (!json) {
      showToast('error', '导出失败')
      return
    }
    try {
      await navigator.clipboard.writeText(json)
      showToast('success', '部署 JSON 已复制到剪贴板')
    } catch {
      showToast('warning', '复制失败，请重试')
    }
  }

  const importDeploy = async () => {
    if (!deployJson.trim()) {
      showToast('warning', '请先粘贴 JSON 配置')
      return
    }
    const parsed = await window.api?.asrImportEngine(deployJson)
    if (!parsed?.success || !parsed.config) {
      showToast('error', parsed?.error || '部署解析失败')
      return
    }
    const saved = await window.api?.asrAddEngine(parsed.config)
    if (!saved?.success) {
      showToast('error', saved?.error || '部署失败')
      return
    }
    showToast('success', `引擎「${parsed.config.name}」部署成功`)
    setDeployJson('')
    setShowDeploy(false)
    await load()
  }

  const saveRetention = async (patch: Partial<NonNullable<AppSettings['transcript']>>) => {
    if (!settings || retentionSavingRef.current) return
    retentionSavingRef.current = true
    setSavingRetention(true)
    try {
      const current = await window.api.loadSettings()
      if (!current) throw new Error('读取当前设置失败，请重试')
      const next: AppSettings = {
        ...current,
        transcript: {
          audioRetention: 'keep',
          recentSessions: 10,
          ...current.transcript,
          ...patch
        }
      }
      const result = await window.api?.saveSettings(next)
      if (result && 'success' in result && !result.success) {
        showToast('error', result.error || '保存音频保留策略失败')
        return
      }
      setSettings(next)
      useSettingsStore.setState((state) => ({
        settings: { ...state.settings, transcript: next.transcript }
      }))
      showToast('success', '转写设置已保存')
    } catch (error) {
      showToast('error', `保存失败：${String(error)}`)
    } finally {
      retentionSavingRef.current = false
      setSavingRetention(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          语音识别（朗读伴读）使用的转写引擎。首版内置硅基流动「星辰」，可添加 OpenAI 兼容 / 通用 HTTP 引擎。
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingId(null)
              setShowDeploy((v) => !v)
            }}
            className={`${settingsBtnClass} text-primary hover:bg-primary/10`}
          >
            <Zap className="h-3 w-3" />
            JSON 部署
          </button>
          <button
            type="button"
            onClick={startAdd}
            className={`${settingsBtnClass} text-primary hover:bg-primary/10`}
          >
            <Plus className="h-3.5 w-3.5" />
            添加引擎
          </button>
        </div>
      </div>

      {showDeploy && (
        <SettingsCard className="space-y-2 border-primary/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-fg">导入转写引擎配置</span>
            <span className="text-[10px] text-fg-subtle">JSON</span>
          </div>
          <textarea
            value={deployJson}
            onChange={(event) => setDeployJson(event.target.value)}
            rows={6}
            placeholder={`{\n  "name": "我的转写引擎",\n  "apiUrl": "https://api.example.com/v1",\n  "type": "openai",\n  "apiKey": "sk-...",\n  "model": "whisper-1"\n}`}
            className={`${settingsInputClass} resize-y font-mono text-xs`}
            spellCheck={false}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void importDeploy()}
              className={`${settingsBtnClass} bg-primary text-white hover:bg-primary/90`}
            >
              导入
            </button>
            <button
              type="button"
              onClick={() => {
                setShowDeploy(false)
                setDeployJson('')
              }}
              className="px-3 py-1.5 text-xs text-fg-muted hover:underline"
            >
              取消
            </button>
          </div>
        </SettingsCard>
      )}

      {(adding || editing) && (
        <SettingsCard className="space-y-2 border-primary/30">
          <div className="text-xs font-medium text-fg">
            {adding ? '新增转写引擎' : `编辑「${editing?.name}」`}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-[11px] text-fg-subtle">
              名称
              <input
                value={form.name || ''}
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                className={`${settingsInputClass} mt-1`}
                placeholder="例如：本地 Whisper"
              />
            </label>
            <label className="text-[11px] text-fg-subtle">
              类型
              <select
                value={form.type || 'openai'}
                disabled={isBuiltin}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, type: event.target.value as AsrEngineConfig['type'] }))
                }
                className={`${settingsInputClass} mt-1`}
              >
                {TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {form.type !== 'local_sherpa' && (
              <>
                <label className="text-[11px] text-fg-subtle sm:col-span-2">
                  API 地址
                  <input
                    value={form.apiUrl || ''}
                    onChange={(event) => setForm((prev) => ({ ...prev, apiUrl: event.target.value }))}
                    onBlur={async () => {
                      const apiUrl = (form.apiUrl || '').trim()
                      if (!apiUrl || !adding) return
                      const probe = await window.api?.asrProbeEngineUrl(apiUrl)
                      if (!probe) return
                      setForm((prev) => ({
                        ...prev,
                        type: prev.type && prev.type !== 'http' ? prev.type : probe.suggestedType,
                        name: prev.name?.trim() ? prev.name : probe.suggestedName
                      }))
                    }}
                    className={`${settingsInputClass} mt-1`}
                    placeholder="https://api.siliconflow.cn/v1/audio/transcriptions"
                  />
                </label>
                <label className="text-[11px] text-fg-subtle">
                  API Key
                  <input
                    value={form.apiKey || ''}
                    onChange={(event) => setForm((prev) => ({ ...prev, apiKey: event.target.value }))}
                    className={`${settingsInputClass} mt-1`}
                    placeholder="sk-..."
                    type="password"
                  />
                </label>
              </>
            )}
            {form.type === 'local_sherpa' ? (
              <>
                <label className="text-[11px] text-fg-subtle sm:col-span-2">
                  模型目录（含 encoder.int8.onnx / decoder.int8.onnx / tokens.txt）
                  <input
                    value={form.localModelDir || ''}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, localModelDir: event.target.value }))
                    }
                    className={`${settingsInputClass} mt-1`}
                    placeholder="D:\models\sherpa-onnx-fire-red-asr2-zh_en-int8"
                  />
                </label>
                <label className="text-[11px] text-fg-subtle">
                  Python 解释器（需能 import sherpa_onnx）
                  <input
                    value={form.localPython || ''}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, localPython: event.target.value }))
                    }
                    className={`${settingsInputClass} mt-1`}
                    placeholder="python"
                  />
                </label>
                <label className="text-[11px] text-fg-subtle">
                  解码线程数
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={form.localThreads ?? 4}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, localThreads: Number(event.target.value) }))
                    }
                    className={`${settingsInputClass} mt-1`}
                  />
                </label>
              </>
            ) : (
              <label className="text-[11px] text-fg-subtle">
                模型
                <input
                  value={form.model || ''}
                  onChange={(event) => setForm((prev) => ({ ...prev, model: event.target.value }))}
                  className={`${settingsInputClass} mt-1`}
                  placeholder="TeleAI/TeleSpeechASR"
                />
              </label>
            )}
            {form.type === 'http' && (
              <>
                <label className="text-[11px] text-fg-subtle">
                  文件字段名
                  <input
                    value={form.fileField || ''}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, fileField: event.target.value }))
                    }
                    className={`${settingsInputClass} mt-1`}
                    placeholder="file"
                  />
                </label>
                <label className="text-[11px] text-fg-subtle">
                  响应文本字段
                  <input
                    value={form.responseTextField || ''}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, responseTextField: event.target.value }))
                    }
                    className={`${settingsInputClass} mt-1`}
                    placeholder="text"
                  />
                </label>
              </>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void save()}
              className={`${settingsBtnClass} bg-primary text-white hover:bg-primary/90`}
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className="px-3 py-1.5 text-xs text-fg-muted hover:underline"
            >
              取消
            </button>
          </div>
        </SettingsCard>
      )}

      <div className="space-y-2">
        {engines.map((engine) => {
          const active = engine.id === activeId
          return (
            <SettingsCard
              key={engine.id}
              className={active ? 'border-primary/40 bg-primary/5' : undefined}
            >
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-fg">{engine.name}</span>
                    {active && (
                      <span className="rounded bg-primary px-1.5 py-px text-[10px] font-medium text-white">
                        当前
                      </span>
                    )}
                    <span className="rounded border border-line px-1.5 py-px text-[10px] text-fg-subtle">
                      {typeLabel(engine.type)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-fg-subtle">
                    {hostHint(engine.apiUrl)} · {engine.model || '默认模型'} · {maskKey(engine.apiKey)}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {capabilityBadges(engine).map((badge) => (
                      <span
                        key={badge}
                        className="rounded bg-surface-muted px-1.5 py-px text-[9px] text-fg-subtle"
                      >
                        {badge}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {!active && (
                    <button
                      type="button"
                      onClick={() => void activate(engine)}
                      className={`${settingsBtnClass} border border-line text-fg-muted`}
                    >
                      设为当前
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void test(engine)}
                    disabled={testingId === engine.id}
                    className={`${settingsBtnClass} border border-line text-fg-muted disabled:opacity-50`}
                  >
                    <RefreshCw className={`h-3 w-3 ${testingId === engine.id ? 'animate-spin' : ''}`} />
                    测试
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(engine)}
                    className={`${settingsBtnClass} border border-line text-fg-muted`}
                    title="编辑"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportConfig(engine)}
                    className={`${settingsBtnClass} border border-line text-fg-muted`}
                    title="导出部署 JSON"
                  >
                    <ClipboardCopy className="h-3 w-3" />
                  </button>
                  {!isBuiltin && (
                    <button
                      type="button"
                      onClick={() => void remove(engine)}
                      className={`${settingsBtnClass} border border-line text-fg-subtle hover:text-red-500`}
                      title="删除"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            </SettingsCard>
          )
        })}
      </div>

      <SettingsCard className="space-y-2">
        <div className="text-xs font-medium text-fg">录音音频保留</div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-[11px] text-fg-subtle">
            策略
            <select
              disabled={savingRetention}
              value={settings?.transcript?.audioRetention || 'keep'}
              onChange={(event) =>
                void saveRetention({
                  audioRetention: event.target.value as 'keep' | 'recent' | 'none'
                })
              }
              className={`${settingsInputClass} mt-1`}
            >
              <option value="keep">保留全部音频（默认）</option>
              <option value="recent">仅保留最近 N 个会话</option>
              <option value="none">不保留音频（只留文字）</option>
            </select>
          </label>
          {settings?.transcript?.audioRetention === 'recent' && (
            <label className="text-[11px] text-fg-subtle">
              保留会话数
              <input
                disabled={savingRetention}
                type="number"
                min={1}
                max={200}
                value={settings.transcript?.recentSessions || 10}
                onChange={(event) =>
                  void saveRetention({
                    recentSessions: Math.max(1, Math.min(200, Number(event.target.value) || 10))
                  })
                }
                className={`${settingsInputClass} mt-1`}
              />
            </label>
          )}
        </div>
        <p className="text-[10px] leading-relaxed text-fg-subtle">
          只影响音频文件，转写文字与会话记录始终保留。策略在每次停录保存会话时执行。
          已清理音频的失败段无法重转，历史回听也听不到声音。
        </p>
      </SettingsCard>

      <SettingsCard className="space-y-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-fg">伴读记忆（后台整理）</div>
            <p className="mt-1 text-[11px] leading-relaxed text-fg-subtle">
              停录后不立即调用模型，只把本次评论与提问放入待整理队列；累计有效字数达标后，
              在后台静默整合成认知记忆。转写台不再展示记忆条目。
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-fg-subtle/80">
              当前辅助模型：{auxEngine ? engineDisplayName(auxEngine) : aux.model || '未配置'}。
              辅助任务设为 auto 时跟随对话引擎。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            disabled={savingRetention}
            aria-checked={settings?.transcript?.memoryEnabled === true}
            onClick={() =>
              void saveRetention({
                memoryEnabled: !(settings?.transcript?.memoryEnabled === true)
              })
            }
            className={`relative mt-0.5 h-5 w-9 flex-shrink-0 rounded-full transition-colors ${
              settings?.transcript?.memoryEnabled === true ? 'bg-primary/70' : 'bg-line'
            }`}
            title="开启/关闭伴读记忆"
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface transition-all ${
                settings?.transcript?.memoryEnabled === true ? 'left-4' : 'left-0.5'
              }`}
            />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-2">
          <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
            整理阈值
            <input
              type="number"
              min={0}
              step={100}
              defaultValue={settings?.transcript?.memoryMinChars ?? 1000}
              disabled={savingRetention}
              onBlur={(event) => {
                const value = Number(event.target.value)
                const next = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 1000
                if (next !== (settings?.transcript?.memoryMinChars ?? 1000)) {
                  void saveRetention({ memoryMinChars: next })
                } else {
                  event.target.value = String(next)
                }
              }}
              className="w-20 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-fg"
            />
            字
          </label>
          <button
            type="button"
            disabled={dreamBusy || settings?.transcript?.memoryEnabled !== true}
            onClick={() => void runDreamNow()}
            className={settingsBtnClass}
          >
            <RefreshCw size={12} className={dreamBusy ? 'animate-spin' : ''} />
            {dreamBusy ? '整理中…' : '立即整理'}
          </button>
          <span className="text-[10px] text-fg-subtle">
            待整理 {dreamStatus?.queueCount ?? 0} 条 · {dreamStatus?.queueChars ?? 0} 字
            {dreamStatus?.lastRun
              ? ` · 上次 ${new Date(dreamStatus.lastRun.startedAt).toLocaleString()}`
              : ' · 尚未运行'}
          </span>
        </div>
        {(dreamStatus?.lastError || dreamError) && (
          <p className="text-[10px] text-danger">
            后台整理提示：{dreamError || dreamStatus?.lastError}
          </p>
        )}
      </SettingsCard>
    </div>
  )
}
