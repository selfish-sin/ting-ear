import type { WikiOpError, WikiSettings } from './global'

/** LLM Wiki 连接默认值：默认关闭，指向本机 API */
export const DEFAULT_WIKI_SETTINGS: WikiSettings = {
  enabled: false,
  projectRoot: '',
  apiBase: 'http://127.0.0.1:19828',
  apiToken: '',
  bookFileMaxChars: 100000
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** 只允许本机 http，防止 token 被发往外部地址；设置保存与请求前共用同一判定 */
export function validateWikiApiBase(raw: string): { ok: true; base: string } | WikiOpError {
  let url: URL
  try {
    url = new URL(String(raw || '').trim())
  } catch {
    return {
      ok: false,
      code: 'badBaseUrl',
      error: 'API 地址不是合法 URL',
      hint: '示例：http://127.0.0.1:19828'
    }
  }
  if (url.protocol !== 'http:') {
    return { ok: false, code: 'badBaseUrl', error: '只允许 http:// 本机地址', hint: '不要填 https 或外网地址' }
  }
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return {
      ok: false,
      code: 'badBaseUrl',
      error: `只允许本机地址（127.0.0.1 / localhost），当前为 ${url.hostname}`,
      hint: 'LLM Wiki 的 API 只在本机监听'
    }
  }
  return { ok: true, base: url.origin + url.pathname.replace(/\/+$/, '') }
}

/** 合并旧配置/缺字段，保证各层拿到完整对象 */
export function normalizeWikiSettings(raw?: Partial<WikiSettings> | null): WikiSettings {
  const merged = { ...DEFAULT_WIKI_SETTINGS, ...(raw || {}) }
  const maxChars = Number(merged.bookFileMaxChars)
  return {
    ...merged,
    bookFileMaxChars:
      Number.isFinite(maxChars) && maxChars >= 0 ? Math.floor(maxChars) : DEFAULT_WIKI_SETTINGS.bookFileMaxChars
  }
}
