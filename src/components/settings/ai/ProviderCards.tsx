/**
 * 搜索源卡片列表（**注册表驱动**）。
 *
 * 关键约束：这里**没有**任何 `if (id === 'tavily')` 之类的按源分支。
 * 新增一个搜索源只需要在 `src/searchProviders.ts` 加一条元数据 +
 * `electron/services/search/providers/` 加一个适配器，本组件自动多出一张卡
 * （含 Key 框、额度说明、状态徽标、测试按钮、申请入口）。
 * 源特有的控件通过**声明式插槽**表达：`scrapeOption`（成本开关）、
 * `engineSelect`（子渠道下拉），新增源复用现有插槽即可。
 */
import { useState } from 'react'
import { ArrowDown, ArrowUp, Download, Eye, EyeOff, ExternalLink, Upload, Zap } from 'lucide-react'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import type { AiSettings } from '../../../global'
import {
  SEARCH_PROVIDERS,
  moveProvider,
  providerStatusLabels,
  resolveProviderOrder,
  type ProviderStatus,
  type ChannelId,
  type SearchProviderMeta,
  type SelectSlotSpec
} from '../../../searchProviders'
import { settingsBtnClass } from '../primitives'
import ProviderHealthPanel from './ProviderHealthPanel'
import CustomChannelEditor from './CustomChannelEditor'

/** 单源探测状态（与主进程 `ProviderStatus` 对齐） */
export interface ProviderProbeState {
  status: 'loading' | ProviderStatus
  message?: string
  hint?: string
  creditsUsed?: number
  samples?: string[]
}

export interface ProviderCardsProps {
  value: AiSettings
  onUpdate: (partial: Partial<AiSettings['webSearch']>) => void
  probe: Record<string, ProviderProbeState>
  onProbe: (id: ChannelId) => void
  onProbeAll: () => void
  probingAll: boolean
}

const TONE_CLASS: Record<string, string> = {
  ok: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  warn: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  bad: 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300',
  idle: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
}

/** 该源声明的全部下拉插槽（按固定顺序渲染：子渠道/模型 → 档位） */
function selectSlots(meta: SearchProviderMeta): SelectSlotSpec[] {
  return [meta.engineSelect, meta.modeSelect].filter((s): s is SelectSlotSpec => Boolean(s))
}

/**
 * 按插槽声明的字段名读写 `webSearch`。
 * 这里是「去硬编码」的关键：组件不认识 `doubaoModel` / `doubaoMode` / `firecrawlScrape`，
 * 只认 `meta.slot.settingKey`——新增带下拉或开关的源不需要改本文件的任何一行。
 */
function readSlot(webSearch: AiSettings['webSearch'] | undefined, key: string): unknown {
  const bag = webSearch as Record<string, unknown> | undefined
  return bag ? bag[key] : undefined
}

function Badge({ meta, status }: { meta: SearchProviderMeta; status: ProviderStatus }) {
  const labels = providerStatusLabels(meta, status)
  return (
    <span
      className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${TONE_CLASS[labels.tone] || TONE_CLASS.idle}`}
    >
      {labels.badge}
    </span>
  )
}
function ProviderCard({
  meta,
  value,
  onUpdate,
  state,
  onProbe,
  order,
  onMove
}: {
  meta: SearchProviderMeta
  value: AiSettings
  onUpdate: ProviderCardsProps['onUpdate']
  state?: ProviderProbeState
  onProbe: ProviderCardsProps['onProbe']
  /** 当前展示顺序（源 id 列表），用于判定首尾禁用 */
  order: ChannelId[]
  onMove: (id: ChannelId, direction: 'up' | 'down') => void
}) {
  const index = order.indexOf(meta.id)
  const canMoveUp = index > 0
  const canMoveDown = index >= 0 && index < order.length - 1
  const [showKey, setShowKey] = useState(false)
  const config = value.webSearch?.providers?.[meta.id] || {}
  const status: ProviderStatus = state ? (state.status === 'loading' ? 'unknown' : state.status) : 'unknown'
  const labels = providerStatusLabels(meta, status)
  const retired = meta.status === 'retired'
  const hint = state?.hint || labels.hint || meta.retiredNote

  const setProvider = (partial: { apiKey?: string; baseUrl?: string; enabled?: boolean }) => {
    onUpdate({
      providers: {
        ...(value.webSearch?.providers || {}),
        [meta.id]: { ...config, ...partial }
      }
    })
  }

  return (
    <div
      className={`space-y-1.5 rounded-lg border p-2 dark:border-gray-700 ${
        retired ? 'border-gray-200 bg-gray-50/60 dark:border-gray-700 dark:bg-gray-900/30' : 'border-gray-100 dark:border-gray-700'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-gray-700 dark:text-gray-200">{meta.label}</span>
        <Badge meta={meta} status={retired ? 'retired' : status} />
        {state?.status === 'loading' && <span className="text-[10px] text-gray-400">测试中…</span>}
        <span className="ml-auto flex items-center gap-2 text-[10px] text-gray-400">
          {meta.keyUrl && (
            <a
              href={meta.keyUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 hover:text-gray-600 dark:hover:text-gray-200"
            >
              申请 Key <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
          <a
            href={meta.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 hover:text-gray-600 dark:hover:text-gray-200"
          >
            文档 <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </span>
      </div>

      <p className="text-[10px] leading-relaxed text-gray-500 dark:text-gray-400">
        {meta.description}
        <br />
        {meta.quota.freeNote}
        {meta.quota.resetNote ? `（${meta.quota.resetNote}）` : ''} · {meta.quota.unitCost}
      </p>

      {meta.auth !== 'none' && (
        <div className="relative">
          <input
            type={showKey ? 'text' : 'password'}
            autoComplete="off"
            value={config.apiKey || ''}
            onChange={(e) => setProvider({ apiKey: e.target.value })}
            placeholder={
              meta.worksWithoutKey ? `${meta.label} API Key（可留空，限速更低）` : `${meta.label} API Key`
            }
            className="field-input pr-8"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={() => setShowKey((v) => !v)}
            className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-gray-400"
          >
            {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}

      {meta.needsBaseUrl && (
        <input
          type="text"
          value={config.baseUrl || meta.defaultBaseUrl}
          onChange={(e) => setProvider({ baseUrl: e.target.value })}
          placeholder={meta.defaultBaseUrl}
          className="field-input"
          spellCheck={false}
        />
      )}
      {/* 声明式插槽：下拉（智谱引擎 / 豆包模型 / 豆包档位…）——按 meta.settingKey 读写，无按源硬编码 */}
      {selectSlots(meta).map((slot) => (
        <label key={slot.settingKey} className="block">
          <span className="mb-1 block text-[10px] font-medium text-gray-500">{slot.label}</span>
          <select
            value={String(readSlot(value.webSearch, slot.settingKey) || slot.options[0]?.value || '')}
            onChange={(e) => onUpdate({ [slot.settingKey]: e.target.value } as never)}
            className="field-input"
          >
            {slot.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      ))}

      {/* 声明式插槽：成本敏感开关（抓正文按页计费，默认关）——同样按 settingKey 读写 */}
      {meta.scrapeOption && (
        <label className="flex items-start gap-2 text-[10px] text-gray-600 dark:text-gray-300">
          <input
            type="checkbox"
            checked={readSlot(value.webSearch, meta.scrapeOption.settingKey) === true}
            onChange={(e) => onUpdate({ [meta.scrapeOption!.settingKey]: e.target.checked } as never)}
            className="mt-0.5"
          />
          <span>
            {meta.scrapeOption.label}
            <span className="ml-1 text-amber-600 dark:text-amber-400">{meta.scrapeOption.costNote}</span>
          </span>
        </label>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onProbe(meta.id)}
          disabled={state?.status === 'loading'}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <Zap className="h-3 w-3" />
          测试连接
        </button>
        {/* 排序控件：写回各源自己的 priority（顺序算法仍在注册表单点） */}
        <span className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onMove(meta.id, 'up')}
            disabled={!canMoveUp}
            aria-label={`上移 ${meta.label}`}
            title="上移（自动切换时更早被尝试）"
            className="rounded border border-gray-200 px-1 py-0.5 text-gray-500 disabled:opacity-30 dark:border-gray-600 dark:text-gray-400"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => onMove(meta.id, 'down')}
            disabled={!canMoveDown}
            aria-label={`下移 ${meta.label}`}
            title="下移（自动切换时更晚被尝试）"
            className="rounded border border-gray-200 px-1 py-0.5 text-gray-500 disabled:opacity-30 dark:border-gray-600 dark:text-gray-400"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
        </span>
        {meta.auth !== 'none' && (
          <label className="flex items-center gap-1 text-[10px] text-gray-500">
            <input
              type="checkbox"
              checked={config.enabled !== false}
              onChange={(e) => setProvider({ enabled: e.target.checked })}
            />
            启用
          </label>
        )}
        {state?.message && (
          <span
            className={`text-[10px] ${
              state.status === 'ready'
                ? 'text-emerald-600'
                : state.status === 'rate-limited' || state.status === 'low-quality'
                  ? 'text-amber-600'
                  : 'text-red-500'
            }`}
          >
            {state.message}
          </span>
        )}
      </div>

      {hint && state?.status !== 'ready' && (
        <p className="text-[10px] leading-relaxed text-gray-400 dark:text-gray-500">{hint}</p>
      )}
    </div>
  )
}
/**
 * 源卡片列表：顶部「全部测试」+ 后端顺序说明，下面按注册表顺序列出所有源；
 * `status: 'retired'` 的源进「已停用渠道」折叠区（配置与代码都保留）。
 */
export default function ProviderCards(props: ProviderCardsProps) {
  const { value, onUpdate, probe, onProbe, onProbeAll, probingAll } = props
  const retired = SEARCH_PROVIDERS.filter((m) => m.status === 'retired')
  const [bundleNote, setBundleNote] = useState('')
  const [confirm, setConfirm] = useState<{
    title: string
    description: string
    confirmLabel: string
    danger?: boolean
    onConfirm: () => void
  } | null>(null)

  const configs = value.webSearch?.providers || {}
  const customChannels = value.webSearch?.customChannels || []
  const channels = customChannels
  // 顺序单点：`resolveProviderOrder` 同时决定 UI 展示顺序与真实 auto 链顺序，
  // 两侧不会漂移（改一处即可）；用户手写 priority 与自定义渠道也照样生效。
  const ordered = resolveProviderOrder(configs, customChannels)
  const orderIds = ordered.map((m) => m.id)

  const handleMove = (id: ChannelId, direction: 'up' | 'down') => {
    onUpdate({ providers: moveProvider(configs, id, direction, customChannels) })
  }

  /**
   * 导出：文件里**必然含明文 API Key**（备份的意义就在这），
   * 所以必须显式确认，不能静默写盘。
   */
  const handleExport = () => {
    setConfirm({
      title: '导出渠道配置',
      description: '导出文件包含各渠道的明文 API Key，请妥善保管，不要发给他人或上传到公开位置。',
      confirmLabel: '仍要导出',
      onConfirm: async () => {
        setConfirm(null)
        const res = await window.api?.exportWebSearchChannels?.()
        setBundleNote(res?.success ? `已导出到 ${res.filePath || '所选位置'}` : (res?.error || '导出失败'))
      }
    })
  }

  /**
   * 导入：主进程只校验并回传（不落盘），这里确认后才合并进当前表单——
   * 沿用设置页「未点保存不写盘」的语义，不会覆盖用户还没看清的内容。
   */
  const handleImport = async () => {
    const res = await window.api?.importWebSearchChannels?.()
    if (!res?.success || !res.channels) {
      setBundleNote(res?.error || '导入失败')
      return
    }
    const count = res.restored ?? 0
    setConfirm({
      title: '导入渠道配置',
      description: `将用文件中的 ${count} 个渠道覆盖当前的渠道配置（Key、接口地址、启用状态与顺序）。确认后请先核对，再点保存生效。`,
      confirmLabel: '覆盖并合并',
      danger: true,
      onConfirm: () => {
        setConfirm(null)
        const channels = res.channels!
        onUpdate({
          providers: channels.providers,
          ...(channels.customChannels ? { customChannels: channels.customChannels } : {}),
          ...(channels.backend ? { backend: channels.backend as never } : {}),
          ...(typeof channels.firecrawlScrape === 'boolean'
            ? { firecrawlScrape: channels.firecrawlScrape }
            : {}),
          ...(channels.doubaoModel ? { doubaoModel: channels.doubaoModel } : {}),
          ...(channels.doubaoMode ? { doubaoMode: channels.doubaoMode as never } : {})
        })
        setBundleNote(`已合并 ${count} 个渠道，检查无误后保存`)
      }
    })
  }

  const renderCard = (meta: SearchProviderMeta) => (
    <ProviderCard
      key={meta.id}
      meta={meta}
      value={value}
      onUpdate={onUpdate}
      state={probe[meta.id]}
      onProbe={onProbe}
      order={orderIds}
      onMove={handleMove}
    />
  )

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onProbeAll}
          disabled={probingAll}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <Zap className="h-3 w-3" />
          {probingAll ? '测试中…' : '全部测试'}
        </button>
        <span className="text-[10px] text-gray-500 dark:text-gray-400">
          自动切换顺序：
          {ordered.map((m, i) => (
            <span key={m.id}>
              {i > 0 && <span className="mx-0.5">→</span>}
              <span className={m.status === 'retired' ? 'opacity-50' : undefined}>
                {m.label.replace(/（.*?）/g, '')}
              </span>
            </span>
          ))}
          （额度或 Key 失效会自动跳到下一个）
        </span>
      </div>

      {ordered.filter((m) => m.status !== 'retired').map(renderCard)}

      {retired.length > 0 && (
        <details className="group rounded-lg border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/30">
          <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
            已停用渠道（{retired.map((m) => m.label.replace(/（.*?）/g, '')).join('、')}）
          </summary>
          <div className="space-y-2 px-2.5 pb-2.5 pt-1">{retired.map(renderCard)}</div>
        </details>
      )}

      {/* 渠道配置导出 / 导入：换机与备份用；两者都要先确认，见 handleExport/handleImport */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleExport}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <Download className="h-3 w-3" />
          导出渠道配置
        </button>
        <button
          type="button"
          onClick={() => void handleImport()}
          className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
        >
          <Upload className="h-3 w-3" />
          导入渠道配置
        </button>
        {bundleNote && <span className="text-[10px] text-gray-500">{bundleNote}</span>}
      </div>

      {/* 自定义渠道：注册表之外的能力，用户运行时增删（与内置渠道同等待遇） */}
      <details className="rounded-lg border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/30">
        <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
          自定义渠道（{channels.length}）
        </summary>
        <div className="px-2.5 pb-2.5 pt-1">
          <CustomChannelEditor
            value={value}
            onChange={onUpdate}
            probe={probe}
            onProbe={onProbe}
          />
        </div>
      </details>

      {/* 健康看板：只读进程内熔断状态（不打网络），并提供免重启的清除入口 */}
      <details className="rounded-lg border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-900/30">
        <summary className="cursor-pointer select-none px-2.5 py-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
          渠道健康与熔断状态
        </summary>
        <div className="px-2.5 pb-2.5 pt-1">
          <ProviderHealthPanel
            providers={(value.webSearch?.providers || {}) as Record<string, { enabled?: boolean; apiKey?: string }>}
          />
        </div>
      </details>

      {/* 导出/导入确认：两者都会触及明文 Key，必须显式确认（项目规定无 window.confirm） */}
      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.title || ''}
        description={confirm?.description}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        onConfirm={() => confirm?.onConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  )
}

