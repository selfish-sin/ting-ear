import type { LucideIcon } from 'lucide-react'
import { BookOpen, Brain, Cpu, Database, Eraser, MessageCircle, Palette, Settings, Wrench } from 'lucide-react'
import type { SettingsPageId } from './types'

export interface SettingsAnchor {
  id: string
  label: string
  keywords: string[]
}

export interface SettingsNavItem {
  id: SettingsPageId
  label: string
  /** 左侧导航图标（w-4 h-4 渲染） */
  icon: LucideIcon
  group: 'look' | 'smart' | 'organize'
  keywords: string[]
  anchors: SettingsAnchor[]
}

export const SETTINGS_GROUPS: Array<{ id: SettingsNavItem['group']; label: string }> = [
  { id: 'look', label: '界面' },
  { id: 'smart', label: '智能' },
  { id: 'organize', label: '整理' }
]

export const SETTINGS_NAV: SettingsNavItem[] = [
  {
    id: 'appearance',
    label: '外观',
    icon: Palette,
    group: 'look',
    keywords: ['外观', '界面', '好看'],
    anchors: [
      { id: 'theme', label: '日夜', keywords: ['主题', '浅色', '深色', '跟随系统', '日夜'] },
      { id: 'type', label: '文字', keywords: ['字号', '字体', '正文', '书名'] },
      { id: 'window', label: '窗口', keywords: ['置顶', '悬浮', '透明度', '恢复', '启动'] },
      { id: 'bg-image', label: '底图', keywords: ['背景', '底图', '预设', '上传', '模糊', '压暗'] },
      { id: 'bg-base', label: '底层色', keywords: ['底层色', '取自底图', '自定义色'] },
      { id: 'bg-panel', label: '组件浓度', keywords: ['浓度', '毛玻璃', '面板'] },
      { id: 'bg-content', label: '正文浓度', keywords: ['正文浓度', '阅读遮罩'] }
    ]
  },
  {
    id: 'models',
    label: '模型',
    icon: Cpu,
    group: 'smart',
    keywords: ['模型', '引擎'],
    anchors: [
      { id: 'ai-engines', label: '对话 / 小任务 / 深度任务引擎', keywords: ['AI', '对话引擎', '小任务', '深度任务', '深度', '大纲', '索引', '转写', '记忆', '辅助引擎', 'API Key', '温度', '超时', '思考', 'thinking', '关闭思考'] },
      {
        id: 'embedding',
        label: '嵌入模型',
        keywords: ['embedding', '嵌入', '向量', '维度', 'bge', 'text-embedding']
      },
      {
        id: 'tts',
        label: '朗读',
        keywords: ['朗读', '音色', '千问', 'TTS', '语速', '音量', '一键部署']
      }
    ]
  },
  {
    id: 'chat',
    label: '对话',
    icon: MessageCircle,
    group: 'smart',
    keywords: ['对话', '问答'],
    anchors: [
      { id: 'agent', label: '工具调用模式', keywords: ['自动', '强制工具', '预检索', 'Agent', '轮数'] },
      { id: 'retrieval-params', label: '每轮带多少', keywords: ['topK', '引用', '证据', '历史', '本章注入'] },
      { id: 'prompts', label: '提示词', keywords: ['提示词', 'system', '大纲提示词'] },
      { id: 'routing', label: '问题分类', keywords: ['正则', '问候', '全书', '当前章'] }
    ]
  },
  {
    id: 'memory',
    label: '记忆',
    icon: Brain,
    group: 'smart',
    keywords: ['记忆', '做梦', 'dream', '跨书', '伴读', '后台整理', '洞见'],
    anchors: [
      {
        id: 'memory-status',
        label: '运行状态',
        keywords: ['状态', '整理中', '立即整理', '取消', '待整理', '队列']
      },
      {
        id: 'memory-queue',
        label: '待整理队列',
        keywords: ['队列', '待整理', '清空', '重试', '失败', '移出']
      },
      {
        id: 'memory-rhythm',
        label: '整理节奏',
        keywords: ['阈值', '字数', '空闲', '每日维护', '启动补跑', '单次会话']
      },
      {
        id: 'memory-cross',
        label: '跨书洞见',
        keywords: ['跨书', '洞见', '全局', '引用', '证据']
      }
    ]
  },
  {
    id: 'tools',
    label: '工具',
    icon: Wrench,
    group: 'smart',
    keywords: ['工具', '联网', '搜索'],
    anchors: [
      { id: 'web', label: '网页搜索', keywords: ['网页', '联网', 'Ollama', '智谱', 'DuckDuckGo'] },
      { id: 'academic', label: '论文', keywords: ['论文', '学术', 'SciVerse', 'Semantic'] },
      { id: 'mcp', label: 'MCP', keywords: ['MCP', 'Zotero', '自定义服务'] }
    ]
  },
  {
    id: 'kb',
    label: '知识库',
    icon: Database,
    group: 'smart',
    keywords: ['知识库', '仓库'],
    anchors: [
      { id: 'kb-retrieval', label: '书内检索', keywords: ['书内检索', '总开关'] },
      { id: 'nmem', label: 'Nowledge Mem', keywords: ['nmem', 'Nowledge', '远程', '超时'] },
      { id: 'kb-board', label: '同步看板', keywords: ['同步', '看板', '去重', '孤儿', '向量库'] }
    ]
  },
  {
    id: 'wiki',
    label: 'Wiki',
    icon: BookOpen,
    group: 'smart',
    keywords: ['wiki', 'LLM Wiki', '知识页', '导出', '联通'],
    anchors: [
      { id: 'wiki-connection', label: '连接', keywords: ['连接', 'token', '端口', '测试', '项目目录'] },
      { id: 'wiki-export', label: '导出', keywords: ['导出', '章节', '书源', '同步'] }
    ]
  },
  {
    id: 'clean',
    label: '清洗',
    icon: Eraser,
    group: 'organize',
    keywords: ['清洗', '规则', '正则'],
    anchors: [{ id: 'clean-rules', label: '清洗规则', keywords: ['导入', '预览', 'pattern'] }]
  },
  {
    id: 'system',
    label: '系统',
    icon: Settings,
    group: 'organize',
    keywords: ['系统', '数据'],
    anchors: [
      { id: 'shortcuts', label: '快捷键', keywords: ['快捷键', '热键', 'Ctrl'] },
      { id: 'datadir', label: '数据目录', keywords: ['数据目录', '路径', '迁移'] },
      { id: 'migrate', label: '设置迁移', keywords: ['导出设置', '导入设置'] },
      { id: 'maintain', label: '维护', keywords: ['大纲', '批量', '封面'] },
      { id: 'danger', label: '清除数据', keywords: ['清除', '删除全部', '缓存', '日志', '历史'] }
    ]
  }
]

export function settingsItemHaystack(item: SettingsNavItem): string {
  return [item.label, ...item.keywords, ...item.anchors.flatMap((a) => [a.label, ...a.keywords])]
    .join('\n')
    .toLowerCase()
}

export function filterSettingsNav(query: string): SettingsNavItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return SETTINGS_NAV
  return SETTINGS_NAV.filter((item) => settingsItemHaystack(item).includes(q))
}

export function firstMatchingAnchor(item: SettingsNavItem, query: string): string | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const hit = item.anchors.find((a) =>
    [a.label, ...a.keywords].some((k) => k.toLowerCase().includes(q))
  )
  return hit?.id ?? null
}
