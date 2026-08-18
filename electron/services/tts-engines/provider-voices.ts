import type { TTSVoice, TTSEngineConfig } from './adapter'

export interface ProviderVoiceContext {
  apiUrl?: string
  requestTemplate?: Record<string, unknown>
  type?: TTSEngineConfig['type']
}

interface ProviderVoicePreset {
  id: string
  voices: TTSVoice[]
  matches: (context: ProviderVoiceContext) => boolean
}

const OPENAI_TTS_VOICES: TTSVoice[] = [
  { id: 'alloy', name: 'Alloy', description: '中性 · 英文', language: 'en-US' },
  { id: 'ash', name: 'Ash', description: '男声 · 英文', gender: 'male', language: 'en-US' },
  { id: 'ballad', name: 'Ballad', description: '男声 · 英文', gender: 'male', language: 'en-US' },
  { id: 'coral', name: 'Coral', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'echo', name: 'Echo', description: '男声 · 英文', gender: 'male', language: 'en-US' },
  { id: 'fable', name: 'Fable', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'nova', name: 'Nova', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'onyx', name: 'Onyx', description: '男声 · 英文', gender: 'male', language: 'en-US' },
  { id: 'sage', name: 'Sage', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'shimmer', name: 'Shimmer', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'verse', name: 'Verse', description: '男声 · 英文', gender: 'male', language: 'en-US' },
  { id: 'marin', name: 'Marin', description: '女声 · 英文', gender: 'female', language: 'en-US' },
  { id: 'cedar', name: 'Cedar', description: '男声 · 英文', gender: 'male', language: 'en-US' }
]

/** 阿里云百炼 DashScope 千问 TTS（qwen3-tts-flash 等）音色，原内置 QwenAdapter 迁移而来 */
const QWEN_TTS_VOICES: TTSVoice[] = [
  { id: 'Cherry', name: '芊悦', description: '女声 阳光亲切', gender: 'female', language: 'zh-CN' },
  { id: 'Serena', name: '苏瑶', description: '女声 温柔', gender: 'female', language: 'zh-CN' },
  { id: 'Ethan', name: '晨煦', description: '男声 阳光活力', gender: 'male', language: 'zh-CN' },
  { id: 'Chelsie', name: '千雪', description: '女声 二次元', gender: 'female', language: 'zh-CN' },
  { id: 'Momo', name: '茉兔', description: '女声 撒娇搞怪', gender: 'female', language: 'zh-CN' },
  { id: 'Vivian', name: '十三', description: '女声 拽酷可爱', gender: 'female', language: 'zh-CN' },
  { id: 'Moon', name: '月白', description: '男声 率性帅气', gender: 'male', language: 'zh-CN' },
  { id: 'Maia', name: '四月', description: '女声 知性温柔', gender: 'female', language: 'zh-CN' },
  { id: 'Kai', name: '凯', description: '男声 磁性', gender: 'male', language: 'zh-CN' },
  { id: 'Andre', name: '安德雷', description: '男声 沉稳', gender: 'male', language: 'zh-CN' },
  { id: 'Stella', name: '少女阿月', description: '甜美女声', gender: 'female', language: 'zh-CN' },
  { id: 'Nofish', name: '不吃鱼', description: '男声', gender: 'male', language: 'zh-CN' },
  { id: 'Bella', name: '萌宝', description: '小萝莉', gender: 'female', language: 'zh-CN' },
  { id: 'Jennifer', name: '詹妮弗', description: '美语女声', gender: 'female', language: 'en-US' },
  { id: 'Ryan', name: '甜茶', description: '男声 戏感强', gender: 'male', language: 'zh-CN' },
  { id: 'Katerina', name: '卡捷琳娜', description: '御姐', gender: 'female', language: 'zh-CN' },
  { id: 'Aiden', name: '艾登', description: '美语男声', gender: 'male', language: 'en-US' },
  { id: 'Mia', name: '乖小妹', description: '女声 温顺', gender: 'female', language: 'zh-CN' },
  { id: 'Mochi', name: '沙小弥', description: '童声', language: 'zh-CN' },
  { id: 'Bunny', name: '萌小姬', description: '小萝莉', gender: 'female', language: 'zh-CN' }
]

const MIMO_TTS_VOICES: TTSVoice[] = [
  { id: 'mimo_default', name: 'MiMo-默认', description: '小米 MiMo 默认音色' },
  { id: '冰糖', name: '冰糖', language: 'zh-CN', gender: 'female', description: '小米 MiMo 精品音色' },
  { id: '茉莉', name: '茉莉', language: 'zh-CN', gender: 'female', description: '小米 MiMo 精品音色' },
  { id: '苏打', name: '苏打', language: 'zh-CN', gender: 'male', description: '小米 MiMo 精品音色' },
  { id: '白桦', name: '白桦', language: 'zh-CN', gender: 'male', description: '小米 MiMo 精品音色' },
  { id: 'Mia', name: 'Mia', language: 'en-US', gender: 'female', description: '小米 MiMo 精品音色' },
  { id: 'Chloe', name: 'Chloe', language: 'en-US', gender: 'female', description: '小米 MiMo 精品音色' },
  { id: 'Milo', name: 'Milo', language: 'en-US', gender: 'male', description: '小米 MiMo 精品音色' },
  { id: 'Dean', name: 'Dean', language: 'en-US', gender: 'male', description: '小米 MiMo 精品音色' }
]

const PROVIDER_VOICE_PRESETS: ProviderVoicePreset[] = [
  {
    id: 'qwen',
    voices: QWEN_TTS_VOICES,
    matches: (context) => {
      const model = getTemplateModel(context.requestTemplate)
      return Boolean(
        context.apiUrl?.includes('dashscope.aliyuncs.com') || /^(qwen|cosyvoice)/i.test(model)
      )
    }
  },
  {
    id: 'mimo',
    voices: MIMO_TTS_VOICES,
    matches: (context) => {
      const model = getTemplateModel(context.requestTemplate)
      return Boolean(context.apiUrl?.includes('xiaomimimo.com') || /^mimo-/i.test(model))
    }
  },
  {
    id: 'openai',
    voices: OPENAI_TTS_VOICES,
    matches: (context) => context.type === 'openai'
  }
]

export function getProviderVoices(context: ProviderVoiceContext): TTSVoice[] {
  const preset = PROVIDER_VOICE_PRESETS.find((candidate) => candidate.matches(context))
  return preset?.voices || []
}

export function mergeVoices(primary: TTSVoice[], fallback: TTSVoice[]): TTSVoice[] | undefined {
  const seen = new Set<string>()
  const merged: TTSVoice[] = []

  for (const voice of [...primary, ...fallback]) {
    if (!voice.id || seen.has(voice.id)) continue
    seen.add(voice.id)
    merged.push(voice)
  }

  return merged.length > 0 ? merged : undefined
}

function getTemplateModel(template: Record<string, unknown> | undefined): string {
  return typeof template?.model === 'string' ? template.model : ''
}
