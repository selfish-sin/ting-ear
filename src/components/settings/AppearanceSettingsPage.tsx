import { useSettingsStore } from '../../stores/settingsStore'
import BackgroundSettingsPanel from './BackgroundSettingsPanel'
import {
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSegmented,
  SettingsSlider,
  SettingsSwitch
} from './primitives'
import type { SettingsToast } from './types'

interface Props {
  showToast: SettingsToast
}

export default function AppearanceSettingsPage({ showToast }: Props) {
  const { settings, setSettings, setAlwaysOnTop, setFloatingBallEnabled, setTheme, setOpacity, setFontSize } =
    useSettingsStore()

  return (
    <div>
      <SettingsPageHeader title="外观" description="日夜只管文字深浅。背景图和底层色在下面单独配。" />

      <SettingsSection id="theme" title="日夜">
        <SettingsRow label="主题" description="不挡背景图">
          <SettingsSegmented
            value={settings.theme}
            onChange={setTheme}
            options={[
              { value: 'light', label: '浅色' },
              { value: 'dark', label: '深色' },
              { value: 'system', label: '跟随系统' }
            ]}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection id="type" title="文字">
        <SettingsRow label="正文字号">
          <SettingsSlider
            min={14}
            max={24}
            step={1}
            value={settings.fontSize.body}
            display={`${settings.fontSize.body}px`}
            onChange={(v) => setFontSize(v, settings.fontSize.title)}
          />
        </SettingsRow>
        <SettingsRow label="书名字号">
          <SettingsSlider
            min={16}
            max={28}
            step={1}
            value={settings.fontSize.title}
            display={`${settings.fontSize.title}px`}
            onChange={(v) => setFontSize(settings.fontSize.body, v)}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection id="window" title="窗口">
        <SettingsRow label="窗口透明度">
          <SettingsSlider
            min={0.4}
            max={1}
            step={0.05}
            value={settings.windowOpacity}
            display={`${Math.round(settings.windowOpacity * 100)}%`}
            onChange={setOpacity}
          />
        </SettingsRow>
        <SettingsRow label="窗口置顶">
          <SettingsSwitch on={settings.windowAlwaysOnTop} onChange={setAlwaysOnTop} label="窗口置顶" />
        </SettingsRow>
        <SettingsRow label="显示悬浮窗">
          <SettingsSwitch
            on={settings.floatingBallEnabled}
            onChange={setFloatingBallEnabled}
            label="显示悬浮窗"
          />
        </SettingsRow>
        <SettingsRow label="启动时恢复上次阅读">
          <SettingsSwitch
            on={settings.autoResume === true}
            onChange={(v) => setSettings({ autoResume: v })}
            label="启动时恢复上次阅读"
          />
        </SettingsRow>
      </SettingsSection>

      <BackgroundSettingsPanel showToast={showToast} />
    </div>
  )
}
