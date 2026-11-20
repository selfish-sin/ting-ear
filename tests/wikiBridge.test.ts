import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WikiSettings } from '../src/global'
import { normalizeWikiSettings } from '../src/wikiSettings'
import { listWikiProjects, testWikiConnection, validateApiBase } from '../electron/services/wiki/wiki-bridge'

function settings(patch: Partial<WikiSettings> = {}): WikiSettings {
  return {
    ...normalizeWikiSettings({
      enabled: true,
      projectRoot: 'D:/wiki',
      apiBase: 'http://127.0.0.1:19828',
      apiToken: 'token-123'
    }),
    ...patch
  }
}

type FakeResponse = { status: number; json: () => Promise<unknown> }

function stubFetch(
  handler: (url: string) => FakeResponse | Promise<FakeResponse>
): () => void {
  const original = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request) =>
    Promise.resolve(handler(String(input)))) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

test('只允许 loopback http 地址', () => {
  const external = validateApiBase('http://10.0.0.5:19828')
  assert.equal(external.ok, false)
  if (!external.ok) assert.equal(external.code, 'badBaseUrl')
  const https = validateApiBase('https://127.0.0.1:19828')
  assert.equal(https.ok, false)
  const ok = validateApiBase('http://127.0.0.1:19828/')
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.base, 'http://127.0.0.1:19828')
})

test('连接被拒时返回 notRunning', async (t) => {
  const restore = stubFetch(() => {
    const error = new TypeError('fetch failed') as TypeError & { cause?: { code?: string } }
    error.cause = { code: 'ECONNREFUSED' }
    throw error
  })
  t.after(restore)
  const result = await testWikiConnection(settings())
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'notRunning')
})

test('Wiki API 关闭时返回 apiDisabled', async (t) => {
  const restore = stubFetch(() => ({ status: 200, json: async () => ({ enabled: false }) }))
  t.after(restore)
  const result = await testWikiConnection(settings())
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'apiDisabled')
})

test('缺少 token 时不发起鉴权请求', async (t) => {
  const calls: string[] = []
  const restore = stubFetch((url) => {
    calls.push(url)
    return {
      status: 200,
      json: async () => ({ enabled: true, authConfigured: true, allowUnauthenticated: false })
    }
  })
  t.after(restore)
  const result = await testWikiConnection(settings({ apiToken: '' }))
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'tokenMissing')
  assert.equal(calls.length, 1)
})

test('token 无效时返回 tokenInvalid', async (t) => {
  const restore = stubFetch((url) => {
    if (url.endsWith('/health')) {
      return { status: 200, json: async () => ({ enabled: true, authConfigured: true }) }
    }
    return { status: 401, json: async () => ({ error: 'unauthorized' }) }
  })
  t.after(restore)
  const root = mkdtempSync(join(tmpdir(), 'tingear-wiki-'))
  mkdirSync(join(root, 'raw'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const result = await testWikiConnection(settings({ projectRoot: root }))
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'tokenInvalid')
})

test('路径缺少 raw/ 时返回 pathInvalid', async (t) => {
  const restore = stubFetch((url) => {
    if (url.endsWith('/health')) {
      return { status: 200, json: async () => ({ enabled: true, authConfigured: true }) }
    }
    return { status: 200, json: async () => ({ projects: [] }) }
  })
  t.after(restore)
  const root = mkdtempSync(join(tmpdir(), 'tingear-wiki-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const result = await testWikiConnection(settings({ projectRoot: root }))
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'pathInvalid')
})

test('可在未选目录时直接读取 Wiki 项目列表', async (t) => {
  const restore = stubFetch((url) => {
    if (url.endsWith('/health')) {
      return { status: 200, json: async () => ({ enabled: true, authConfigured: true }) }
    }
    return {
      status: 200,
      json: async () => ({ projects: [{ id: 'p1', name: '听伴附属', path: 'D:/game11/LLM Wiki/data/1/听伴附属' }] })
    }
  })
  t.after(restore)
  const result = await listWikiProjects(settings({ projectRoot: '' }))
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.projects.length, 1)
    assert.equal(result.projects[0].name, '听伴附属')
  }
})

test('项目路径匹配时返回 matched', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tingear-wiki-'))
  mkdirSync(join(root, 'raw'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const restore = stubFetch((url) => {
    if (url.endsWith('/health')) {
      return { status: 200, json: async () => ({ enabled: true, authConfigured: true, version: '0.6.13' }) }
    }
    return {
      status: 200,
      json: async () => ({ projects: [{ id: 'p1', name: '我的阅读', path: root, current: true }] })
    }
  })
  t.after(restore)
  const result = await testWikiConnection(settings({ projectRoot: root }))
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.projectMatch, 'matched')
    assert.equal(result.matchedProjectId, 'p1')
    assert.equal(result.version, '0.6.13')
  }
})
