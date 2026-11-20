import type { WikiSettings } from './global'

/** LLM Wiki 连接默认值：默认关闭，指向本机 API */
export const DEFAULT_WIKI_SETTINGS: WikiSettings = {
  enabled: false,
  projectRoot: '',
  apiBase: 'http://127.0.0.1:19828',
  apiToken: '',
  chapterChunkChars: 12000
}

/** 合并旧配置/缺字段，保证各层拿到完整对象 */
export function normalizeWikiSettings(raw?: Partial<WikiSettings> | null): WikiSettings {
  const merged = { ...DEFAULT_WIKI_SETTINGS, ...(raw || {}) }
  const chunk = Number(merged.chapterChunkChars)
  return {
    ...merged,
    chapterChunkChars: Number.isFinite(chunk) && chunk >= 0 ? Math.floor(chunk) : DEFAULT_WIKI_SETTINGS.chapterChunkChars
  }
}
