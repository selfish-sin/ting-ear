import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings } from '../../aiSettings'
import AiSettingsPanel from './AiSettingsPanel'
import { SettingsPageHeader } from './primitives'

export default function ChatSettingsPage() {
  const { settings, setSettings } = useSettingsStore()
  return (
    <div>
      <SettingsPageHeader
        title="对话"
        description="模型怎么答：先选工具模式，再决定每轮带多少上下文和提示词。"
      />
      <AiSettingsPanel
        section="chat"
        value={mergeAiSettings(settings.ai)}
        onChange={(ai) => setSettings({ ai })}
      />
    </div>
  )
}
