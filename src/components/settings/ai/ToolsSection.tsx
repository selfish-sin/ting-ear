import { useState } from 'react'
import { Eye, EyeOff, Globe, GraduationCap, Plus, RefreshCw, Zap } from 'lucide-react'
import type { AiMcpServerConfig, AiSettings } from '../../../global'
import { SEARCH_PROVIDERS, type ProviderStatus, type SearchProviderId } from '../../../searchProviders'
import ProviderCards from './ProviderCards'
import { SettingsSwitch, settingsBtnClass } from '../primitives'
import { cardClass } from './shared'
import type { AsyncState } from './shared'

/** 搜索源测试状态：结构化（状态 + 处置建议），徽标与提示行都从这里渲染 */
type SearchProbeState = {
  status: 'loading' | ProviderStatus
  message?: string
  hint?: string
}

interface Props {
  value: AiSettings
  onChange: (value: AiSettings) => void
}

export default function ToolsSection({ value, onChange }: Props) {
  const [showKeys, setShowKeys] = useState<Set<string>>(new Set())
  const [mcpProbe, setMcpProbe] = useState<Record<string, AsyncState>>({})
  const [mcpListState, setMcpListState] = useState<AsyncState & { tools?: string[] }>({
    status: 'idle'
  })
  /** 搜索渠道测试状态：key = WebSearchProbeBackend */
  const [wsProbe, setWsProbe] = useState<Record<string, SearchProbeState>>({})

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

  /** 把主进程返回的结构化诊断转成卡片徽标 + 提示行 */
  const probeStateFrom = (r: {
    ok: boolean
    status?: ProviderStatus
    httpStatus?: number
    code?: string
    hint?: string
    creditsUsed?: number
    resultCount: number
    durationMs: number
    samples: string[]
  }): SearchProbeState => {
    const status = r.status || (r.ok ? 'ready' : 'failed')
    const credits = r.creditsUsed != null ? ` · ${r.creditsUsed} credits` : ''
    const sample = r.samples[0] ? `：${r.samples[0].slice(0, 20)}` : ''
    if (status === 'ready' && r.resultCount === 0) {
      return {
        status: 'ready',
        message: `连通但 0 条（${r.durationMs}ms）${credits}`,
        hint: '测试词无命中，不代表源不可用'
      }
    }
    if (status === 'ready') {
      return {
        status: 'ready',
        message: `可用 · ${r.resultCount} 条 · ${r.durationMs}ms${credits}${sample}`,
        hint: ''
      }
    }
    return {
      status,
      message: '',
      hint: r.hint || (r.code ? `失败码 ${r.code}${r.httpStatus ? `（HTTP ${r.httpStatus}）` : ''}` : '探测失败')
    }
  }

  /** 搜索源测试：把表单当前值（含未保存的 Key）交给主进程真打一次检索 */
  const probeChannel = async (backend: SearchProviderId | 'all' | 'semantic-scholar' | 'sciverse') => {
    setWsProbe((prev) => ({ ...prev, [backend]: { status: 'loading' } }))
    try {
      const result = await window.api?.aiWebSearchTest?.({ settings: value, backend })
      if (!result) {
        setWsProbe((prev) => ({
          ...prev,
          [backend]: { status: 'failed', hint: '测试通道不可用（需重启应用）' }
        }))
        return
      }
      if (backend === 'all') {
        const rows = result.all || []
        setWsProbe((prev) => {
          const next = { ...prev }
          for (const row of rows) next[row.providerId] = probeStateFrom(row)
          next.all = {
            status: 'ready',
            message: `全部测试完成：${rows.filter((x) => x.ok).length}/${rows.length} 个源可用`
          }
          return next
        })
        return
      }
      setWsProbe((prev) => ({ ...prev, [backend]: probeStateFrom(result) }))
    } catch (error) {
      setWsProbe((prev) => ({
        ...prev,
        [backend]: {
          status: 'failed',
          hint: error instanceof Error ? error.message : String(error)
        }
      }))
    }
  }

  const probeAllChannels = () => probeChannel('all')

  /**
   * 论文源（Semantic Scholar / SciVerse）的测试按钮。
   * 它们不在搜索源注册表内（独立链路），所以单独走这个入口；
   * 搜索源的测试按钮由 `ProviderCards` 自行渲染。
   */
  const renderAcademicProbe = (backend: 'semantic-scholar' | 'sciverse') => {
    const state = wsProbe[backend]
    const tone =
      state?.status === 'ready'
        ? 'text-emerald-600'
        : state?.status === 'rate-limited'
          ? 'text-amber-600'
          : 'text-red-500'
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void probeChannel(backend)}
          disabled={state?.status === 'loading'}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <Zap className="h-3 w-3" />
          测试连接
        </button>
        {state?.status === 'loading' && <span className="text-[10px] text-gray-400">测试中…</span>}
        {state && state.status !== 'loading' && (
          <span className={`text-[10px] ${state.status === 'ready' ? tone : 'text-gray-500'}`}>
            {state.message || state.hint}
          </span>
        )}
      </div>
    )
  }

  return (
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
                    <option value="auto">自动切换（按下方顺序，跳过不可用）</option>
                    {SEARCH_PROVIDERS.map((meta) => (
                      <option key={meta.id} value={meta.id}>
                        {meta.label}
                      </option>
                    ))}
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

              {/* 搜索源卡片：注册表驱动 —— 新增源自动出现，无按源硬编码 */}
              <ProviderCards
                value={value}
                onUpdate={updateWebSearch}
                probe={wsProbe}
                onProbe={(id) => void probeChannel(id)}
                onProbeAll={() => void probeAllChannels()}
                probingAll={wsProbe.all?.status === 'loading'}
              />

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
                  className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-gray-400"
                >
                  {showKeys.has('s2-key') ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              {renderAcademicProbe('semantic-scholar')}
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
                    className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-gray-400"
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
                {renderAcademicProbe('sciverse')}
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
  )
}
