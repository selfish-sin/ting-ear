import { useSettingsStore } from '../../stores/settingsStore'
import { mergeAiSettings } from '../../aiSettings'
import AiSettingsPanel from './AiSettingsPanel'
import { SettingsPageHeader } from './primitives'

export default function ToolsSettingsPage() {
  const { settings, setSettings } = useSettingsStore()
  return (
    <div>
      <SettingsPageHeader
        title="工具"
        description="出门能问谁：网页、论文、以及 MCP 自定义服务。书存在哪请去「知识库」。"
      />
      <AiSettingsPanel
        section="tools"
        value={mergeAiSettings(settings.ai)}
        onChange={(ai) => setSettings({ ai })}
      />
    </div>
  )
}
