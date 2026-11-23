import AiSettingsPanel from './AiSettingsPanel'
import TtsSettingsPanel from './TtsSettingsPanel'
import AsrSettingsPanel from './AsrSettingsPanel'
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
        description="对话/小任务/深度任务三档引擎、嵌入模型、朗读与语音识别。大纲与索引走深度任务引擎；嵌入只负责把书变成向量，不要填对话模型名。"
      />
      <AiSettingsPanel
        section="models"
        value={mergeAiSettings(settings.ai)}
        onChange={(ai) => setSettings({ ai })}
      />
      <div data-settings-anchor="tts" className="mt-6 border-t border-line/80 pt-5 ">
        <h4 className="mb-2.5 text-sm font-medium text-fg">朗读</h4>
        <p className="mb-3 text-[11px] leading-relaxed text-fg-subtle">
          默认音色、朗读引擎与自定义引擎配置。选音色会自动切到对应引擎。
        </p>
        <TtsSettingsPanel showToast={showToast} />
      </div>
      <div data-settings-anchor="asr" className="mt-6 border-t border-line/80 pt-5">
        <h4 className="mb-2.5 text-sm font-medium text-fg">语音识别</h4>
        <p className="mb-3 text-[11px] leading-relaxed text-fg-subtle">
          朗读伴读的口述转写引擎。首版内置硅基流动「星辰」；可添加 OpenAI 兼容或通用 HTTP 引擎，本地引擎预留。
        </p>
        <AsrSettingsPanel showToast={showToast} />
      </div>
    </div>
  )
}
