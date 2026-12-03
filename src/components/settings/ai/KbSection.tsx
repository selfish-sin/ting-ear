import type { AiSettings } from '../../../global'
import { SettingsSwitch } from '../primitives'
import { cardClass, toolOn } from './shared'

interface Props {
  value: AiSettings
  onChange: (value: AiSettings) => void
}

export default function KbSection({ value, onChange }: Props) {
  const updateRetrieval = (partial: Partial<AiSettings['retrieval']>) => {
    onChange({ ...value, retrieval: { ...value.retrieval, ...partial } })
  }

  return (
    <section className="space-y-3">
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <span className={`rounded-md px-2 py-1 text-center text-[10px] font-medium ${toolOn(value.retrieval.enabled)}`}>
          书内检索 {value.retrieval.enabled ? '开' : '关'}
        </span>
        <span className={`rounded-md px-2 py-1 text-center text-[10px] font-medium ${toolOn(Boolean(value.embedding.baseUrl))}`}>
          本地向量 {value.embedding.baseUrl ? '已配' : '未配'}
        </span>
      </div>

      <div className={cardClass} data-settings-anchor="kb-retrieval">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-fg">书内检索总开关</div>
            <div className="text-[10px] text-fg-subtle">关闭后对话不再查知识库（仍可用本章正文）</div>
          </div>
          <SettingsSwitch
            on={value.retrieval.enabled}
            onChange={(v) => updateRetrieval({ enabled: v })}
            label="书内检索总开关"
          />
        </div>
      </div>

      <p className="text-[11px] text-fg-subtle">
        嵌入模型在「模型」页配置
        {value.embedding.model ? `（当前 ${value.embedding.model}）` : '（尚未配置）'}
        。换模型后请在下方重建向量库。
      </p>
    </section>
  )
}
