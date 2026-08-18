import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings } from '../../aiSettings'
import AiSettingsPanel from './AiSettingsPanel'
import KbSettingsPanel from './KbSettingsPanel'
import { SettingsPageHeader } from './primitives'
import type { SettingsToast } from './types'

interface Props {
  showToast: SettingsToast
}

export default function KbSettingsPage({ showToast }: Props) {
  const { settings, setSettings } = useSettingsStore()
  return (
    <div>
      <SettingsPageHeader
        title="知识库"
        description="远程知识库地址和每本书的同步看板。嵌入模型在「模型」页。"
      />
      <AiSettingsPanel
        section="kb"
        value={mergeAiSettings(settings.ai)}
        onChange={(ai) => setSettings({ ai })}
      />
      <div data-settings-anchor="kb-board" className="mt-6 border-t border-gray-200/80 pt-5 dark:border-gray-700">
        <h4 className="mb-2.5 text-sm font-medium text-gray-800 dark:text-gray-100">同步看板</h4>
        <KbSettingsPanel showToast={showToast} />
      </div>
    </div>
  )
}
