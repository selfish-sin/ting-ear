import { useEffect, useState } from 'react'
import { ChevronLeft, Copy, Download, Pencil, Plus, Trash2, Zap } from 'lucide-react'
import { useSettingsStore } from '../../stores/settingsStore'
import { usePlayerStore } from '../../stores/playerStore'
import VoiceSelector from '../VoiceSelector'
import { QWEN_DASHSCOPE_PRESET } from '../../ttsPresets'
import type { TTSEngineConfig } from '../../global'
import type { SettingsToast } from './types'
import { SettingsSlider, settingsBtnClass, settingsInputClass } from './primitives'

interface Props {
  showToast: SettingsToast
}

const cardClass =
  'rounded-xl border border-gray-200/80 bg-white/50 p-3 shadow-sm dark:border-gray-600/80 dark:bg-white/5'

function hostHint(url?: string): string {
  const cleaned = (url || '').replace(/^["']|["']$/g, '').trim()
  if (!cleaned) return '未配置地址'
  try {
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
    return new URL(withProto).host
  } catch {
    return cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned
  }
}

function maskKey(key?: string): string {
  const t = (key || '').trim()
  if (!t) return '未填 Key'
  if (t.length <= 8) return '已配置 ···'
  return `${t.slice(0, 3)}···${t.slice(-4)}`
}

function typeLabel(type: TTSEngineConfig['type']): string {
  if (type === 'edge') return 'Edge'
  if (type === 'system') return '系统'
  if (type === 'openai') return 'OpenAI 兼容'
  if (type === 'local') return '本地'
  if (type === 'indextts') return 'IndexTTS'
  return 'HTTP'
}

function isPlainBuiltin(type: TTSEngineConfig['type']): boolean {
  return type === 'edge' || type === 'system'
}

export default function TtsSettingsPanel({ showToast }: Props) {
  const { settings, setSettings } = useSettingsStore()
  const { setSpeed, setVolume } = usePlayerStore()
  const [engines, setEngines] = useState<TTSEngineConfig[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [engineForm, setEngineForm] = useState<Partial<TTSEngineConfig>>({
    type: 'http',
    name: '',
    apiUrl: '',
    apiKey: '',
    voices: []
  })
  const [engineVoicesInput, setEngineVoicesInput] = useState('')
  const [engineTesting, setEngineTesting] = useState<string | null>(null)
  const [showDeploy, setShowDeploy] = useState(false)
  const [deployJson, setDeployJson] = useState('')
  const [deployImporting, setDeployImporting] = useState(false)
  const [deployTemplateExpanded, setDeployTemplateExpanded] = useState(false)

  const loadEngines = async () => {
    const list = await window.api?.ttsGetEngines()
    if (list) setEngines(list)
  }

  useEffect(() => {
    void loadEngines()
  }, [])

  const editing = engines.find((e) => e.id === editingId) || null
  const editingCustom = Boolean(editing && !isPlainBuiltin(editing.type))
  const adding = editingId === '_add'

  const startAdd = () => {
    setShowDeploy(false)
    setEngineForm({ type: 'http', name: '', apiUrl: '', apiKey: '', voices: [] })
    setEngineVoicesInput('')
    setEditingId('_add')
  }

  const startEdit = (eng: TTSEngineConfig) => {
    if (isPlainBuiltin(eng.type)) return
    setShowDeploy(false)
    setEngineForm({ ...eng })
    setEngineVoicesInput((eng.voices || []).map((v) => v.id).join(', '))
    setEditingId(eng.id)
  }

  const testEngine = async (id: string, name: string) => {
    setEngineTesting(id)
    try {
      const ok = await window.api?.ttsTestEngine(id)
      if (ok) showToast('success', `${name} 连接成功`)
      else showToast('error', `${name} 连接失败`)
    } catch (err) {
      showToast('error', `${name} 测试异常：${String(err)}`)
    } finally {
      setEngineTesting(null)
    }
  }

  const saveCustom = async () => {
    if (!engineForm.name || !engineForm.apiUrl) {
      showToast('warning', '名称和 API URL 为必填')
      return
    }
    const voiceIds = engineVoicesInput.split(',').map((s) => s.trim()).filter(Boolean)
    const discoveredVoices = engineForm.voices || []
    const voices = voiceIds.map(
      (id) => discoveredVoices.find((voice) => voice.id === id) || { id, name: id }
    )
    const payload = {
      ...engineForm,
      id: adding ? engineForm.id || `custom-${Date.now()}` : engineForm.id,
      name: engineForm.name,
      enabled: true,
      type: engineForm.type || 'http',
      voices: voices.length > 0 ? voices : undefined
    } as TTSEngineConfig
    if (adding) await window.api?.ttsAddEngine(payload)
    else await window.api?.ttsUpdateEngine(payload)
    setEditingId(null)
    setEngineForm({ type: 'http', name: '', apiUrl: '', apiKey: '', voices: [] })
    setEngineVoicesInput('')
    showToast('success', adding ? '引擎已添加' : '引擎已更新')
    loadEngines()
  }

  return (
    <div className="space-y-5">
      <div>
        <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-200">默认音色</label>
        <VoiceSelector showToast={showToast} />
        <p className="mt-1 text-xs text-gray-400">选择音色会自动切换所属 TTS 引擎。</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 flex items-center justify-between text-xs text-gray-500">
            <span>默认语速</span>
          </span>
          <SettingsSlider
            min={0.5}
            max={3}
            step={0.1}
            value={settings.defaultSpeed}
            display={`${settings.defaultSpeed.toFixed(1)}x`}
            onChange={(val) => {
              setSettings({ defaultSpeed: val })
              setSpeed(val)
            }}
          />
        </label>
        <label className="block">
          <span className="mb-1 flex items-center justify-between text-xs text-gray-500">
            <span>默认音量</span>
          </span>
          <SettingsSlider
            min={0}
            max={1}
            step={0.05}
            value={Math.min(1, settings.defaultVolume)}
            display={`${Math.round(settings.defaultVolume * 100)}%`}
            onChange={(val) => {
              setSettings({ defaultVolume: val })
              setVolume(val)
            }}
          />
          <span className="mt-1 block text-[10px] text-gray-400">播放时可临时增强到 200%</span>
        </label>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-gray-800 dark:text-gray-100">朗读引擎</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingId(null)
                setShowDeploy((v) => !v)
              }}
              className={`${settingsBtnClass} text-primary hover:bg-primary/10`}
            >
              <Download className="h-3 w-3" />
              一键部署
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
          <div className={`${cardClass} mb-3 space-y-2 border-primary/30`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-200">一键部署引擎</span>
              <span className="text-[10px] text-gray-400">支持 curl / Python / JSON</span>
            </div>
            <textarea
              placeholder={`直接粘贴 curl 命令、Python 代码或 JSON 配置…`}
              value={deployJson}
              onChange={(e) => setDeployJson(e.target.value)}
              rows={8}
              className={`${settingsInputClass} resize-y font-mono text-xs`}
              spellCheck={false}
            />
            <div>
              <button
                type="button"
                onClick={() => setDeployTemplateExpanded((v) => !v)}
                className="flex items-center gap-1 text-[11px] text-gray-400 hover:text-gray-600"
              >
                {deployTemplateExpanded ? '▾' : '▸'} 还是手动填 JSON？（展开配置模板）
              </button>
              {deployTemplateExpanded && (
                <pre className="mt-1 overflow-x-auto rounded bg-gray-100 p-2 font-mono text-[10px] leading-relaxed text-gray-500 dark:bg-gray-900 dark:text-gray-400">
{`{
  "name": "引擎名称（必填）",
  "apiUrl": "https://api.example.com/v1/audio/speech（必填）",
  "type": "openai",
  "apiKey": "你的 API Key",
  "requestMethod": "POST",
  "requestTemplate": { "model": "tts-1", "input": "{text}", "voice": "{voice}" },
  "responseAudioField": "audio",
  "responseFormat": "base64",
  "voices": [
    { "id": "voice1", "name": "显示名", "language": "zh-CN", "gender": "female" }
  ]
}`}
                </pre>
              )}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!deployJson.trim()) {
                    showToast('warning', '请先粘贴 curl / Python / JSON 配置')
                    return
                  }
                  setDeployImporting(true)
                  try {
                    const result = await window.api?.ttsImportEngine(deployJson)
                    if (result?.success) {
                      const fmt = result.detectedFormat ? `（识别为 ${result.detectedFormat} 格式）` : ''
                      showToast('success', `引擎「${result.config?.name}」部署成功${fmt}`)
                      setDeployJson('')
                      setShowDeploy(false)
                      loadEngines()
                    } else {
                      showToast('error', result?.error || '部署失败')
                    }
                  } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error)
                    showToast('error', `部署请求失败：${msg}`)
                  } finally {
                    setDeployImporting(false)
                  }
                }}
                disabled={deployImporting}
                className={`${settingsBtnClass} bg-primary text-[rgb(var(--on-primary-rgb))] hover:bg-primary/90 disabled:opacity-50`}
              >
                <Download className="h-3 w-3" />
                {deployImporting ? '部署中...' : '导入部署'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDeploy(false)
                  setDeployJson('')
                }}
                className="px-3 py-1.5 text-xs text-gray-500 hover:underline"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setDeployJson(`curl https://api.example.com/v1/audio/speech \\
  -H "Authorization: Bearer 填入你的 Key" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"tts-1","input":"Hello","voice":"alloy"}'`)
                }}
                className={`${settingsBtnClass} ml-auto border border-gray-200 text-gray-500 dark:border-gray-600`}
              >
                填入模板
              </button>
            </div>
          </div>
        )}

        {!showDeploy && !editingId && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {engines.map((eng) => {
              const plain = isPlainBuiltin(eng.type)
              return (
                <div key={eng.id} className={cardClass}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">
                        {eng.name}
                      </div>
                      {plain ? (
                        <div className="mt-0.5 text-[11px] text-gray-400">内置 · 不用填 Key</div>
                      ) : (
                        <>
                          <div className="mt-0.5 truncate text-[11px] text-gray-500">
                            {typeLabel(eng.type)} · {hostHint(eng.apiUrl)}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-gray-400">{maskKey(eng.apiKey)}</div>
                        </>
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                            settings.ttsEngine === eng.id
                              ? 'bg-primary/10 text-primary'
                              : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-300'
                          }`}
                        >
                          {typeLabel(eng.type)}
                        </span>
                        {settings.ttsEngine === eng.id && (
                          <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            当前
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                      {!plain && (
                        <button
                          type="button"
                          onClick={() => startEdit(eng)}
                          className={`${settingsBtnClass} border border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                        >
                          <Pencil className="h-3 w-3" />
                          编辑
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void testEngine(eng.id, eng.name)}
                        disabled={engineTesting === eng.id}
                        className={`${settingsBtnClass} border border-gray-200 text-gray-600 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300`}
                      >
                        <Zap className="h-3 w-3" />
                        {engineTesting === eng.id ? '…' : '测试'}
                      </button>
                      {!plain && (
                        <button
                          type="button"
                          onClick={async () => {
                            await window.api?.ttsDeleteEngine(eng.id)
                            showToast('success', '引擎已删除')
                            loadEngines()
                          }}
                          className="flex h-7 items-center justify-center rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500"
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

        {(adding || editingCustom) && (
          <div className={`${cardClass} space-y-2.5 border-primary/30`}>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className={`${settingsBtnClass} text-gray-600 hover:bg-gray-100 dark:text-gray-300`}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                返回列表
              </button>
              <span className="text-xs text-gray-400">{adding ? '新增朗读引擎' : '编辑朗读引擎'}</span>
              {adding && (
                <button
                  type="button"
                  onClick={() => {
                    setEngineForm({ ...QWEN_DASHSCOPE_PRESET, apiKey: '', voices: [] })
                    setEngineVoicesInput('')
                  }}
                  className="ml-auto text-[11px] text-primary hover:underline"
                >
                  填入千问 DashScope 模板
                </button>
              )}
              {!adding && editing && (
                <button
                  type="button"
                  onClick={async () => {
                    const curl = await window.api?.ttsExportEngine(editing.id)
                    if (curl) {
                      try {
                        await navigator.clipboard.writeText(curl)
                        showToast('success', 'curl 命令已复制到剪贴板')
                      } catch {
                        setDeployJson(curl)
                        setEditingId(null)
                        setShowDeploy(true)
                        showToast('info', '已填入部署面板，可手动复制')
                      }
                    } else {
                      showToast('error', '导出失败')
                    }
                  }}
                  className="ml-auto rounded p-1 text-gray-400 hover:text-primary"
                  title="导出部署配置"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex gap-1">
              <input
                type="text"
                placeholder="API URL（必填）"
                value={engineForm.apiUrl || ''}
                onChange={(e) => setEngineForm((f) => ({ ...f, apiUrl: e.target.value }))}
                className={`${settingsInputClass} font-mono text-xs`}
              />
              <button
                type="button"
                onClick={async () => {
                  const url = engineForm.apiUrl
                  if (!url) {
                    showToast('warning', '请先输入 API URL')
                    return
                  }
                  setEngineTesting('_probe')
                  try {
                    const probe = await window.api?.ttsProbeEngineUrl(url, engineForm.apiKey)
                    if (probe) {
                      setEngineForm((f) => ({
                        ...f,
                        name: f.name || probe.suggestedName,
                        type: probe.suggestedType
                      }))
                      showToast(
                        'success',
                        `检测到 ${probe.isOpenAICompatible ? 'OpenAI 兼容' : 'HTTP'} 接口，名称建议: ${probe.suggestedName}`
                      )
                    }
                  } catch {
                    showToast('warning', '探测失败')
                  } finally {
                    setEngineTesting(null)
                  }
                }}
                disabled={engineTesting === '_probe'}
                className={`${settingsBtnClass} shrink-0 border border-gray-200 text-gray-500 disabled:opacity-50 dark:border-gray-600`}
              >
                {engineTesting === '_probe' ? '…' : '检测'}
              </button>
            </div>
            <input
              type="text"
              placeholder="引擎名称"
              value={engineForm.name || ''}
              onChange={(e) => setEngineForm((f) => ({ ...f, name: e.target.value }))}
              className={settingsInputClass}
            />
            <select
              value={engineForm.type || 'http'}
              onChange={(e) =>
                setEngineForm((f) => ({ ...f, type: e.target.value as TTSEngineConfig['type'] }))
              }
              className={settingsInputClass}
            >
              <option value="http">HTTP（通用）</option>
              <option value="openai">OpenAI 兼容（/v1/audio/speech）</option>
              <option value="local">本地</option>
            </select>
            <input
              type="password"
              placeholder="API Key（可选）"
              value={engineForm.apiKey || ''}
              onChange={(e) => setEngineForm((f) => ({ ...f, apiKey: e.target.value }))}
              className={settingsInputClass}
            />
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] text-gray-400">音色列表</span>
                <button
                  type="button"
                  onClick={async () => {
                    if (!engineForm.apiUrl) {
                      showToast('warning', '请先填写 API URL')
                      return
                    }
                    setEngineTesting('_discover')
                    try {
                      const result = await window.api?.ttsDiscoverVoicesForConfig({
                        ...engineForm,
                        id: '_probe',
                        name: engineForm.name || '临时探测',
                        enabled: true,
                        type: engineForm.type || 'http'
                      })
                      if (result && result.voices.length > 0) {
                        setEngineVoicesInput(result.voices.map((v) => v.id).join(', '))
                        setEngineForm((f) => ({ ...f, voices: result.voices }))
                        showToast('success', `自动发现 ${result.voices.length} 个音色`)
                      } else {
                        showToast('warning', result?.error || '未发现音色，请手动输入')
                      }
                    } catch (error) {
                      const msg = error instanceof Error ? error.message : String(error)
                      showToast('warning', `音色发现失败：${msg}`)
                    } finally {
                      setEngineTesting(null)
                    }
                  }}
                  disabled={engineTesting === '_discover'}
                  className="text-[11px] text-primary hover:underline disabled:opacity-50"
                >
                  {engineTesting === '_discover' ? '发现中…' : '自动发现'}
                </button>
              </div>
              <input
                type="text"
                placeholder="音色 ID（逗号分隔）"
                value={engineVoicesInput}
                onChange={(e) => setEngineVoicesInput(e.target.value)}
                className={`${settingsInputClass} text-xs`}
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void saveCustom()}
                className={`${settingsBtnClass} bg-primary text-[rgb(var(--on-primary-rgb))] hover:bg-primary/90`}
              >
                {adding ? '保存' : '保存修改'}
              </button>
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="px-3 py-1 text-xs text-gray-500 hover:underline"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
