import type {
  AiChatPayload,
  AiPromptMessage,
  AiQuestionCategory,
  AiSettings,
  AiSourceRef
} from '../../../src/global'
import { BUILTIN_TOOL_NAMES } from './tool-registry'
import { toWebSourceRefs } from './source-utils'
import type { WebSearchResult } from './web-search-service'
import { clipTextHeadTail, perItemBudget } from './text-budget'

function matchesPatterns(patterns: string[], text: string): boolean {
  return patterns.some((pattern) => {
    try {
      return new RegExp(pattern, 'i').test(text.trim())
    } catch {
      return false
    }
  })
}

/**
 * 强制调用某能力时自动临时开启对应开关（仅本轮生效，不写回设置）。
 * 让默认关闭的联网/论文/知识库（NMEM）也能在「强制」时被真正收集并执行。
 */
export const FORCE_CAP_TO_TOOL: Record<string, string> = {
  web: BUILTIN_TOOL_NAMES.webSearch,
  academic: BUILTIN_TOOL_NAMES.academicSearch,
  book: BUILTIN_TOOL_NAMES.searchBook,
  /** nmem 强制映射到独立的跨书知识库工具（原映射 search_book 在全库模式被过滤会产生空工具池） */
  nmem: BUILTIN_TOOL_NAMES.searchNmem
}
const VALID_FORCE_CAPS = new Set(Object.keys(FORCE_CAP_TO_TOOL))

/** 归一化本轮强制能力集合（新数组字段 + 兼容旧单值 forceToolName） */
export function normalizeForcedCaps(payload: AiChatPayload): string[] {
  const caps = Array.isArray(payload.forceToolNames)
    ? payload.forceToolNames.filter((c) => VALID_FORCE_CAPS.has(c))
    : []
  const legacy = payload.forceToolName?.trim()
  if (legacy) {
    if (legacy === BUILTIN_TOOL_NAMES.academicSearch) caps.push('academic')
    else if (legacy === BUILTIN_TOOL_NAMES.webSearch) caps.push('web')
    else if (legacy === BUILTIN_TOOL_NAMES.searchBook) caps.push('book')
  }
  return [...new Set(caps)]
}

export function withForcedToolsEnabled(settings: AiSettings, forcedCaps: string[]): AiSettings {
  if (forcedCaps.length === 0) return settings
  let next = settings
  for (const cap of forcedCaps) {
    if (cap === 'web' && !next.webSearch?.enabled) {
      next = { ...next, webSearch: { ...(next.webSearch ?? {}), enabled: true } }
    } else if (cap === 'academic' && !next.webSearch?.academicEnabled && !next.webSearch?.sciverseEnabled) {
      next = { ...next, webSearch: { ...(next.webSearch ?? {}), academicEnabled: true } }
    } else if (cap === 'book' && !next.retrieval?.enabled) {
      next = { ...next, retrieval: { ...(next.retrieval ?? {}), enabled: true } }
    } else if (cap === 'nmem' && !next.nmem?.enabled) {
      next = { ...next, nmem: { ...(next.nmem ?? {}), enabled: true } }
    }
  }
  return next
}

function normalizedQuotes(payload: AiChatPayload): string[] {
  return [...new Set((payload.quotes || []).map((quote) => quote.trim()).filter(Boolean))].slice(0, 5)
}

export function classifyQuestion(
  settings: AiSettings,
  payload: AiChatPayload
): AiQuestionCategory {
  if (normalizedQuotes(payload).length > 0) return 'selection'
  const lastUserText = [...payload.messages]
    .reverse()
    .find((message) => message.role === 'user')?.content || ''
  if (matchesPatterns(settings.chat.greetingPatterns, lastUserText)) return 'greeting'
  if (matchesPatterns(settings.chat.bookWidePatterns, lastUserText)) return 'book_wide'
  if (matchesPatterns(settings.chat.chapterPatterns, lastUserText)) return 'chapter'
  if (payload.autoContext?.trim()) return 'current_sentence'
  return 'general'
}

/** 书内预检索：问候跳过；已注入本章且不是全书问题则跳过（正文已在 prompt 里） */
export function shouldPrefetchBookRetrieve(
  category: AiQuestionCategory,
  hasChapterFullText: boolean
): boolean {
  if (category === 'greeting') return false
  if (hasChapterFullText && category !== 'book_wide') return false
  return true
}

/**
 * 联网/学术预检索：只在旧 prefetch 模式挡首字。
 * auto/tools 交给模型按需 tool，避免每问都等 Semantic Scholar。
 */
export function shouldPrefetchExternalEvidence(
  category: AiQuestionCategory,
  agentMode: AiSettings['agent']['mode'] | undefined
): boolean {
  if (category === 'greeting') return false
  return (agentMode || 'auto') === 'prefetch'
}

/** 书内预检索最多等这么久，超时先出字，避免 nmem 30s 把整轮拖死 */
export const PREFETCH_RETRIEVE_BUDGET_MS = 4000

export function retrieveWithBudget<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 书内证据注入：与工具路径共用 `text-budget` 的单点预算策略——
 * 单条预算 = `perItemBudget(条数, maxContextChars)`，每条 `clipTextHeadTail`（头尾分保、不切句）。
 * 不再「先到先吃满、后面的整条丢弃」，也不再 `slice(0, remaining)` 硬切头部。
 */
function sourcePrompt(
  sources: AiSourceRef[],
  maxContextChars: number,
  evidencePrompt: string
): AiPromptMessage[] {
  if (sources.length === 0) return []
  const budget = Math.max(0, maxContextChars)
  if (budget === 0) return []
  const per = perItemBudget(sources.length, budget)
  const sections: string[] = []
  let used = 0
  for (const source of sources) {
    const content = clipTextHeadTail(source.content.trim(), per)
    if (!content) continue
    const section = `来源 [${source.index}]（${source.chapterTitle}）：\n${content}`
    // 保条数优先：perItemBudget 已按条数均摊，正常不会走到这里；
    // 只有压到 PER_ITEM_MIN_CHARS 下限仍不够时才丢尾部条目
    if (used + section.length > budget && sections.length > 0) break
    used += section.length
    sections.push(section)
  }
  if (sections.length === 0) return []
  return [
    ...(evidencePrompt.trim()
      ? [{ role: 'system' as const, content: evidencePrompt }]
      : []),
    {
      role: 'user',
      content: `<book-evidence>\n${sections.join('\n\n')}\n</book-evidence>`
    }
  ]
}

export function webResultsPrompt(results: WebSearchResult[]): AiPromptMessage[] {
  if (results.length === 0) return []
  const refs = toWebSourceRefs(results)
  const sections = refs.map((r, i) => {
    const head = `[${r.citeKey || `W${r.index}`}] ${r.title}（${r.sourceType || '网页'}）`
    // 综合层：辅助模型要点在前做导引，原始片段附后保溯源（解析缺号的条目只渲染原文）
    const digest = results[i]?.digest?.trim()
    const body = digest
      ? `要点: ${digest}\n原文: ${r.snippet}`
      : r.snippet
    return `${head}\n${body}\n链接: ${r.url || '无'}`
  })
  return [
    {
      role: 'user',
      content: `<web-results>\n${sections.join('\n\n')}\n</web-results>`
    }
  ]
}

function readingContextPrompt(content: string, contextPrompt: string): AiPromptMessage[] {
  if (!content.trim()) return []
  return [
    ...(contextPrompt.trim()
      ? [{ role: 'system' as const, content: contextPrompt }]
      : []),
    {
      role: 'user',
      content: '<reader-context>\n' + content.trim() + '\n</reader-context>'
    }
  ]
}

function selectionPrompt(payload: AiChatPayload, policyPrompt: string): AiPromptMessage[] {
  const quotes = normalizedQuotes(payload)
  if (quotes.length === 0) return []
  return [
    ...(policyPrompt.trim()
      ? [{ role: 'system' as const, content: policyPrompt }]
      : []),
    {
      role: 'user',
      content: `<selected-quotes>\n${quotes
        .map((quote, index) => `引用 ${index + 1}：\n${quote}`)
        .join('\n\n')}\n</selected-quotes>`
    }
  ]
}

export function buildRetrievalQuery(
  payload: AiChatPayload,
  category: AiQuestionCategory = 'general'
): string {
  const lastUserText = [...payload.messages]
    .reverse()
    .find((message) => message.role === 'user')?.content || ''
  const parts: string[] = []
  if (lastUserText.trim()) parts.push(lastUserText.trim())
  const quotes = normalizedQuotes(payload)
  if (quotes.length > 0) parts.push(quotes.join(' '))
  // 书名只在全书问题里帮忙锁定源；当前句只在「解释这句」时附加。
  // 全库对话的 bookTitle 只是历史桶标签（哨兵），不能注入检索词污染 query
  if (category === 'book_wide' && payload.scope !== 'global' && payload.bookTitle?.trim()) {
    parts.push(payload.bookTitle.trim())
  }
  if (category === 'current_sentence' && payload.autoContext?.trim()) {
    for (const line of payload.autoContext.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.startsWith('当前句：')) {
        parts.push(trimmed.replace(/^当前句：/, ''))
      }
    }
  }
  const unique = [...new Set(parts.map((p) => p.trim()).filter(Boolean))]
  return unique.join(' ').slice(0, 800)
}

/**
 * 搜索词优化（专题聚焦）：去口语壳、疑问前缀与尾部语气词，让搜索引擎聚焦主题词。
 * 用于 web / academic 渠道；书内检索保留完整语义 query（向量检索需要上下文）。
 */
export function optimizeSearchQuery(raw: string, maxLen = 200): string {
  let q = (raw || '').trim()
  q = q.replace(
    /^(请|麻烦|帮我|帮我一下|请问|我想知道|我想问|你知道|不知道|能不能|能否|可以不可以)\s*(帮|给我)?\s*/g,
    ''
  )
  q = q.replace(/^(什么是|啥是|为什么|为何|怎么|如何|怎么样|解释一下|介绍一下|说说|讲讲)\s*/g, '')
  q = q.replace(/[？?！!。，,.\s]+$/g, '').trim()
  q = q.replace(/\s+/g, ' ')
  return q.slice(0, maxLen) || (raw || '').trim().slice(0, maxLen)
}

function fullTextPrompt(content: string, policyPrompt: string): AiPromptMessage[] {
  if (!content.trim()) return []
  return [
    ...(policyPrompt.trim()
      ? [{ role: 'system' as const, content: policyPrompt }]
      : []),
    {
      role: 'user',
      content: `<chapter-full-text>\n${content.trim()}\n</chapter-full-text>`
    }
  ]
}

/**
 * 全书模式的「全书大纲层」素材：主进程从 outlines/<bookId>.json 读 schema=3 摘要。
 * summaries 按章序（chapterIndex 升序）；totalChapters 来自书架索引（缺口占比判定）。
 */
export interface BookOutlineContext {
  summaries: Array<{ chapterIndex: number; summary: string }>
  totalChapters: number
}

/** 全书大纲缺口判定：有摘要的章不足总章数的一半 → 退化（不发大纲层，仅检索作答） */
export function isBookOutlineDegraded(outline: BookOutlineContext): boolean {
  return outline.summaries.length * 2 < Math.max(1, outline.totalChapters)
}

const BOOK_OUTLINE_TAG = '<book-outline>'
/** 全书大纲层预算：约 1.2 万字，超长按章序截断（宁可前面完整） */
const BOOK_OUTLINE_MAX_CHARS = 12000

function bookOutlinePrompt(
  summaries: Array<{ chapterIndex: number; summary: string }>,
  budget: number
): AiPromptMessage[] {
  const sections: string[] = []
  for (const { chapterIndex, summary } of summaries) {
    const section = `## 第${chapterIndex + 1}章\n\n${summary}`
    const next = sections.join('\n\n').length + section.length
    if (sections.length > 0 && next > budget) break
    sections.push(section)
  }
  if (sections.length === 0) return []
  return [
    {
      role: 'user',
      content: `以下是这本书各章的内容简述，按章节顺序排列，作为全书语境的参考：\n${BOOK_OUTLINE_TAG}\n${sections.join(
        '\n\n'
      )}\n${BOOK_OUTLINE_TAG}`
    }
  ]
}

/**
 * prompt 总字符预算守卫。各层各自有上限，但全文注入 + 大纲层 + 证据 + web + 历史可同时存在，
 * 叠加可能超出模型上下文窗口被静默截断。超预算时按优先级丢弃最胖且最可替代的层：
 * 1) chapter-full-text → 2) book-outline → 3) web-results → 4) reader-context。
 * systemPrompt / 证据 / 选中引用 / 历史始终保留。
 */
const MAX_PROMPT_CHARS = 60000
const FULL_TEXT_TAG = '<chapter-full-text>'
const WEB_RESULTS_TAG = '<web-results>'
const READER_CONTEXT_TAG = '<reader-context>'

function totalChars(messages: AiPromptMessage[]): number {
  return messages.reduce((sum, m) => sum + m.content.length, 0)
}

function dropLayer(messages: AiPromptMessage[], tag: string): AiPromptMessage[] {
  return messages.filter((m) => !m.content.includes(tag))
}

/**
 * 按预算缩放 web 结果：**保条数优先**，与工具路径（`fitToolPayload`）共用 `text-budget` 的单点策略——
 * 先按 `perItemBudget` 逐条头尾分保（保留 digest），再试算总长；只有结构开销吃光预算时才从尾部丢条。
 * 完全放不下返回 null（由调用方决定整层丢弃）。
 */
function scaleWebResults(
  messages: AiPromptMessage[],
  webResults: WebSearchResult[],
  budget: number
): AiPromptMessage[] | null {
  if (webResults.length === 0) return null
  const rest = messages.filter((m) => !m.content.includes(WEB_RESULTS_TAG))
  const room = budget - totalChars(rest)
  if (room <= 0) return null
  const per = perItemBudget(webResults.length, room)
  const trimmed = webResults.map((r) => ({
    ...r,
    snippet: clipTextHeadTail(r.snippet || '', per)
  }))
  for (let count = trimmed.length; count >= 1; count--) {
    const candidate = [...rest, ...webResultsPrompt(trimmed.slice(0, count))]
    if (totalChars(candidate) <= budget) return candidate
  }
  return null
}

export function buildPromptMessages(
  settings: AiSettings,
  payload: AiChatPayload,
  sources: AiSourceRef[] = [],
  webResults: WebSearchResult[] = [],
  /** out 参数：报告预算守卫是否裁剪 / 丢弃了 web 层，供调用方标记工具痕迹 */
  budgetInfo?: { webTrimmed?: boolean; webDropped?: boolean },
  /** 全书模式的「全书大纲层」素材；scope=book 时注入 */
  bookOutline?: BookOutlineContext | null
): AiPromptMessage[] {
  const recentMessages = payload.messages
    .slice(-settings.chat.maxHistoryMessages)
    .map(({ role, content }) => ({ role, content }))
  const category = classifyQuestion(settings, payload)
  const includeContext = Boolean(payload.autoContext?.trim()) && category !== 'greeting'
  // 全书模式：不注入当前章正文（渲染层也不传 injectFullText，这里双保险）
  const isBookScope = payload.scope === 'book'
  // 本章注入：与检索并存（当前章字数在上限内时每轮可注入，保证追问有正文）
  const includeFullText =
    !isBookScope &&
    Boolean(payload.injectFullText) &&
    Boolean(payload.fullText?.trim()) &&
    category !== 'greeting'
  // 全书大纲层：缺口过半（>50% 章无摘要）退化——不发层，仅检索作答
  const bookOutlineDegraded = isBookScope && !!bookOutline && isBookOutlineDegraded(bookOutline)
  const outlineLayer =
    isBookScope && bookOutline && !bookOutlineDegraded
      ? bookOutlinePrompt(bookOutline.summaries, BOOK_OUTLINE_MAX_CHARS)
      : []
  const webSearchPrompt =
    settings.webSearch?.prompt?.trim() ||
    '你已启用联网搜索。回答时请区分书籍内容与网络搜索结果，网络信息需注明来源。优先以书籍内容为准，网络搜索仅作补充。'

  let messages: AiPromptMessage[] = [
    ...(settings.chat.systemPrompt
      ? [{ role: 'system' as const, content: settings.chat.systemPrompt }]
      : []),
    ...(settings.webSearch?.enabled || settings.webSearch?.academicEnabled
      ? [{ role: 'system' as const, content: webSearchPrompt }]
      : []),
    ...(includeContext
      ? readingContextPrompt(payload.autoContext || '', settings.chat.readerContextPrompt)
      : []),
    ...(includeFullText
      ? fullTextPrompt(payload.fullText || '', settings.chat.fullTextInjectPrompt || '')
      : []),
    ...outlineLayer,
    // 始终附带检索证据（启用检索且有结果时），即使已注入全文
    ...sourcePrompt(sources, settings.retrieval.maxContextChars, settings.chat.evidencePrompt),
    ...webResultsPrompt(webResults),
    ...selectionPrompt(payload, settings.chat.selectionPrompt),
    ...recentMessages
  ]

  // 合并分散的 policy system 消息到首条 system：
  // 各 *Prompt helper 各自产出 [system(policy), user(content)]，拼接后 system 会出现在 user
  // 之后（如 fullTextInjectPrompt 的 system 在 readerContext 的 user 之后），部分严格供应商
  // （含 DeepSeek 某些状态）会因此回 400。合并后 system 只在首位，其后全是 user。
  {
    const systemParts: string[] = []
    const rest: AiPromptMessage[] = []
    let sawNonSystem = false
    for (const m of messages) {
      if (m.role === 'system' && !sawNonSystem) {
        // 首位前的 system（systemPrompt / webSearchPrompt）保留原位
        rest.push(m)
      } else if (m.role === 'system') {
        // 出现在 user 之后的 system policy：抽出内容，稍后合并进首条
        systemParts.push(m.content)
      } else {
        sawNonSystem = true
        rest.push(m)
      }
    }
    if (systemParts.length > 0) {
      // 把抽出的 policy 合并进第一条 system（若有），否则新建一条放最前
      const firstSysIdx = rest.findIndex((m) => m.role === 'system')
      if (firstSysIdx >= 0) {
        rest[firstSysIdx] = {
          ...rest[firstSysIdx],
          content: rest[firstSysIdx].content + '\n\n' + systemParts.join('\n\n')
        }
      } else {
        rest.unshift({ role: 'system', content: systemParts.join('\n\n') })
      }
      messages = rest
    }
  }

  // 总预算守卫：超限时按优先级丢弃（全文 → 大纲层 → web（先截断保底）→ 读者上下文）
  let guarded = messages
  const dropLabels: string[] = []
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    const next = dropLayer(guarded, FULL_TEXT_TAG)
    if (next.length !== guarded.length) {
      dropLabels.push(FULL_TEXT_TAG)
      guarded = next
    }
  }
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    const next = dropLayer(guarded, BOOK_OUTLINE_TAG)
    if (next.length !== guarded.length) {
      dropLabels.push(BOOK_OUTLINE_TAG)
      guarded = next
    }
  }
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    // web 层优先按预算截断保留部分条目，而非整层丢弃（避免"调了但模型没看到"）
    const scaled = scaleWebResults(guarded, webResults, MAX_PROMPT_CHARS)
    if (scaled) {
      guarded = scaled
      if (budgetInfo) budgetInfo.webTrimmed = true
    }
    if (totalChars(guarded) > MAX_PROMPT_CHARS) {
      const next = dropLayer(guarded, WEB_RESULTS_TAG)
      if (next.length !== guarded.length) {
        dropLabels.push(WEB_RESULTS_TAG)
        if (budgetInfo) budgetInfo.webDropped = true
        guarded = next
      }
    }
  }
  if (totalChars(guarded) > MAX_PROMPT_CHARS) {
    const next = dropLayer(guarded, READER_CONTEXT_TAG)
    if (next.length !== guarded.length) {
      dropLabels.push(READER_CONTEXT_TAG)
      guarded = next
    }
  }
  if (dropLabels.length > 0) {
    // 记录被丢层名，不静默丢弃
    console.warn(`[prompt-budget] 丢弃层: ${dropLabels.join(', ')}（总字符 ${totalChars(messages)} > ${MAX_PROMPT_CHARS}）`)
  }
  return guarded
}
