import { useState } from 'react'
import { Zap } from 'lucide-react'
import type { AiSettings } from '../../../global'
import { SettingsSwitch, settingsBtnClass } from '../primitives'
import { cardClass, hostHint, statusDot, toolOn } from './shared'
import type { AsyncState } from './shared'

interface Props {
  value: AiSettings
  onChange: (value: AiSettings) => void
}

export default function KbSection({ value, onChange }: Props) {
  const [nmemTest, setNmemTest] = useState<AsyncState>({ status: 'idle' })

  const updateNmem = (partial: Partial<AiSettings['nmem']>) => {
    onChange({ ...value, nmem: { ...value.nmem, ...partial } })
  }

  const updateRetrieval = (partial: Partial<AiSettings['retrieval']>) => {
    onChange({ ...value, retrieval: { ...value.retrieval, ...partial } })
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

  return (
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
  )
}
