import type { AiSettings } from '../../global'
import ModelsSection from './ai/ModelsSection'
import ChatSection from './ai/ChatSection'
import ToolsSection from './ai/ToolsSection'
import KbSection from './ai/KbSection'

export type AiSettingsSection = 'models' | 'chat' | 'tools' | 'kb'

interface AiSettingsPanelProps {
  value: AiSettings
  onChange: (value: AiSettings) => void
  /** 设置壳按页切开；缺省=模型（兼容旧测试只渲引擎列表） */
  section?: AiSettingsSection
}

export default function AiSettingsPanel({ value, onChange, section = 'models' }: AiSettingsPanelProps) {
  return (
    <div className="space-y-3">
      {section === 'models' && <ModelsSection value={value} onChange={onChange} />}
      {section === 'tools' && <ToolsSection value={value} onChange={onChange} />}
      {section === 'chat' && <ChatSection value={value} onChange={onChange} />}
      {section === 'kb' && <KbSection value={value} onChange={onChange} />}
    </div>
  )
}
