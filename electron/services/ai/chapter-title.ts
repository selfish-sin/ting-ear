/**
 * AI 章节名生成服务（阅读页手动触发，小任务档：aux 引擎 + 固定关思考）。
 *
 * 目标章节由渲染层按 isAiRenamableTitle 过滤（仅程序拼接/占位名），
 * 本服务只负责：请求校验 → prompt 构造 → 有界并发生成 → 输出解析。
 * 解析层强制「结果必须是 original 形态」，从根上杜绝
 * AI 输出占位/编号/拼接样式标题造成的重复生成陷阱（幂等由形态判定天然保证）。
 */
import { collectStreamText } from './llm-caller'
import type { AiLlmSettings, AiPromptMessage } from '../../../src/global'
import { classifyChapterTitle } from '../../../src/utils/chapterBuilder'

export interface ChapterTitleRequestItem {
  /** chapters 下标 */
  index: number
  /** 当前标题（诊断用，不参与生成） */
  title: string
  /** 章节开头内容样本（渲染层切好，主进程再截一次防超大 payload） */
  sampleText: string
  sentenceCount: number
}

export interface ChapterTitleResultItem {
  index: number
  title?: string
  error?: string
}

const CONCURRENCY = 2
const SAMPLE_MAX_CHARS = 400
const TITLE_MAX_CHARS = 16
const MAX_ITEMS = 500

/** 校验并规整 IPC 请求条目；非法返回 null（错误可见，不静默） */
export function normalizeChapterTitleItems(raw: unknown): ChapterTitleRequestItem[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ITEMS) return null
  const out: ChapterTitleRequestItem[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null
    const rec = item as Record<string, unknown>
    const index =
      typeof rec.index === 'number' && Number.isInteger(rec.index) && rec.index >= 0
        ? rec.index
        : null
    if (index === null) return null
    const sentenceCount =
      typeof rec.sentenceCount === 'number' && Number.isFinite(rec.sentenceCount) && rec.sentenceCount >= 0
        ? rec.sentenceCount
        : null
    if (sentenceCount === null) return null
    const title = typeof rec.title === 'string' ? rec.title : ''
    const sampleText = typeof rec.sampleText === 'string' ? rec.sampleText : ''
    out.push({
      index,
      title,
      sampleText: sampleText.slice(0, SAMPLE_MAX_CHARS),
      sentenceCount
    })
  }
  return out
}

/**
 * 解析模型输出为干净标题；无效返回 null。
 * 步骤：trim → 整体形态防护（拼接/占位/纯编号样式直接拒绝，防「第一章 · 第二章」
 * 被编号剥除啃成半截）→ 剥首尾引号/书名号 → 剥「第X章/部分」前缀 → 剥"1."/"一、"
 * → 截 16 字 → 净标题二次形态防护（挡「未命名」等引号内漏网）。
 */
export function parseChapterTitleOutput(raw: string): string | null {
  let t = (raw || '').trim()
  if (!t) return null
  if (classifyChapterTitle(t) !== 'original') return null
  t = t
    .replace(/^["'「『“”《〈]+/, '')
    .replace(/["'」』”》〉]+$/, '')
    .trim()
  const numbered = t.match(/^第\s*[0-9一二三四五六七八九十百千零两]+\s*[章回节部卷篇集部分][：:·．.\s]*/)
  if (numbered) t = t.slice(numbered[0].length).trim()
  t = t
    .replace(/^[0-9]{1,3}[.、．]\s*/, '')
    .replace(/^[一二三四五六七八九十]{1,3}[、]\s*/, '')
    .trim()
  if (t.length > TITLE_MAX_CHARS) t = t.slice(0, TITLE_MAX_CHARS)
  if (t.length < 2) return null
  if (classifyChapterTitle(t) !== 'original') return null
  return t
}

/** LLM 单次调用（可注入以便测试并发编排） */
export type CallText = (
  engine: AiLlmSettings,
  messages: AiPromptMessage[],
  signal: AbortSignal
) => Promise<string>

const defaultCallText: CallText = (engine, messages, signal) =>
  collectStreamText(engine, messages, signal, { maxTokens: 48 })

/** 单章生成；失败返回 error（保留原标题由调用方决定） */
async function generateOne(
  engine: AiLlmSettings,
  bookTitle: string,
  item: ChapterTitleRequestItem,
  signal: AbortSignal,
  callText: CallText
): Promise<ChapterTitleResultItem> {
  try {
    const sample = item.sampleText.trim()
    if (sample.length < 20) {
      return { index: item.index, error: '章节内容样本过短，无法生成' }
    }
    const messages: AiPromptMessage[] = [
      {
        role: 'system',
        content:
          '你是书籍章节标题生成器。根据给出的章节开头内容，生成一个 2-16 字的章节标题，概括本章核心内容。'
      },
      {
        role: 'user',
        content: `书名：《${bookTitle}》\n本章开头内容：\n${sample}\n\n只输出标题本身，不要引号、编号、「第X章/部分」字样、标点或解释。`
      }
    ]
    const raw = await callText(engine, messages, signal)
    const title = parseChapterTitleOutput(raw)
    if (!title) return { index: item.index, error: '模型输出无法解析为有效标题' }
    return { index: item.index, title }
  } catch (error) {
    return { index: item.index, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 有界并发（2）批量生成。单章失败不影响其余；abort 后停止派发新任务。
 * 返回按 index 升序，与 items 一一对应（每项都有结果）。
 */
export async function generateChapterTitles(
  engine: AiLlmSettings,
  bookTitle: string,
  items: ChapterTitleRequestItem[],
  signal: AbortSignal,
  callText: CallText = defaultCallText
): Promise<ChapterTitleResultItem[]> {
  const results: ChapterTitleResultItem[] = []
  let next = 0
  const workerCount = Math.max(1, Math.min(CONCURRENCY, items.length))
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < items.length && !signal.aborted) {
      const item = items[next++]
      results.push(await generateOne(engine, bookTitle, item, signal, callText))
    }
  })
  await Promise.all(workers)
  if (signal.aborted) {
    for (const item of items) {
      if (!results.some((r) => r.index === item.index)) {
        results.push({ index: item.index, error: '已取消' })
      }
    }
  }
  return results.sort((a, b) => a.index - b.index)
}
