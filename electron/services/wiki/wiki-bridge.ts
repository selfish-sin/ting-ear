import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type {
  WikiOpError,
  WikiSettings,
  WikiTestResult
} from '../../../src/global'
import { normalizeWikiSettings } from '../../../src/wikiSettings'

const TIMEOUT_MS = 5000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

interface WikiProjectInfo {
  id: string
  name: string
  path: string
  current?: boolean
}

interface HealthBody {
  ok?: boolean
  status?: string
  version?: string
  enabled?: boolean
  authRequired?: boolean
  authConfigured?: boolean
  allowUnauthenticated?: boolean
  tokenSource?: string
  error?: string
}

type RequestResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; error: WikiOpError }

/** 只允许本机 http，防止 token 被发往外部地址 */
export function validateApiBase(raw: string): { ok: true; base: string } | WikiOpError {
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

function normalizePath(value: string): string {
  return resolve(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function redact(text: string, token: string): string {
  if (!token) return text
  return text.split(token).join('***').slice(0, 200)
}

async function requestJson(
  url: string,
  init: RequestInit,
  token: string
): Promise<RequestResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, redirect: 'error' })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { ok: true, status: response.status, body }
  } catch (error) {
    const err = error as Error & { cause?: { code?: string } }
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        error: { ok: false, code: 'timeout', error: '连接超时（5 秒）', hint: '检查端口是否正确、服务是否卡住' }
      }
    }
    const code = err?.cause?.code || ''
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ECONNRESET' || /fetch failed/i.test(err?.message || '')) {
      return {
        ok: false,
        error: {
          ok: false,
          code: 'notRunning',
          error: 'LLM Wiki 未启动或 API 端口未监听',
          hint: '先打开 LLM Wiki，并在其设置中开启 API Server'
        }
      }
    }
    return {
      ok: false,
      error: { ok: false, code: 'notRunning', error: redact(err?.message || '无法连接', token) }
    }
  } finally {
    clearTimeout(timer)
  }
}

function bodyError(body: unknown): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const value = (body as { error?: unknown }).error
    return typeof value === 'string' ? value : ''
  }
  return ''
}

function extractProjects(body: unknown): WikiProjectInfo[] {
  if (Array.isArray(body)) return body as WikiProjectInfo[]
  if (body && typeof body === 'object' && Array.isArray((body as { projects?: unknown }).projects)) {
    return (body as { projects: WikiProjectInfo[] }).projects
  }
  return []
}

/** 校验项目目录：必须存在、是目录、带 raw/；wiki/ 缺失只告警 */
function validateProjectRoot(projectRoot: string): { warnings: string[] } | WikiOpError {
  if (!projectRoot || !projectRoot.trim()) {
    return { ok: false, code: 'notConfigured', error: '尚未选择 Wiki 项目目录', hint: '选择一个包含 raw/ 的 LLM Wiki 项目文件夹' }
  }
  const root = resolve(projectRoot)
  if (!existsSync(root)) {
    return { ok: false, code: 'pathInvalid', error: '项目目录不存在', hint: '重新选择 LLM Wiki 项目根目录' }
  }
  const isDir = (() => {
    try {
      return statSync(root).isDirectory()
    } catch {
      return false
    }
  })()
  if (!isDir) {
    return { ok: false, code: 'pathInvalid', error: '所选路径不是文件夹' }
  }
  const hasRaw = existsSync(join(root, 'raw')) || existsSync(join(root, 'raw', 'sources'))
  if (!hasRaw) {
    return {
      ok: false,
      code: 'pathInvalid',
      error: '所选目录缺少 raw/，不像是 LLM Wiki 项目',
      hint: '请选择 LLM Wiki 项目根目录（其下应有 raw/ 与 purpose.md）'
    }
  }
  const warnings: string[] = []
  if (!existsSync(join(root, 'wiki'))) {
    warnings.push('项目内暂时没有 wiki/ 目录，若尚未生成过知识页属于正常现象')
  }
  return { warnings }
}

/** 轻量探测：只判断 health 是否可达且启用（导出后提示用，不涉及 token） */
export async function probeWikiHealth(settings: WikiSettings): Promise<boolean> {
  const baseCheck = validateApiBase(settings.apiBase)
  if (!baseCheck.ok) return false
  const result = await requestJson(`${baseCheck.base}/api/v1/health`, { method: 'GET' }, '')
  if (!result.ok || result.status !== 200) return false
  const body = (result.body || {}) as HealthBody
  return body.enabled !== false
}

interface WikiBaseline {
  base: string
  token: string
  health: HealthBody
  projects: WikiProjectInfo[]
  authConfigured: boolean
  allowUnauthenticated: boolean
}

/** health → 鉴权 → projects，供连接测试与项目列表复用 */
async function fetchBaseline(effective: WikiSettings): Promise<{ ok: true; data: WikiBaseline } | WikiOpError> {
  const baseCheck = validateApiBase(effective.apiBase)
  if (!baseCheck.ok) return baseCheck
  const base = baseCheck.base
  const token = effective.apiToken.trim()

  const healthRes = await requestJson(`${base}/api/v1/health`, { method: 'GET' }, token)
  if (!healthRes.ok) return healthRes.error
  if (healthRes.status === 503) {
    const detail = bodyError(healthRes.body)
    return {
      ok: false,
      code: 'apiDisabled',
      error: /disabled/i.test(detail) ? 'LLM Wiki 的 API Server 已关闭' : 'Wiki 服务暂不可用（503）',
      hint: '在 LLM Wiki「设置 → API + MCP」中开启 API'
    }
  }
  if (healthRes.status !== 200) {
    return {
      ok: false,
      code: 'httpError',
      error: redact(`health 返回 ${healthRes.status}${bodyError(healthRes.body) ? `：${bodyError(healthRes.body)}` : ''}`, token)
    }
  }

  const health = (healthRes.body || {}) as HealthBody
  if (health.enabled === false) {
    return {
      ok: false,
      code: 'apiDisabled',
      error: 'LLM Wiki 的 API Server 未启用',
      hint: '在 LLM Wiki「设置 → API + MCP」中开启 API'
    }
  }
  const authConfigured = health.authConfigured === true
  const allowUnauthenticated = health.allowUnauthenticated === true
  if (!allowUnauthenticated && !token) {
    return {
      ok: false,
      code: 'tokenMissing',
      error: authConfigured ? '尚未填写 API Token' : 'Wiki 尚未配置 API Token',
      hint: '在 LLM Wiki「设置 → API Server」生成 token 后填到此处'
    }
  }

  let projects: WikiProjectInfo[] = []
  if (allowUnauthenticated && !token) {
    const projectsRes = await requestJson(`${base}/api/v1/projects`, { method: 'GET' }, token)
    if (projectsRes.ok && projectsRes.status === 200) projects = extractProjects(projectsRes.body)
  } else {
    const projectsRes = await requestJson(
      `${base}/api/v1/projects`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      token
    )
    if (!projectsRes.ok) return projectsRes.error
    if (projectsRes.status === 401) {
      return {
        ok: false,
        code: 'tokenInvalid',
        error: 'API Token 无效或已重置',
        hint: '在 LLM Wiki「设置 → API Server」重新生成 token'
      }
    }
    if (projectsRes.status !== 200) {
      return {
        ok: false,
        code: 'httpError',
        error: redact(
          `projects 返回 ${projectsRes.status}${bodyError(projectsRes.body) ? `：${bodyError(projectsRes.body)}` : ''}`,
          token
        )
      }
    }
    projects = extractProjects(projectsRes.body)
  }

  return {
    ok: true,
    data: { base, token, health, projects, authConfigured, allowUnauthenticated }
  }
}

/** 只读取 Wiki 项目列表，供设置页直接挑选项目根目录 */
export async function listWikiProjects(
  settings: WikiSettings,
  override?: Partial<Pick<WikiSettings, 'projectRoot' | 'apiBase' | 'apiToken'>>
): Promise<{ ok: true; projects: WikiProjectInfo[] } | WikiOpError> {
  const effective = normalizeWikiSettings({ ...settings, ...(override || {}) })
  const baseline = await fetchBaseline(effective)
  if (!baseline.ok) return baseline
  return { ok: true, projects: baseline.data.projects }
}

/** 测试连接：health → 鉴权 → projects → 本地目录校验与项目匹配 */
export async function testWikiConnection(
  settings: WikiSettings,
  override?: Partial<Pick<WikiSettings, 'projectRoot' | 'apiBase' | 'apiToken'>>
): Promise<WikiTestResult> {
  const effective = normalizeWikiSettings({ ...settings, ...(override || {}) })
  const baseline = await fetchBaseline(effective)
  if (!baseline.ok) return baseline
  const { health, projects, authConfigured, allowUnauthenticated } = baseline.data

  const rootCheck = validateProjectRoot(effective.projectRoot)
  if (!('warnings' in rootCheck)) return rootCheck
  const warnings = rootCheck.warnings

  let projectMatch: 'matched' | 'pathNotRegistered' | 'noProjects' = 'noProjects'
  let matchedProjectId: string | undefined
  if (projects.length > 0) {
    const target = normalizePath(effective.projectRoot)
    const hit = projects.find((project) => project?.path && normalizePath(project.path) === target)
    if (hit) {
      projectMatch = 'matched'
      matchedProjectId = hit.id
    } else {
      projectMatch = 'pathNotRegistered'
      warnings.push('所选目录未出现在 Wiki 的项目列表中；文件仍可导出，但请确认它属于哪个 Wiki 项目')
    }
  } else {
    warnings.push('Wiki 项目列表为空；可先在 LLM Wiki 新建项目，文件导出不受影响')
  }
  if (!authConfigured && allowUnauthenticated) {
    warnings.push('Wiki 允许未鉴权访问；建议在 Wiki 设置中生成 token 以提高安全性')
  }

  return {
    ok: true,
    version: typeof health.version === 'string' ? health.version : undefined,
    authConfigured,
    allowUnauthenticated,
    projectMatch,
    matchedProjectId,
    warnings
  }
}
