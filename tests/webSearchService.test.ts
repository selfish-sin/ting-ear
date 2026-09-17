import assert from 'node:assert/strict'
import {
  classifyUrlType,
  mapZhipuSearchResults,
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

const withKey = mergeAiSettings({
  webSearch: {
    enabled: true,
    backend: 'ollama',
    ollamaApiKey: '  test-key  '
  }
})
assert.equal(withKey.webSearch.ollamaApiKey, 'test-key')

assert.equal(
  resolveWebSearchHttpBackend({ webSearch: { enabled: true, prompt: '', backend: 'zhipu' } }),
  'zhipu'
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

// 智谱纯检索映射：search_result[] → WebSearchResult（title/link/content 三字段对应）
const zhipuMapped = mapZhipuSearchResults(
  [
    { title: '标题A', link: 'https://example.com/a', content: '摘要A' },
    { title: '', link: 'https://example.com/b', content: '摘要B' },
    { title: '', link: '', content: '', media: '某站' }
  ],
  5
)
assert.equal(zhipuMapped.length, 2, '三字段全空的条目丢弃')
assert.equal(zhipuMapped[0].title, '标题A')
assert.equal(zhipuMapped[0].url, 'https://example.com/a')
assert.equal(zhipuMapped[0].snippet, '摘要A')
assert.equal(zhipuMapped[0].provider, 'zhipu')
assert.equal(zhipuMapped[0].sourceType, '智谱搜索')
assert.equal(zhipuMapped[1].title, 'example.com', '无标题时回退域名')
assert.equal(mapZhipuSearchResults(undefined, 5).length, 0, '非数组安全返回空')
assert.equal(
  mapZhipuSearchResults([{ title: 'a', link: 'u', content: 'c' }], 0).length,
  0,
  'maxResults 截断生效'
)
console.log('  ok 智谱 search_result 映射')

// auto 优先级：智谱排在 Ollama 之前（用户智谱额度优先用掉）
assert.deepEqual(
  resolveProviderOrder('auto', { zhipu: { apiKey: 'z' }, ollama: { apiKey: 'o' } }),
  ['zhipu', 'ollama', 'ddg']
)
assert.deepEqual(resolveProviderOrder('auto', { ollama: { apiKey: 'o' } }), ['ollama', 'ddg'])
assert.deepEqual(resolveProviderOrder('auto', {}), ['ddg'], '无 Key 只剩 DDG 兜底')
assert.deepEqual(
  resolveProviderOrder('ollama', { zhipu: { apiKey: 'z' }, ollama: { apiKey: 'o' } }),
  ['ollama', 'ddg'],
  '显式选 Ollama 不被智谱插队'
)
console.log('  ok auto provider order 智谱优先')

console.log('webSearchService result: ok')
