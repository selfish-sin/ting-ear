import AiSettingsPanel from './AiSettingsPanel'
import TtsSettingsPanel from './TtsSettingsPanel'
import { SettingsPageHeader } from './primitives'
import type { SettingsToast } from './types'
import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings } from '../../aiSettings'

interface Props {
  showToast: SettingsToast
}

export default function ModelsSettingsPage({ showToast }: Props) {
  const { settings, setSettings } = useSettingsStore()

  return (
    <div>
      <SettingsPageHeader
        title="模型"
        description="对话/辅助引擎、嵌入模型、朗读。大纲生成走辅助引擎；嵌入只负责把书变成向量，不要填对话模型名。"
      />
      <AiSettingsPanel
        section="models"
        value={mergeAiSettings(settings.ai)}
        onChange={(ai) => setSettings({ ai })}
      />
      <div data-settings-anchor="tts" className="mt-6 border-t border-gray-200/80 pt-5 dark:border-gray-700">
        <h4 className="mb-2.5 text-sm font-medium text-gray-800 dark:text-gray-100">朗读</h4>
        <p className="mb-3 text-[11px] leading-relaxed text-gray-400">
          默认音色、朗读引擎与自定义引擎配置。选音色会自动切到对应引擎。
        </p>
        <TtsSettingsPanel showToast={showToast} />
      </div>
    </div>
  )
}
