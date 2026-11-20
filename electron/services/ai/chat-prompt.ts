import type {
  AiChatNoteRef,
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

/** 实体卡层预算（背景知识，优先级低于证据） */
export const ENTITY_CARDS_MAX_CHARS = 2000
const ENTITY_CARDS_MAX_ITEMS = 8
const ENTITY_CARDS_POLICY =
  '下面是本书的人物/概念索引（用户已建立的书内索引）：可用于理解称谓、指代与术语含义。它不是原文，不要当作引用来源，也不要用它替代书内检索；索引与正文冲突时以正文为准。'

/** 实体卡层：只作背景知识，不参与引用编号，自带封顶 */
export function entityCardsPrompt(payload: AiChatPayload): AiPromptMessage[] {
  const cards = (payload.entityCards || [])
    .filter((card) => card && card.name && card.definition?.trim())
    .slice(0, ENTITY_CARDS_MAX_ITEMS)
  if (cards.length === 0) return []
  const budget = perItemBudget(cards.length, ENTITY_CARDS_MAX_CHARS)
  const body = cards
    .map((card) => {
      const aliases =
        card.aliases.length > 0 ? `（又称：${card.aliases.slice(0, 3).join('、')}）` : ''
      return `- ${card.name}${aliases}：${clipTextHeadTail(card.definition, budget)}`
    })
    .join('\n')
  return [
    { role: 'system' as const, content: ENTITY_CARDS_POLICY },
    { role: 'user' as const, content: `<entity-cards>\n${body}\n</entity-cards>` }
  ]
}

/** 笔记层总预算：自带封顶，不参与 60000 丢弃链（证据/引用/历史层永不丢弃） */
export const NOTE_EVIDENCE_MAX_CHARS = 4000
const NOTE_EVIDENCE_MAX_ITEMS = 12
const NOTE_EVIDENCE_POLICY =
  '用户阅读笔记是本人写下的判断，可作为参考证据，但不是书籍原文：引用笔记时用 [M1]、[M2] 这样的编号标注；笔记与书内原文冲突时以原文为准并指出差异；没有笔记可依据时不要编造笔记。'

/** 归一化笔记层：去空、按句子+原文去重、限制条数 */
export function normalizedNotes(payload: AiChatPayload): AiChatNoteRef[] {
  const seen = new Set<string>()
  const notes: AiChatNoteRef[] = []
  for (const item of payload.notes || []) {
    const quote = (item.quote || '').trim()
    if (!quote) continue
    const key = `${item.sentenceIndex}:${quote}`
    if (seen.has(key)) continue
    seen.add(key)
    notes.push({ ...item, quote, note: item.note?.trim() || undefined })
    if (notes.length >= NOTE_EVIDENCE_MAX_ITEMS) break
  }
  return notes
}

export function noteEvidencePrompt(payload: AiChatPayload): AiPromptMessage[] {
  const notes = normalizedNotes(payload)
  if (notes.length === 0) return []
  const budget = perItemBudget(notes.length, NOTE_EVIDENCE_MAX_CHARS)
  const body = notes
    .map((note, index) => {
      const quote = clipTextHeadTail(note.quote, budget)
      const comment = note.note ? `\n   我的批注：${note.note}` : ''
      return `[M${index + 1}] 第 ${note.sentenceIndex + 1} 句：${quote}${comment}`
    })
    .join('\n\n')
  return [
    { role: 'system' as const, content: NOTE_EVIDENCE_POLICY },
    { role: 'user' as const, content: `<my-notes>\n${body}\n</my-notes>` }
  ]
}

const TRANSCRIPT_ASK_POLICY =
  '下面是用户本次朗读/口述的转写材料（含朗读原文、评论与提问）：这是用户说的话，不是书籍原文。' +
  '引用用户说过的话用 [T1]、[T2] 这样的编号；回答里要区分「用户说的」「书里写的」；' +
  '不要把口述当成原文引用，也不要替用户补出他没说过的内容；标注「人工改稿」的段是用户自己改过的文字。'

const MEMORY_ASK_POLICY =
  '下面是用户此前的认知记忆（来自既往录音整理，可能已过时）：引用用 [K1]、[K2] 这样的编号；' +
  'status=needs_review 的条目要提示「待复核」；它是用户自己的判断，不是书籍原文，不要用记忆替代原文证据。'

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** 本次口述材料层（自带 12000 字符封顶，不参与 60000 丢弃链） */
export function transcriptAskPrompt(payload: AiChatPayload): AiPromptMessage[] {
  const context = payload.transcriptContext
  if (!context || !Array.isArray(context.segments) || context.segments.length === 0) return []
  const budget = perItemBudget(context.segments.length, 12_000)
  const body = context.segments
    .map((segment, index) => {
      const intent =
        segment.intent === 'comment'
          ? '评论'
          : segment.intent === 'question'
            ? '提问'
            : segment.intent === 'reading'
              ? '朗读'
              : '未定'
      const edited = segment.edited ? '（人工改稿）' : ''
      return `[T${index + 1}] ${clock(segment.startTime)} ${intent}${edited}：${clipTextHeadTail(segment.text, budget)}`
    })
    .join('\n')
  const omitted = context.omitted
    ? `\n…（因预算省略 ${context.omitted.segments} 段 / ${context.omitted.chars} 字）…`
    : ''
  return [
    { role: 'system' as const, content: TRANSCRIPT_ASK_POLICY },
    { role: 'user' as const, content: `<oral-transcript>\n${body}${omitted}\n</oral-transcript>` }
  ]
}

/** 认知记忆材料层（自带 4000 字符封顶） */
export function memoryAskPrompt(payload: AiChatPayload): AiPromptMessage[] {
  const context = payload.memoryContext
  if (!context || !Array.isArray(context.claims) || context.claims.length === 0) return []
  const budget = perItemBudget(context.claims.length, 4_000)
  const scopeNote =
    context.scope === 'global' ? '（来源：不分书的全局记忆）' : context.scope === 'wiki' ? '（来源：LLM Wiki）' : '（来源：本书记忆）'
  const body = context.claims
    .map((claim, index) => {
      const flags = [claim.kind, claim.status === 'needs_review' ? '待复核' : claim.status, claim.chapterKey || '']
        .filter(Boolean)
        .join('][')
      const evidence = (claim.evidence || [])
        .map((item) => item.quote?.trim())
        .filter((quote): quote is string => !!quote)
        .slice(0, 2)
        .map((quote) => `（原话：「${clipTextHeadTail(quote, 120)}」）`)
        .join('')
      return `[K${index + 1}][${flags}] ${clipTextHeadTail(claim.text, budget)}${evidence}`
    })
    .join('\n')
  const omitted = context.omitted ? `\n…（因预算省略 ${context.omitted} 条）…` : ''
  return [
    { role: 'system' as const, content: MEMORY_ASK_POLICY + scopeNote },
    { role: 'user' as const, content: `<my-memory>\n${body}${omitted}\n</my-memory>` }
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
 * prompt 总字符预算守卫。各层各自有上限，但全文注入 + 证据 + web + 历史可同时存在，
 * 叠加可能超出模型上下文窗口被静默截断。超预算时按优先级丢弃最胖且最可替代的层：
 * 1) chapter-full-text → 2) web-results → 3) reader-context。
 * systemPrompt / 证据 / 选中引用 / 历史始终保留。
 */
export const MAX_PROMPT_CHARS = 60000
const FULL_TEXT_TAG = '<chapter-full-text>'
const WEB_RESULTS_TAG = '<web-results>'
const READER_CONTEXT_TAG = '<reader-context>'

function totalChars(messages: AiPromptMessage[]): number {
  return messages.reduce((sum, m) => sum + m.content.length, 0)
}

function dropLayer(messages: AiPromptMessage[], tag: string): AiPromptMessage[] {
  return messages.filter((m) => !m.content.includes(tag))
}

export interface PromptBudgetReport {
  /** 被整条省略的消息数（只省略更早的，当前提问永远保留） */
  droppedMessages: number
  /** 被头尾截断的消息数 */
  clippedMessages: number
}

/**
 * 硬上限守卫：上面的丢层顺序只处理「可丢弃的大层」，历史 / 证据 / 引用叠起来仍可能超限
 * （例如 10 条各 1 万字的对话）。这里做最后一刀：
 * - 系统消息与**最后一条**（当前提问）保留，提问本身超长时头尾截断
 * - 历史从最近往前装，装不下的整条省略，装不下的「最近一条」头尾截断
 * - 省略量写进一条 system 说明，不静默缩水
 */
export function enforcePromptBudget(
  messages: AiPromptMessage[],
  maxChars: number = MAX_PROMPT_CHARS,
  report?: PromptBudgetReport
): AiPromptMessage[] {
  if (messages.length === 0) return messages
  const total = totalChars(messages)
  if (total <= maxChars) return messages

  const leadingSystem: AiPromptMessage[] = []
  let firstBodyIdx = 0
  while (firstBodyIdx < messages.length && messages[firstBodyIdx].role === 'system') {
    leadingSystem.push(messages[firstBodyIdx])
    firstBodyIdx += 1
  }
  const body = messages.slice(firstBodyIdx)
  if (body.length === 0) return messages

  const lastRaw = body[body.length - 1]
  const middle = body.slice(0, -1)
  const systemChars = totalChars(leadingSystem)
  let last = lastRaw
  let clipped = 0
  // 当前提问本身就可能超长：先保证它 + system 能装进预算
  const roomForLast = Math.max(500, maxChars - systemChars - 80)
  if (last.content.length > roomForLast) {
    last = { role: last.role, content: clipTextHeadTail(last.content, roomForLast) }
    clipped += 1
  }

  // 给「已省略 N 条」说明预留位置，否则说明本身会把总量再顶破
  const NOTE_RESERVE = 200
  let available = maxChars - systemChars - last.content.length - NOTE_RESERVE
  let dropped = 0
  let index = middle.length - 1
  const keptRev: AiPromptMessage[] = []
  while (index >= 0) {
    const m = middle[index]
    if (m.content.length <= available) {
      keptRev.unshift(m)
      available -= m.content.length
      index -= 1
      continue
    }
    // 放不下：最近一条做头尾截断保留要点，更早的整条省略
    if (available >= 240) {
      keptRev.unshift({ role: m.role, content: clipTextHeadTail(m.content, available - 24) })
      clipped += 1
      index -= 1
    }
    dropped += index + 1
    break
  }

  const out: AiPromptMessage[] = [...leadingSystem]
  if (dropped > 0 || clipped > 0) {
    const notes = [
      dropped > 0 ? `已省略更早的 ${dropped} 条消息` : '',
      clipped > 0 ? `已压缩 ${clipped} 条过长内容` : ''
    ].filter(Boolean)
    out.push({
      role: 'system',
      content: `（上下文长度超出预算：${notes.join('，')}；如需更早的内容请重新提问或缩小检索范围）`
    })
  }
  out.push(...keptRev, last)

  if (report) {
    report.droppedMessages += dropped
    report.clippedMessages += clipped
  }
  console.warn(
    `[prompt-budget] 硬上限裁剪：省略 ${dropped} 条消息、压缩 ${clipped} 条（${total} → 约 ${totalChars(out)} 字符，上限 ${maxChars}）`
  )
  return out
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
  /** out 参数：报告预算守卫裁剪了什么，供调用方标记工具痕迹 / 提示用户 */
  budgetInfo?: {
    webTrimmed?: boolean
    webDropped?: boolean
    /** 硬上限阶段被整条省略的历史消息数 */
    historyDropped?: number
    /** 硬上限阶段被头尾截断的消息数 */
    historyClipped?: number
  }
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
    // 始终附带检索证据（启用检索且有结果时），即使已注入全文
    ...sourcePrompt(sources, settings.retrieval.maxContextChars, settings.chat.evidencePrompt),
    ...webResultsPrompt(webResults),
    // 书籍索引实体卡（背景知识）→ 用户笔记（证据）→ 选中引用
    ...entityCardsPrompt(payload),
    ...noteEvidencePrompt(payload),
    // 本次口述 / 认知记忆（用户主动提问时才有）→ 选中引用
    ...transcriptAskPrompt(payload),
    ...memoryAskPrompt(payload),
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

  // 总预算守卫：超限时按优先级丢弃（全文 → web（先截断保底）→ 读者上下文）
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

  // 最后一刀：丢层之后历史/证据/引用叠加仍可能超限，必须压到预算内才算数
  const report: PromptBudgetReport = { droppedMessages: 0, clippedMessages: 0 }
  guarded = enforcePromptBudget(guarded, MAX_PROMPT_CHARS, report)
  if (budgetInfo) {
    if (report.droppedMessages > 0) budgetInfo.historyDropped = report.droppedMessages
    if (report.clippedMessages > 0) budgetInfo.historyClipped = report.clippedMessages
  }
  return guarded
}
