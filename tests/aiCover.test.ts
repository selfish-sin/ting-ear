/**
 * AI 封面：注册表默认值、配置归一化、两种文字策略的 prompt、背景缓存键、
 * 各生图源的响应解析、以及「谁负责重画封面」的跳过判定。
 * Run: npx tsx tests/aiCover.test.ts
 */
import assert from 'node:assert/strict'
import {
  COVER_NEGATIVE_PROMPT,
  COVER_POSITIVE_SURFACE_HINT,
  COVER_PROVIDERS,
  COVER_PROVIDER_IDS,
  COVER_TEXT_MODES,
  COVER_TITLE_LAYOUTS,
  DEFAULT_COVER_STYLE_PROMPT,
  LEGACY_COVER_STYLE_PROMPTS,
  coverProviderMeta,
  describeCoverReadiness,
  normalizeCoverTitleLayout
} from '../src/coverProviders'
import {
  mergeAiSettings,
  normalizeCoverEngines,
  normalizeCoverImageSettings,
  resolveCoverEngine
} from '../src/aiSettings'
import {
  buildCoverPrompt,
  buildRequestBody,
  coverBackgroundCacheKey,
  extractCoverImagePayload,
  sanitizeCoverSubject
} from '../electron/services/ai/cover-image'
import {
  COVER_FINISHES,
  COVER_TITLE_STYLES,
  DUOTONE_PALETTES,
  coverSeriesKey,
  normalizeCoverFinish,
  normalizeCoverTitleStyle,
  pickDuotonePalette
} from '../src/coverRenderStyles'
import { shouldAutoManageCover } from '../src/utils/coverSource'
import {
  COVER_ART_DIRECTIONS,
  COVER_FRAMINGS,
  normalizeCoverArtDirection,
  pickCoverArtPlan
} from '../src/coverArtDirections'
import {
  avoidOrphanLine,
  resolveTitleLayout,
  splitAuthorParts,
  splitTitle
} from '../src/utils/coverLayout'
import {
  buildRuleConcept,
  collectCoverClues,
  looksBookishCliché,
  parseCoverBrief,
  sanitizeBookishBrief,
  sanitizeCoverConcept
} from '../electron/services/ai/cover-concept'
import {
  fallbackCoverText,
  looksLikeJunkTitle,
  pickCoverAuthor,
  pickCoverTitle,
  preprocessCoverAuthor,
  preprocessCoverTitle,
  shouldSplitCoverTitle,
  titleSimilarity
} from '../src/coverTitle'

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
// 空 = 自动：不把默认模板写进配置，模板升级才能对所有人立即生效
assert.equal(defaults.stylePrompt, '')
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

// 留空 = 自动；历史默认串也归为自动，老配置不被旧禁令锁住
assert.equal(
  normalizeCoverImageSettings({ stylePrompt: LEGACY_COVER_STYLE_PROMPTS[0] }).stylePrompt,
  ''
)
assert.equal(
  normalizeCoverImageSettings({ textMode: 'native' }).stylePrompt,
  ''
)
assert.equal(normalizeCoverImageSettings({ stylePrompt: '   ' }).stylePrompt, '')
// 用户自己写的画风必须原样保留
assert.equal(
  normalizeCoverImageSettings({ stylePrompt: '  水墨山水  ' }).stylePrompt,
  '水墨山水'
)

// === 两种文字策略的 prompt ===
const overlayPrompt = buildCoverPrompt('三体', '刘慈欣', undefined, 'overlay')
assert.ok(overlayPrompt.includes('三体'))
assert.ok(overlayPrompt.includes('刘慈欣'))
// 否定词不进正向 prompt（Runway/Google/xAI 官方依据：写了可能反着来），
// 只保留纯正向画面描述；「不要文字」交给支持 negative_prompt 的源走字段。
assert.ok(overlayPrompt.includes(COVER_POSITIVE_SURFACE_HINT))
assert.ok(!overlayPrompt.includes('不要出现'))
assert.ok(!overlayPrompt.includes('文字'))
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

// === 负向约束按源分流：只有声明支持 negative_prompt 的源才发字段 ===
const coverCfg = (provider: (typeof COVER_PROVIDER_IDS)[number]) =>
  normalizeCoverImageSettings({
    provider,
    model: 'm',
    size: '1024x1536',
    apiKey: 'k',
    baseUrl: 'https://x/v1'
  })

const sfBody = buildRequestBody(coverCfg('siliconflow'), 'p')
assert.equal(sfBody.negative_prompt, COVER_NEGATIVE_PROMPT)
assert.equal(sfBody.image_size, '1024x1536')
for (const id of ['sensenova', 'zhipu', 'custom'] as const) {
  assert.ok(
    !('negative_prompt' in buildRequestBody(coverCfg(id), 'p')),
    `${id} 不该发 negative_prompt`
  )
}
// b64 同样按源分流（不支持的源带上会 400）
assert.equal(buildRequestBody(coverCfg('sensenova'), 'p').response_format, 'b64_json')
assert.equal(buildRequestBody(coverCfg('zhipu'), 'p').response_format, undefined)

// GPT Image 2.x：quality 显式 high；response_format 是退役参数，不能发
const gptBody = buildRequestBody(
  normalizeCoverImageSettings({
    provider: 'custom',
    model: 'gpt-image-2.6-flare',
    size: '1024x1536',
    apiKey: 'k',
    baseUrl: 'https://x/v1'
  }),
  'p'
)
assert.equal(gptBody.quality, 'high')
assert.equal(gptBody.output_format, 'png')
assert.ok(!('response_format' in gptBody))
assert.equal(gptBody.size, '1024x1536')

// === 题材/配色由辅助模型探查书内容得出，不是关键词穷举 ===
const brief = parseCoverBrief(
  '题材：历史\n意象：雨夜旧书店里一盏未熄的灯，暖黄光落在木地板上\n配色：墨黑、旧金与朱砂'
)
assert.equal(brief.genre, '历史')
assert.equal(brief.palette, '墨黑、旧金与朱砂')
assert.ok(brief.concept.includes('旧书店'))
// 模型没按格式（只给一句）时：整句仍是可用的意象，题材/配色留空
const freeform = parseCoverBrief('戈壁夜色里孤寂的红色灯塔')
assert.equal(freeform.genre, '')
assert.equal(freeform.palette, '')
assert.equal(freeform.concept, '戈壁夜色里孤寂的红色灯塔')
assert.equal(parseCoverBrief('').concept, '')

// 美术指导简报：概念只做判断，视觉字段进 prompt
const design = parseCoverBrief(
  '题材：历史\n概念：一盏没熄的灯，守着被遗忘的店\n主体：木柜台上的一盏煤油灯\n' +
    '构图：灯在画面上三分之一偏左，下方留白做标题区\n光线：灯罩透出的暖黄单光源，四周冷暗\n配色：墨黑、旧金与暗红'
)
assert.equal(design.genre, '历史')
assert.equal(design.subject, '木柜台上的一盏煤油灯')
assert.ok(design.composition.includes('标题'))
assert.ok(design.lighting.includes('暖黄'))
assert.ok(design.concept.includes('灯'))
// 进图用的是具体主体，不是「守着被遗忘的店」这种隐喻
assert.equal(design.imagery, '木柜台上的一盏煤油灯')

// 默认模板叠加题材与配色；用户自填风格时完全不叠
const briefed = buildCoverPrompt('某书', '', undefined, 'overlay', '雨夜旧书店', {
  genre: '历史',
  palette: '墨黑、旧金与朱砂'
})
assert.ok(briefed.includes('题材气质（历史）'))
assert.ok(briefed.includes('配色以墨黑、旧金与朱砂为主'))
// 主体/构图/光线也要进 prompt（美术指导简报的核心价值）
const fullBriefed = buildCoverPrompt('某书', '', undefined, 'overlay', '雨夜旧书店', {
  genre: '历史',
  subject: '一盏煤油灯',
  composition: '灯在画面上部偏左，下方留白',
  lighting: '暖黄单光源',
  palette: '墨黑、旧金'
})
assert.ok(fullBriefed.includes('唯一焦点是一盏煤油灯'))
assert.ok(fullBriefed.includes('构图：灯在画面上部偏左'))
assert.ok(fullBriefed.includes('光线：暖黄单光源'))
const briefedNative = buildCoverPrompt('某书', '', undefined, 'native', '雨夜旧书店', {
  genre: '历史'
})
assert.ok(briefedNative.includes('题材气质（历史）'))
assert.ok(!briefedNative.includes('配色以'))
// native 不拼构图：书名位置由模板定，避免「标题区留在下方」与书名打架
assert.ok(
  !buildCoverPrompt('某书', '', undefined, 'native', '雨夜旧书店', {
    composition: '下方留白做标题区'
  }).includes('构图：')
)
assert.ok(
  !buildCoverPrompt('某书', '', '水墨山水', 'overlay', '雨夜', { genre: '历史' }).includes('题材气质')
)
// 没有 brief 时不硬加
assert.ok(!buildCoverPrompt('三体', '刘慈欣', undefined, 'overlay').includes('题材气质'))

// 人物与辅助意象：内容更丰富，但仍保持一个主焦点
const richBrief = parseCoverBrief(
  '题材：哲学\n概念：思想在黑夜中相互照亮\n人物：黑格尔，19世纪学者装束的铜版肖像\n' +
    '主体：黑格尔的侧脸铜版肖像\n辅助元素：摊开的手稿、烛台、德文书的书脊\n' +
    '构图：人物在上部偏左，下方留白\n光线：单侧冷光\n配色：墨黑、旧金与暗红'
)
assert.ok(richBrief.figures.includes('黑格尔'))
assert.ok(richBrief.motifs.includes('手稿'))
assert.ok(richBrief.motifs.includes('烛台'))
const richPrompt = buildCoverPrompt('精神现象学', '黑格尔', undefined, 'overlay', '铜版肖像', {
  genre: '哲学',
  figures: richBrief.figures,
  motifs: richBrief.motifs,
  subject: richBrief.subject
})
assert.ok(richPrompt.includes('画面人物：黑格尔'))
assert.ok(richPrompt.includes('辅助意象：摊开的手稿'))
assert.ok(richPrompt.includes('唯一焦点是'))
// 用户自填画风时，人物与辅助意象不叠加，避免内容与风格打架
assert.ok(
  !buildCoverPrompt('精神现象学', '黑格尔', '极简线描', 'overlay', '铜版肖像', {
    figures: '黑格尔的铜版肖像',
    motifs: '手稿'
  }).includes('画面人物')
)

// 场景/氛围/媒介：让画面不只靠一个主体，而有环境与质感
const sceneBrief = parseCoverBrief(
  '题材：哲学\n概念：思想在黑夜中相互照亮\n人物：黑格尔与谢林，19 世纪学者装束\n' +
    '主体：对谈中的两位思想家\n辅助元素：摊开的手稿、烛台\n' +
    '场景：19 世纪海德堡的旧书房，木地板与高窗\n氛围：沉静、克制\n媒介：铜版画\n' +
    '构图：人物在中部，上方留白\n光线：单侧冷光\n配色：墨黑、旧金'
)
assert.ok(sceneBrief.scene.includes('海德堡'))
assert.equal(sceneBrief.mood, '沉静、克制')
assert.equal(sceneBrief.medium, '铜版画')
const scenePrompt = buildCoverPrompt('精神现象学', '黑格尔', undefined, 'overlay', '铜版肖像', {
  genre: sceneBrief.genre,
  scene: sceneBrief.scene,
  mood: sceneBrief.mood,
  medium: sceneBrief.medium
})
assert.ok(scenePrompt.includes('场景：19 世纪海德堡的旧书房'))
assert.ok(scenePrompt.includes('氛围：沉静、克制'))
assert.ok(scenePrompt.includes('绘画媒介：铜版画'))
// 用户自填画风时，场景/氛围/媒介同样不叠加
assert.ok(
  !buildCoverPrompt('书', '', '水墨山水', 'overlay', '意象', {
    scene: '旧书房',
    mood: '沉静',
    medium: '铜版画'
  }).includes('场景：')
)

// === 标题排法器：竖排判定、主副标题拆分、作者译者拆分、防孤字 ===
assert.deepEqual(splitTitle('精神现象学：黑格尔的体系'), {
  main: '精神现象学',
  sub: '黑格尔的体系'
})
assert.equal(splitTitle('三体'), null)
assert.equal(splitTitle('：只有副标题'), null)

// auto：2–6 字纯中文短书名竖排；带副标题、英文、数字、长标题横排
assert.equal(resolveTitleLayout({ title: '三体', hasSubtitle: false }), 'vertical')
assert.equal(resolveTitleLayout({ title: '百年孤独', hasSubtitle: false }), 'vertical')
assert.equal(resolveTitleLayout({ title: '精神现象学：黑格尔', hasSubtitle: true }), 'horizontal')
assert.equal(resolveTitleLayout({ title: '1984', hasSubtitle: false }), 'horizontal')
assert.equal(resolveTitleLayout({ title: 'The Three-Body Problem', hasSubtitle: false }), 'horizontal')
assert.equal(resolveTitleLayout({ title: '百年孤独的一百种读法', hasSubtitle: false }), 'horizontal')
// 显式设置优先于 auto
assert.equal(
  resolveTitleLayout({ title: '三体', hasSubtitle: false, setting: 'horizontal' }),
  'horizontal'
)
assert.equal(
  resolveTitleLayout({ title: '三体', hasSubtitle: false, setting: 'vertical' }),
  'vertical'
)

// 作者/译者：含「译」的一段单独分出；没有译者时全部算作者
assert.deepEqual(splitAuthorParts('黑格尔 著，先刚 译'), {
  primary: '黑格尔 著',
  secondary: '先刚 译'
})
assert.deepEqual(splitAuthorParts('[埃及] 萨米尔·阿明 著 彭姝祎 贾瑞坤 译'), {
  primary: '[埃及] 萨米尔·阿明 著',
  secondary: '彭姝祎 贾瑞坤 译'
})
assert.deepEqual(splitAuthorParts('刘慈欣'), { primary: '刘慈欣', secondary: '' })
assert.deepEqual(splitAuthorParts('先刚 译'), { primary: '', secondary: '先刚 译' })
assert.deepEqual(splitAuthorParts(''), { primary: '', secondary: '' })

// 防孤字：末行单字时从上一行借一个字；上一行只有两个字时不借
assert.deepEqual(avoidOrphanLine(['精神现象', '学']), ['精神现', '象学'])
assert.deepEqual(avoidOrphanLine(['现', '学']), ['现', '学'])
assert.deepEqual(avoidOrphanLine(['只有一行']), ['只有一行'])

// 标题排法配置：非法值回落 auto，默认 auto，显式选择保留
assert.equal(normalizeCoverTitleLayout(undefined), 'auto')
assert.equal(normalizeCoverTitleLayout('VERTICAL'), 'auto')
assert.equal(normalizeCoverTitleLayout('vertical'), 'vertical')
assert.equal(normalizeCoverTitleLayout('horizontal'), 'horizontal')
assert.equal(normalizeCoverImageSettings({}).titleLayout, 'auto')
assert.equal(normalizeCoverImageSettings({ titleLayout: 'vertical' }).titleLayout, 'vertical')
assert.equal(defaults.titleLayout, 'auto')
assert.equal(COVER_TITLE_LAYOUTS.length, 3)

// === 艺术方向：表现物轮换，避免每本书都在相似位置放人物肖像 ===
const artInput = {
  figures: '黑格尔，19 世纪学者装束的铜版肖像',
  motifs: '摊开的手稿、烛台、德文书的书脊',
  scene: '19 世纪海德堡的旧书房，木地板与高窗',
  subject: '对谈中的两位思想家'
}

// 自动模式按 seed 稳定：同一本书反复生成拿到同一套方向/取景（缓存可命中）
const planA = pickCoverArtPlan({ ...artInput, seed: 'book-1' })
const planB = pickCoverArtPlan({ ...artInput, seed: 'book-1' })
assert.equal(planA.direction.id, planB.direction.id)
assert.equal(planA.framing.id, planB.framing.id)
assert.equal(planA.titlePlacement, planB.titlePlacement)
assert.ok(['top', 'middle', 'bottom'].includes(planA.titlePlacement))
// 标题位置也会跨书轮换，不再全部贴顶
assert.ok(
  new Set(
    Array.from({ length: 24 }, (_, i) =>
      pickCoverArtPlan({ ...artInput, seed: `title-${i}` }).titlePlacement
    )
  ).size > 1
)
// 不同书会落到不同方向/取景（至少不是所有书同一个）
const planVariants = new Set(
  Array.from({ length: 24 }, (_, i) =>
    pickCoverArtPlan({ ...artInput, seed: `book-${i}` }).direction.id
  )
)
assert.ok(planVariants.size > 1, '不同书应轮换出不同表现物')
// 显式选择且当前简报有对应素材时，尊重用户
assert.equal(
  pickCoverArtPlan({ ...artInput, setting: 'silhouette', seed: 'x' }).direction.id,
  'silhouette'
)
assert.equal(
  pickCoverArtPlan({ ...artInput, setting: 'object', seed: 'x' }).direction.id,
  'object'
)
// 显式选了但简报没有对应素材（没有人物）→ 不强行用人物方向
const noFigurePlan = pickCoverArtPlan({
  motifs: '一盏煤油灯',
  setting: 'portrait',
  seed: 'x'
})
assert.notEqual(noFigurePlan.direction.source, 'figures')
// 什么素材都没有时回落到静物特写，不崩
assert.equal(pickCoverArtPlan({ seed: 'empty' }).direction.id, 'object')
// 方向库覆盖多种表现物，而不是只有人物
assert.ok(COVER_ART_DIRECTIONS.length >= 8)
assert.ok(COVER_ART_DIRECTIONS.some((d) => d.source === 'motifs'))
assert.ok(COVER_ART_DIRECTIONS.some((d) => d.source === 'scene'))
assert.equal(COVER_FRAMINGS.length, 6)

// 配置归一化：非法值回落 auto
assert.equal(normalizeCoverArtDirection(undefined), 'auto')
assert.equal(normalizeCoverArtDirection('PICASSO'), 'auto')
assert.equal(normalizeCoverArtDirection('collage'), 'collage')
assert.equal(normalizeCoverImageSettings({}).artDirection, 'auto')
assert.equal(
  normalizeCoverImageSettings({ artDirection: 'silhouette' }).artDirection,
  'silhouette'
)
assert.equal(defaults.artDirection, 'auto')

// 方向决定表现物：静物方向不写人物，也不拿人物当意象
const objectPlan = pickCoverArtPlan({ ...artInput, setting: 'object', seed: 'o' })
const objectPrompt = buildCoverPrompt('精神现象学', '黑格尔', undefined, 'overlay', '两位思想家的对谈', {
  genre: '哲学',
  figures: artInput.figures,
  motifs: artInput.motifs,
  scene: artInput.scene,
  subject: artInput.subject,
  artDirection: objectPlan.direction,
  framing: objectPlan.framing
})
assert.ok(objectPrompt.includes('静物特写'))
assert.ok(objectPrompt.includes('画面主体：摊开的手稿'))
assert.ok(!objectPrompt.includes('画面人物'))
assert.ok(!objectPrompt.includes('两位思想家的对谈'), '非人物方向不该把人物意象写回画面')
assert.ok(objectPrompt.includes('取景：'))
assert.ok(!objectPrompt.includes('旧书房'), '非场景方向不再照搬 aux 的书房场景')
assert.ok(objectPrompt.includes('环境：'), '非场景方向改用方向自带环境库')
// 人物方向则明确写人物，并用方向自带的构图/光线/媒介制造差异
const portraitPlan = pickCoverArtPlan({ ...artInput, setting: 'portrait', seed: 'p' })
const portraitPrompt = buildCoverPrompt('精神现象学', '黑格尔', undefined, 'overlay', '两位思想家', {
  figures: artInput.figures,
  motifs: artInput.motifs,
  composition: '人物在上部偏左，下方留白',
  lighting: '单侧冷光',
  medium: '古典油画',
  artDirection: portraitPlan.direction,
  framing: portraitPlan.framing
})
assert.ok(portraitPrompt.includes('画面人物：黑格尔'))
assert.ok(portraitPrompt.includes(portraitPlan.direction.lighting))
assert.ok(portraitPrompt.includes(portraitPlan.direction.medium))
assert.ok(!portraitPrompt.includes('人物在上部偏左'), '方向应覆盖简报里重复的构图')
// 用户自填画风时，艺术方向完全不叠加
assert.ok(
  !buildCoverPrompt('书', '', '极简线描', 'overlay', '意象', {
    figures: artInput.figures,
    artDirection: portraitPlan.direction,
    framing: portraitPlan.framing
  }).includes('取景：')
)

// === 成品设计语言：双色孔版、文字即图形、系列化配色、程序化生成 ===
assert.equal(COVER_FINISHES.length, 2)
assert.equal(COVER_TITLE_STYLES.length, 2)
assert.ok(DUOTONE_PALETTES.length >= 6)
// 双色按种子稳定：同一作者/同一本书反复生成一致
assert.deepEqual(pickDuotonePalette('刘慈欣'), pickDuotonePalette('刘慈欣'))
assert.ok(
  new Set(Array.from({ length: 20 }, (_, i) => pickDuotonePalette(`seed-${i}`).shadow)).size > 1
)
// 系列化配色键：同作者归为一系列，没有作者时用丛书前缀
assert.equal(coverSeriesKey('黑格尔', '精神现象学'), 'author:黑格尔')
assert.equal(coverSeriesKey('', '精神现象学：黑格尔的体系'), 'series:精神现象学')
// 成品质感/标题风格归一化
assert.equal(normalizeCoverFinish(undefined), 'natural')
assert.equal(normalizeCoverFinish('duotone'), 'duotone')
assert.equal(normalizeCoverFinish('vintage'), 'natural')
assert.equal(normalizeCoverTitleStyle(undefined), 'classic')
assert.equal(normalizeCoverTitleStyle('artistic'), 'artistic')
assert.equal(normalizeCoverTitleStyle('poster'), 'classic')
// 程序化生成是合法艺术方向，但不会被 auto 随机选中
assert.equal(normalizeCoverArtDirection('generative'), 'generative')
assert.equal(pickCoverArtPlan({ ...artInput, seed: 'gen' }).direction.id === 'generative', false)
// 配置默认值
assert.equal(defaults.finish, 'natural')
assert.equal(defaults.titleStyle, 'classic')
assert.equal(defaults.seriesDesign, true)
assert.equal(normalizeCoverImageSettings({ finish: 'duotone' }).finish, 'duotone')
assert.equal(normalizeCoverImageSettings({ titleStyle: 'artistic' }).titleStyle, 'artistic')
assert.equal(normalizeCoverImageSettings({ seriesDesign: false }).seriesDesign, false)

// === 去书籍套路：不要让每本封面都变成书房/摊开的书/纸张 ===
const clicheBrief = parseCoverBrief(
  '题材：哲学\n主体：摊开的书\n辅助元素：手稿、纸张、烛台\n场景：安静的旧书房，书桌与书架'
)
assert.equal(looksBookishCliché(clicheBrief), true)
const cleanedBrief = sanitizeBookishBrief(clicheBrief)
assert.equal(cleanedBrief.subject, '')
assert.equal(cleanedBrief.motifs, '烛台')
assert.equal(cleanedBrief.scene, '')
assert.ok(!cleanedBrief.imagery.includes('书'))
// 书籍史/出版主题不误杀：书就是本书的表现物
const bookHistoryBrief = parseCoverBrief(
  '题材：出版\n书名：印刷术的故事\n主体：摊开的书\n场景：旧书房'
)
assert.equal(looksBookishCliché(bookHistoryBrief), false)
// 领域物证不受影响
const astronomyBrief = parseCoverBrief(
  '题材：科普\n主体：黄铜星盘\n辅助元素：望远镜、星图\n场景：天文台圆顶下'
)
assert.equal(looksBookishCliché(astronomyBrief), false)
assert.deepEqual(sanitizeBookishBrief(astronomyBrief), astronomyBrief)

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
// 简报（场景/氛围/媒介等）变化也要换图：briefKey 参与哈希
assert.notEqual(
  coverBackgroundCacheKey(baseKey, '书', '作者', '意象', 'scene-a'),
  coverBackgroundCacheKey(baseKey, '书', '作者', '意象', 'scene-b')
)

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

// === 多生图引擎：旧单卡迁移、新列表优先、默认卡回落 ===

// 上一版日常版可能已填 Key：迁移成第一张卡，字段原样保留
const migrated = mergeAiSettings({
  coverImage: {
    enabled: true,
    provider: 'siliconflow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-legacy-123',
    model: 'Kwai-Kolors/Kolors',
    size: '960x1280',
    stylePrompt: '水墨',
    textMode: 'native'
  }
})
assert.equal(migrated.coverEngines.length, 1)
assert.equal(migrated.coverEngines[0].apiKey, 'sk-legacy-123')
assert.equal(migrated.coverEngines[0].provider, 'siliconflow')
assert.equal(migrated.coverEngines[0].model, 'Kwai-Kolors/Kolors')
assert.equal(migrated.coverEngines[0].size, '960x1280')
assert.equal(migrated.coverEngines[0].stylePrompt, '水墨')
assert.equal(migrated.coverEngines[0].textMode, 'native')
assert.equal(migrated.coverActiveId, migrated.coverEngines[0].id)

// 新列表优先：旧字段只填空缺，绝不覆盖多卡里已保存的 Key
const multi = mergeAiSettings({
  coverImage: { apiKey: 'legacy-should-not-win' },
  coverEngines: [
    { id: 'a', name: 'A', provider: 'sensenova', apiKey: 'key-a', enabled: true },
    { id: 'b', name: 'B', provider: 'zhipu', apiKey: 'key-b', enabled: true }
  ],
  coverActiveId: 'b'
})
assert.equal(multi.coverEngines.length, 2)
assert.equal(multi.coverEngines[0].apiKey, 'key-a')
assert.equal(multi.coverEngines[1].apiKey, 'key-b')
assert.equal(multi.coverActiveId, 'b')
assert.equal(resolveCoverEngine(multi).name, 'B')
assert.equal(resolveCoverEngine(multi).apiKey, 'key-b')

// 默认 id 指向已删卡 / 写错值 → 回落第一张，不让书架发空请求
const badActive = mergeAiSettings({
  coverEngines: [
    { id: 'x', name: 'X', apiKey: 'kx' },
    { id: 'y', name: 'Y', apiKey: 'ky' }
  ],
  coverActiveId: 'deleted'
})
assert.equal(badActive.coverActiveId, 'x')
assert.equal(resolveCoverEngine(badActive).id, 'x')
const afterDelete = mergeAiSettings({
  coverEngines: [{ id: 'y', name: 'Y', apiKey: 'ky' }],
  coverActiveId: 'deleted'
})
assert.equal(resolveCoverEngine(afterDelete).id, 'y')

// 手改坏/复制出来的重复 id 强制加后缀，避免「设为默认」指向错卡
const dup = normalizeCoverEngines({ coverEngines: [{ id: 'same' }, { id: 'same' }] })
assert.notEqual(dup[0].id, dup[1].id)

// 空输入给一张可用的默认卡
const empty = mergeAiSettings(undefined)
assert.equal(empty.coverEngines.length, 1)
assert.equal(empty.coverEngines[0].provider, 'sensenova')
assert.equal(empty.coverActiveId, 'cover-default')

// 编辑一张卡不串配置到另一张（设置页 updateCover 的语义）
const edited = multi.coverEngines.map((e) => (e.id === 'a' ? { ...e, model: 'changed' } : e))
assert.equal(edited.find((e) => e.id === 'b')?.model, multi.coverEngines[1].model)

// === 内容意象：从章节/正文提炼画面描述，让封面与书的内容相关 ===

// prompt 必须把意象写进去；用户看到的默认提示词只是创作描述，不含否定清单
const withConcept = buildCoverPrompt('三体', '刘慈欣', undefined, 'overlay', '戈壁夜色里孤寂的红色灯塔')
assert.ok(withConcept.includes('戈壁夜色里孤寂的红色灯塔'))
assert.ok(withConcept.includes('为「三体」'))
assert.ok(withConcept.includes(COVER_POSITIVE_SURFACE_HINT))
assert.ok(!withConcept.includes('主题线索：'))
assert.ok(DEFAULT_COVER_STYLE_PROMPT.startsWith('画面只有一个明确的主体'))
assert.ok(!DEFAULT_COVER_STYLE_PROMPT.includes('不含任何文字'))

// 换意象 = 换图：内容意象必须参与背景缓存键
assert.notEqual(
  coverBackgroundCacheKey(baseKey, '三体', '刘慈欣', '雨夜旧书店'),
  coverBackgroundCacheKey(baseKey, '三体', '刘慈欣', '戈壁灯塔')
)
assert.equal(
  coverBackgroundCacheKey(baseKey, '三体', '刘慈欣', '雨夜旧书店'),
  coverBackgroundCacheKey(baseKey, '三体', '刘慈欣', '雨夜旧书店')
)

// 内容线索：过滤「第N章」这类无信息标题，保留有意义的，正文样本有上限
const clues = collectCoverClues({
  chapters: [
    { title: '第一章' },
    { title: '雨夜来客' },
    { title: '第二章' },
    { title: '旧书店的灯' },
    { title: 'Chapter 3' },
    { title: '远方的信' }
  ],
  sentences: ['开头第一句。', '开头第二句。', '']
})
assert.deepEqual(clues.chapterTitles, ['雨夜来客', '旧书店的灯', '远方的信'])
// 短文整段取，不重复喂开头
assert.equal(clues.excerpts, '开头第一句。开头第二句。')
assert.deepEqual(clues.sampledAt, [0])

// 长书多点抽样：开头 / 四分之一 / 一半 / 四分之三
const longBook = collectCoverClues({
  sentences: Array.from({ length: 200 }, (_, i) => `第${i + 1}句内容。`)
})
assert.deepEqual(longBook.sampledAt, [0, 50, 100, 150])
assert.ok(longBook.excerpts.includes('第1句内容'))
assert.ok(longBook.excerpts.includes('第51句内容'))
assert.ok(longBook.excerpts.includes('第101句内容'))
assert.ok(longBook.excerpts.includes('第151句内容'))

// 版权页线索只取书首 40 句、800 字
assert.ok(clues.frontMatter.includes('开头第一句'))
const frontBook = collectCoverClues({
  sentences: Array.from({ length: 60 }, (_, i) => `第${i + 1}句。`)
})
assert.ok(frontBook.frontMatter.includes('第1句'))
assert.ok(frontBook.frontMatter.includes('第40句'))
assert.ok(!frontBook.frontMatter.includes('第41句'))
assert.ok(frontBook.frontMatter.length <= 800)

// 章节多时均匀抽样，首尾都保留
const manyTitles = Array.from({ length: 10 }, (_, i) => ({ title: `第${i + 1}夜的梦` }))
const evenly = collectCoverClues({ chapters: manyTitles })
assert.equal(evenly.chapterTitles.length, 8)
assert.equal(evenly.chapterTitles[0], '第1夜的梦')
assert.equal(evenly.chapterTitles[7], '第10夜的梦')
// 全是流水章号时退回原样，至少给模型一点线索
const numberedOnly = collectCoverClues({ chapters: [{ title: '第一章' }, { title: '第二章' }] })
assert.deepEqual(numberedOnly.chapterTitles, ['第一章', '第二章'])
assert.equal(collectCoverClues(null).chapterTitles.length, 0)
assert.equal(buildRuleConcept(clues), '围绕「雨夜来客、旧书店的灯、远方的信」展开的场景')
assert.equal(buildRuleConcept(collectCoverClues(null)), '')

// aux 输出清洗：去包装/元词/换行，限长
assert.equal(
  sanitizeCoverConcept('  画面描述：雨夜旧书店的一盏灯\n暖黄色光晕。  '),
  '雨夜旧书店的一盏灯 暖黄色光晕。'
)
assert.equal(sanitizeCoverConcept('「雪原上的孤独旅人」'), '雪原上的孤独旅人')
assert.equal(sanitizeCoverConcept(''), '')
assert.ok(sanitizeCoverConcept('景'.repeat(200)).length <= 80)

// === 封面文字：规则只做预处理与闸门，语义交给 AI ===
assert.equal(preprocessCoverTitle('三体(1).txt'), '三体(1)') // 只去扩展名，括号留给 AI
assert.equal(preprocessCoverTitle('《白鹿原》'), '白鹿原')
assert.equal(preprocessCoverTitle('The Three-Body Problem'), 'The Three-Body Problem')
assert.equal(preprocessCoverAuthor('佚名'), '')
assert.equal(preprocessCoverAuthor('未知作者'), '')
assert.equal(preprocessCoverAuthor('Administrator'), '')
assert.equal(preprocessCoverAuthor('—'), '')
assert.equal(preprocessCoverAuthor('作者：刘慈欣'), '刘慈欣')
// 完整署名保留：作者还是作者+译者由 aux 读版权页决定
assert.equal(preprocessCoverAuthor('黑格尔 著，先刚 译'), '黑格尔 著，先刚 译')

// AI 不可用时的兜底：从「标题_作者_译者_扫描版」拆出书名与作者
assert.deepEqual(
  fallbackCoverText('资本主义的危机_萨米尔阿明_彭姝祎_贾瑞坤译_扫描版', '未知作者'),
  { title: '资本主义的危机', author: '萨米尔阿明' }
)
assert.deepEqual(
  fallbackCoverText('自由主义病毒_欧洲中心论批判_萨米尔阿明_王麟进译_扫描版', '未知作者'),
  { title: '自由主义病毒', author: '萨米尔阿明' }
)
assert.deepEqual(fallbackCoverText('三体', '刘慈欣'), { title: '三体', author: '刘慈欣' })

// 闸门：正常书名不接受换书；垃圾标题接受 AI 建议；错字级接受
assert.equal(pickCoverTitle('三体', '星际往事'), '三体')
assert.equal(pickCoverTitle('三休', '三体'), '三体')
assert.equal(pickCoverTitle('book_2024_final', '活着'), '活着')
assert.equal(pickCoverTitle('三体', ''), '三体')
assert.equal(
  pickCoverTitle('资本主义的危机 (z-library.sk, 1lib.sk, z-lib.sk)', '资本主义的危机'),
  '资本主义的危机'
)
// 作者：原名缺失/占位时允许 AI 补编号；拒绝句子式乱写
assert.equal(pickCoverAuthor('', '刘慈欣'), '刘慈欣')
assert.equal(pickCoverAuthor('未知作者', '萨米尔阿明'), '萨米尔阿明')
assert.equal(pickCoverAuthor('', '一位不愿透露姓名的作者。'), '')
assert.equal(pickCoverAuthor('', '黑格尔 著，先刚 译'), '黑格尔 著，先刚 译')
assert.equal(pickCoverAuthor('刘慈新', '刘慈欣'), '刘慈欣')
assert.equal(pickCoverAuthor('刘慈欣', '余华'), '刘慈欣')
// AI 补上译者但保留原作者：接受完整署名
assert.equal(pickCoverAuthor('黑格尔', '黑格尔 著，先刚 译'), '黑格尔 著，先刚 译')
// 带国籍与间隔号的写法也认（本地模型实测输出）
assert.equal(
  pickCoverAuthor('萨米尔阿明', '[埃及] 萨米尔·阿明 著 彭姝祎 贾瑞坤 译'),
  '[埃及] 萨米尔·阿明 著 彭姝祎 贾瑞坤 译'
)
assert.equal(shouldSplitCoverTitle('活着'), false)
assert.equal(shouldSplitCoverTitle('百年孤独的一百种读法'), true)
assert.equal(titleSimilarity('三体', '三体'), 1)
assert.ok(looksLikeJunkTitle('book_2024_final'))
assert.ok(!looksLikeJunkTitle('1984'))

console.log('AI cover ok')
