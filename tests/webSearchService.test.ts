import assert from 'node:assert/strict'
import {
  classifyUrlType,
  parseDdgLite,
  resolveProviderOrder
} from '../electron/services/ai/web-search-service'
import { toWebSourceRefs } from '../electron/services/ai/ai-service'
import { mergeAiSettings, AI_DEFAULTS } from '../src/aiSettings'
import { resolveWebSearchHttpBackend } from '../src/webSearch'

console.log('\nWeb search service & settings')

assert.equal(classifyUrlType('https://pubmed.ncbi.nlm.nih.gov/123'), '学术数据库')
assert.equal(classifyUrlType('https://arxiv.org/abs/1'), '学术预印本')
assert.equal(classifyUrlType('https://www.xinhuanet.com/a'), '权威新闻')
assert.equal(classifyUrlType('https://example.com/page'), '网页')
console.log('  ok classifyUrlType labels')

const refs = toWebSourceRefs([
  {
    title: 'Ollama',
    url: 'https://ollama.com',
    snippet: 'local models',
    provider: 'ollama',
    sourceType: '网页',
    fetchedAt: '2026-01-01T00:00:00.000Z'
  }
])
assert.equal(refs.length, 1)
assert.equal(refs[0].index, 1)
assert.equal(refs[0].provider, 'ollama')
assert.equal(refs[0].title, 'Ollama')
console.log('  ok toWebSourceRefs mapping')

const defaults = mergeAiSettings()
assert.equal(defaults.webSearch.backend, 'auto')
assert.equal(defaults.webSearch.ollamaBaseUrl, 'https://ollama.com')
assert.equal(defaults.webSearch.maxResults, 5)
assert.equal(defaults.webSearch.doubaoModel, 'doubao-seed-2-1-lite-260915', '豆包默认模型')
assert.equal(defaults.webSearch.doubaoMode, 'fast', '豆包默认走快速档')

const stdModel = mergeAiSettings({ webSearch: { doubaoModel: 'doubao-seed-2-1-pro-260915' } })
assert.equal(stdModel.webSearch.doubaoModel, 'doubao-seed-2-1-pro-260915', '合法模型透传')
const badMode = mergeAiSettings({ webSearch: { doubaoMode: 'bogus' as never } })
assert.equal(badMode.webSearch.doubaoMode, 'fast', '非法档位回落 fast')

const withKey = mergeAiSettings({
  webSearch: {
    enabled: true,
    backend: 'ollama',
    ollamaApiKey: '  test-key  '
  }
})
assert.equal(withKey.webSearch.ollamaApiKey, 'test-key')

assert.equal(
  resolveWebSearchHttpBackend({ webSearch: { enabled: true, prompt: '', backend: 'ddg' } }),
  'ddg'
)
assert.equal(
  resolveWebSearchHttpBackend({ webSearch: { enabled: true, prompt: '', backend: 'ollama' } }),
  'ollama'
)

// 兼容：旧配置无 ollama 字段时 merge 不炸
const legacy = mergeAiSettings({
  webSearch: { enabled: true, prompt: AI_DEFAULTS.webSearch.prompt, backend: 'auto' as never }
})
assert.equal(legacy.webSearch.backend, 'auto')
assert.equal(typeof legacy.webSearch.ollamaApiKey, 'string')
console.log('  ok mergeAiSettings ollama defaults')

// Semantic Scholar 映射：provider 字段合法
assert.equal(
  toWebSourceRefs([
    {
      title: 'Social Capital',
      url: 'https://www.semanticscholar.org/paper/abc',
      snippet: 'abstract…',
      provider: 'semantic-scholar',
      sourceType: '学术论文',
      fetchedAt: '2026-01-01T00:00:00.000Z'
    }
  ])[0].provider,
  'semantic-scholar'
)
console.log('  ok semantic-scholar web source mapping')

// parseDdgLite：兼容 DDG 新旧标记（双/单引号、class 与 href 顺序任意）
const ddgHtml = `<html>
  <tr>
    <td><a href="https://example.com/a" class="result-link">Title A</a></td>
    <td class="result-snippet">Snippet A text</td>
  </tr>
  <tr>
    <td><a class='result-link' href="https://example.com/b">Title B</a></td>
    <td class='result-snippet'>Snippet B text</td>
  </tr>
  <tr>
    <td><a href="/l/?uddg=https%3A%2F%2Fexample.com%2Fc" class="result-link">Title C</a></td>
    <td class="result-snippet">Snippet C</td>
  </tr>
</html>`
const parsed = parseDdgLite(ddgHtml, 5)
assert.equal(parsed.length, 3)
assert.equal(parsed[0].title, 'Title A')
assert.equal(parsed[0].url, 'https://example.com/a')
assert.equal(parsed[0].snippet, 'Snippet A text')
assert.equal(parsed[1].title, 'Title B')
assert.equal(parsed[1].url, 'https://example.com/b')
assert.equal(parsed[1].snippet, 'Snippet B text')
assert.equal(parsed[2].url, 'https://example.com/c', 'uddg 跳转应解码出真实 URL')
assert.equal(parseDdgLite(ddgHtml, 2).length, 2, 'max 截断')
assert.equal(parseDdgLite('<html><title>DuckDuckGo</title></html>', 5).length, 0, '无结果页返回空')
console.log('  ok parseDdgLite 新旧标记解析')

// 遗留链顺序（只认 Ollama / DDG；智谱已于 2026-10-16 移除）
assert.deepEqual(resolveProviderOrder('auto', { ollama: { apiKey: 'o' } }), ['ollama', 'ddg'])
assert.deepEqual(resolveProviderOrder('auto', {}), ['ddg'], '无 Key 只剩 DDG 兜底')
assert.deepEqual(
  resolveProviderOrder('ollama', { ollama: { apiKey: 'o' } }),
  ['ollama', 'ddg'],
  '显式选 Ollama'
)
console.log('  ok legacy provider order')

console.log('webSearchService result: ok')
