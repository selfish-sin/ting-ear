/**
 * AI 封面：注册表默认值、配置归一化、两种文字策略的 prompt、背景缓存键、
 * 各生图源的响应解析、以及「谁负责重画封面」的跳过判定。
 * Run: npx tsx tests/aiCover.test.ts
 */
import assert from 'node:assert/strict'
import {
  COVER_PROVIDERS,
  COVER_PROVIDER_IDS,
  COVER_TEXT_MODES,
  DEFAULT_COVER_STYLE_PROMPT,
  coverProviderMeta,
  describeCoverReadiness
} from '../src/coverProviders'
import { normalizeCoverImageSettings } from '../src/aiSettings'
import {
  buildCoverPrompt,
  coverBackgroundCacheKey,
  extractCoverImagePayload,
  sanitizeCoverSubject
} from '../electron/services/ai/cover-image'
import { shouldAutoManageCover } from '../src/utils/coverSource'

console.log('\nAI cover')

// === 注册表：字段完整、协议差异声明正确 ===
for (const id of COVER_PROVIDER_IDS) {
  const meta = COVER_PROVIDERS[id]
  assert.equal(meta.id, id)
  assert.ok(meta.sizePresets.length > 0, `${id} 缺尺寸预设`)
  assert.ok(meta.sizeField === 'size' || meta.sizeField === 'image_size')
  assert.ok(meta.textRendering === 'strong' || meta.textRendering === 'basic')
  assert.ok(meta.textRenderingNote.length > 0)
}

// 硅基流动唯一的尺寸字段差异，写错会静默拿到方图
assert.equal(COVER_PROVIDERS.siliconflow.sizeField, 'image_size')
assert.equal(COVER_PROVIDERS.zhipu.sizeField, 'size')
// 智谱 CogView-4 官方支持画面内汉字，可作为 native 模式推荐源
assert.equal(COVER_PROVIDERS.zhipu.textRendering, 'strong')
assert.equal(COVER_PROVIDERS.sensenova.textRendering, 'basic')
// 非法 id 回落第一个源，UI 不空白
assert.equal(coverProviderMeta('not-a-provider').id, 'sensenova')

// === 就绪判定：缺哪个报哪个，文案可直接展示 ===
assert.equal(
  describeCoverReadiness({ provider: 'sensenova', baseUrl: '', model: 'm', apiKey: 'k' }).ready,
  false
)
assert.match(
  describeCoverReadiness({ provider: 'sensenova', baseUrl: '', model: 'm', apiKey: 'k' }).reason,
  /API 地址/
)
assert.match(describeCoverReadiness({ baseUrl: 'https://x/v1', model: 'm' }).reason, /API Key/)
assert.match(
  describeCoverReadiness({ baseUrl: 'https://x/v1', model: '', apiKey: 'k' }).reason,
  /模型名/
)
assert.match(
  describeCoverReadiness({ baseUrl: 'ftp://x/v1', model: 'm', apiKey: 'k' }).reason,
  /http/
)
assert.equal(
  describeCoverReadiness({ baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' }).ready,
  true
)

// === 配置归一化：空字段回落「该源」默认值，而不是全局默认 ===
const defaults = normalizeCoverImageSettings(undefined)
assert.equal(defaults.enabled, false)
assert.equal(defaults.provider, 'sensenova')
assert.equal(defaults.baseUrl, COVER_PROVIDERS.sensenova.defaultBaseUrl)
assert.equal(defaults.model, COVER_PROVIDERS.sensenova.defaultModel)
assert.equal(defaults.size, COVER_PROVIDERS.sensenova.sizePresets[0])
assert.equal(defaults.stylePrompt, DEFAULT_COVER_STYLE_PROMPT)
// 默认不赌模型的中文渲染能力
assert.equal(defaults.textMode, 'overlay')

const zhipu = normalizeCoverImageSettings({
  provider: 'zhipu',
  baseUrl: '',
  model: '',
  size: '',
  textMode: 'native'
})
assert.equal(zhipu.baseUrl, COVER_PROVIDERS.zhipu.defaultBaseUrl)
assert.equal(zhipu.model, COVER_PROVIDERS.zhipu.defaultModel)
assert.equal(zhipu.size, COVER_PROVIDERS.zhipu.sizePresets[0])
assert.equal(zhipu.textMode, 'native')

// 旧配置/手改坏的 provider 不能让整块配置失效
assert.equal(normalizeCoverImageSettings({ provider: 'gone' as never }).provider, 'sensenova')
// 非 native 一律按 overlay，避免写错字符串被判成「含字模式」
assert.equal(normalizeCoverImageSettings({ textMode: 'NATIVE' as never }).textMode, 'overlay')
// Key 去首尾空白
assert.equal(normalizeCoverImageSettings({ apiKey: '  k-123  ' }).apiKey, 'k-123')

// === 两种文字策略的 prompt ===
const overlayPrompt = buildCoverPrompt('三体', '刘慈欣', undefined, 'overlay')
assert.ok(overlayPrompt.includes('三体'))
assert.ok(overlayPrompt.includes('刘慈欣'))
assert.ok(overlayPrompt.includes('不要出现任何文字'))
// overlay 里书名只作主题线索，不能被包成「书名：」让模型照抄
assert.ok(!overlayPrompt.includes('书名：'))

const nativePrompt = buildCoverPrompt('三体', '刘慈欣', undefined, 'native')
assert.ok(nativePrompt.includes('书名：「三体」'))
assert.ok(nativePrompt.includes('作者：「刘慈欣」'))
assert.ok(nativePrompt.includes('只出现书名与作者'))
assert.ok(nativePrompt.includes('不得出现错字'))

// 自定义风格提示词优先；未填回落内置模板
assert.ok(buildCoverPrompt('书', '', '水墨山水', 'overlay').startsWith('水墨山水'))
assert.ok(buildCoverPrompt('书', '', '   ', 'overlay').includes(DEFAULT_COVER_STYLE_PROMPT))

// === 主题清洗：换行/模板噪音/超长 ===
assert.equal(sanitizeCoverSubject('三\n体\t二'), '三 体 二')
assert.equal(sanitizeCoverSubject('a${x}b`y<c>'), 'axbyc')
assert.ok(sanitizeCoverSubject('长'.repeat(200)).length <= 80)
assert.ok(sanitizeCoverSubject(undefined) === '')

// === 背景缓存键：内容寻址，换模型/策略即失效 ===
const baseKey = {
  model: 'sensenova-u1.5-lite',
  size: '1024x1536',
  stylePrompt: '水墨',
  textMode: 'overlay' as const
}
const key1 = coverBackgroundCacheKey(baseKey, '三体', '刘慈欣')
assert.equal(key1, coverBackgroundCacheKey(baseKey, '三体', '刘慈欣'))
assert.equal(key1.length, 16)
assert.notEqual(key1, coverBackgroundCacheKey({ ...baseKey, textMode: 'native' }, '三体', '刘慈欣'))
assert.notEqual(key1, coverBackgroundCacheKey({ ...baseKey, model: 'other' }, '三体', '刘慈欣'))
assert.notEqual(key1, coverBackgroundCacheKey(baseKey, '三体2', '刘慈欣'))
// 换风格提示词后旧缓存自然失效，不用手动清目录
assert.notEqual(key1, coverBackgroundCacheKey({ ...baseKey, stylePrompt: '油画' }, '三体', '刘慈欣'))

// === 响应解析：OpenAI 形 / 硅基流动 images[] 形 / 空 ===
assert.deepEqual(extractCoverImagePayload({ data: [{ b64_json: 'AAA' }] }), { b64: 'AAA' })
assert.deepEqual(extractCoverImagePayload({ data: [{ url: 'https://x/1.png' }] }), {
  url: 'https://x/1.png'
})
assert.deepEqual(extractCoverImagePayload({ images: [{ url: 'https://x/2.png' }] }), {
  url: 'https://x/2.png'
})
assert.deepEqual(extractCoverImagePayload({ data: [] }), {})
assert.deepEqual(extractCoverImagePayload({}), {})
assert.deepEqual(extractCoverImagePayload(null), {})

// === 谁负责重画：AI 与用户上传都不归程序化批量管 ===
assert.equal(shouldAutoManageCover('auto'), true)
assert.equal(shouldAutoManageCover(undefined), true)
assert.equal(shouldAutoManageCover('custom'), false)
assert.equal(shouldAutoManageCover('ai'), false)

// === 文字策略文案齐全（设置页下拉依赖） ===
assert.equal(COVER_TEXT_MODES.length, 2)
assert.ok(COVER_TEXT_MODES.every((m) => m.name && m.description))

console.log('AI cover ok')
