import type { AiLlmSettings } from '../../../src/global'
import { AiServiceError, collectStreamText } from './llm-caller'

/** 单章内容简述生成结果（纯 LLM，不落盘） */
export interface ChapterOutline {
  chapterIndex: number
  /** 纯文本内容简述；短章/失败时为 undefined 或空串 */
  summary?: string
  /** 生成时的目标字数档位 */
  summaryLength?: number
  /** 生成失败时的错误信息 */
  error?: string
}

export const SHORT_CHAPTER_SENTENCE_LIMIT = 10

export function isShortChapter(sentenceCount: number): boolean {
  return sentenceCount <= SHORT_CHAPTER_SENTENCE_LIMIT
}

/** 默认字数路由档位（与 aiSettings.ts AI_DEFAULTS.chat.outlineLengthTiers 保持一致） */
export const DEFAULT_OUTLINE_LENGTH_TIERS: Array<{ maxChars: number; targetWords: number }> = [
  { maxChars: 2000, targetWords: 0 },
  { maxChars: 4000, targetWords: 100 },
  { maxChars: 8000, targetWords: 500 },
  { maxChars: 20000, targetWords: 1000 },
  { maxChars: 50000, targetWords: 2000 },
  { maxChars: Infinity, targetWords: 5000 }
]

/**
 * 按章节字符数智能路由目标简述字数。
 * tiers 按 maxChars 升序，命中第一个 maxChars >= charCount 的档位返回其 targetWords。
 * ≤阈值返回 0 表示不生成（短章）。
 */
export function chooseSummaryLength(
  charCount: number,
  tiers: Array<{ maxChars: number; targetWords: number }> = DEFAULT_OUTLINE_LENGTH_TIERS
): number {
  for (const tier of tiers) {
    if (charCount <= tier.maxChars) return tier.targetWords
  }
  // 兜底：取最后一档
  return tiers[tiers.length - 1]?.targetWords ?? 0
}

/**
 * 默认大纲提示词（设置可覆盖）；含 {N} 占位符，运行时替换为目标字数。
 * 输出 markdown 格式的结构化内容简述——加粗小标题 + 实质内容，
 * 麻雀虽小五脏俱全：一句总起 + 2~4 个要点段 + 一句收束。
 */
export const DEFAULT_OUTLINE_SYSTEM_PROMPT = `你是阅读助手。根据本章带编号的句子，写一段约 {N} 字的中文内容简述。

输出格式（markdown）：
- 第一行：一句话总起，概括本章核心主题
- 之后 2～4 段，每段以 **加粗小标题** 开头，紧跟该部分的具体内容
- 最后一段可用 **小结** 收束

要求：
- 简体中文，通顺连贯
- 每段要有实质内容：具体讲了什么概念、什么论点、什么过程，不要空话套话
- 小标题 ≤8 字，概括该段主题
- 不要复述原文句子，要提炼归纳
- 不要输出 JSON、不要代码块、不要解释，直接输出简述正文`

/** maxTokens = 目标字数 × 2.5（中文 token 约比字数宽松），最低 1024 */
function summaryMaxTokens(targetLen: number): number {
  return Math.max(1024, Math.round(targetLen * 2.5))
}

/** 收集流式响应为完整文本 */
async function collectStream(
  config: AiLlmSettings,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  signal?: AbortSignal,
  maxTokens?: number
): Promise<string> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return collectStreamText(config, messages, controller.signal, {
      maxTokens: maxTokens ?? 1024
    })
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 可重试的瞬时错误：限流 / 空正文 / 网络抖动 */
function isRetryableOutlineError(err: unknown): boolean {
  if (!(err instanceof AiServiceError)) return false
  return (
    err.code === 'rate_limited' ||
    err.code === 'network_error' ||
    err.code === 'timeout' ||
    (err.code === 'invalid_response' && /未包含有效正文|无法解析的流式数据/.test(err.message))
  )
}

/** 带重试的 collectStream（限流/空响应/网络错误会退避重试） */
async function collectStreamWithRetry(
  config: AiLlmSettings,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  signal?: AbortSignal,
  maxTokens?: number
): Promise<string> {
  const maxRetries = 3
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await collectStream(config, messages, signal, maxTokens)
    } catch (err) {
      if (!isRetryableOutlineError(err) || attempt === maxRetries || signal?.aborted) throw err
      const waitMs = err instanceof AiServiceError && err.code === 'rate_limited'
        ? 5000 * Math.pow(2, attempt)
        : 1200 * (attempt + 1)
      await delay(waitMs, signal)
    }
  }
  throw new Error('unreachable')
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('aborted')); return }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
  })
}

export interface OutlineGeneratorOptions {
  getSettings: () => AiLlmSettings
  getDataDir: () => string
  /** 可配置大纲 system 提示词（默认内容简述）；含 {N} 占位符时运行时替换为目标字数 */
  getOutlineSystemPrompt?: () => string
  /** 可配置字数路由档位（默认内置）；运行时决定目标字数 */
  getOutlineLengthTiers?: () => Array<{ maxChars: number; targetWords: number }>
  onProgress?: (chapterIndex: number, total: number) => void
  log?: (level: 'info' | 'error', message: string) => void
}

export class OutlineGenerator {
  constructor(private options: OutlineGeneratorOptions) {}

  private outlineSystemPrompt(targetLen: number): string {
    const custom = this.options.getOutlineSystemPrompt?.()?.trim()
    const prompt = custom || DEFAULT_OUTLINE_SYSTEM_PROMPT
    // 用户自定义 prompt 若含 {N} 则替换；不含则原样使用（字数仍写在 user prompt 里）
    return prompt.replace('{N}', String(targetLen))
  }

  /**
   * 生成单章内容简述（纯 LLM，不落盘）。
   * 整章一次生成，不分块。缓存读写由 outline-repository / generateChapterOutlineRecord 统一负责。
   */
  async generateChapter(
    bookId: string,
    sentences: string[],
    chapters: Array<{ title: string; startIndex: number; sentenceCount: number }>,
    chapterIndex: number,
    signal?: AbortSignal,
    overrideLength?: number
  ): Promise<ChapterOutline> {
    const { getSettings, log } = this.options
    void bookId // 保留参数以兼容调用方签名与日志上下文

    const chapter = chapters[chapterIndex]
    if (!chapter) return { chapterIndex, error: '章节不存在' }

    const chapterSentences = sentences.slice(chapter.startIndex, chapter.startIndex + chapter.sentenceCount)

    if (isShortChapter(chapterSentences.length)) {
      return { chapterIndex }
    }

    // 字符数 = 句子拼接长度
    const charCount = chapterSentences.reduce((sum, s) => sum + s.length, 0)
    const tiers = this.options.getOutlineLengthTiers?.() ?? DEFAULT_OUTLINE_LENGTH_TIERS
    const targetLen = overrideLength && overrideLength > 0 ? overrideLength : chooseSummaryLength(charCount, tiers)
    if (targetLen === 0) {
      // 短章（按字符数）
      return { chapterIndex }
    }

    const config = getSettings()
    const numbered = chapterSentences.map((s, i) => `[${i}] ${s}`).join('\n')
    const messages = [
      { role: 'system' as const, content: this.outlineSystemPrompt(targetLen) },
      {
        role: 'user' as const,
        content: `章节标题：${chapter.title}\n本章共 ${chapterSentences.length} 句。\n\n${numbered}\n\n请输出约 ${targetLen} 字的内容简述。`
      }
    ]

    try {
      const raw = await collectStreamWithRetry(config, messages, signal, summaryMaxTokens(targetLen))
      log?.('info', `大纲简述原始响应[ch${chapterIndex}]: ${raw.slice(0, 400)}`)
      const summary = raw.trim()
      if (summary && summary.length > 20) {
        log?.('info', `大纲简述生成成功[ch${chapterIndex}]: ${summary.length}字`)
        return { chapterIndex, summary, summaryLength: targetLen }
      }
      // 请求成功但模型返回空内容或极短内容
      const reason = !summary
        ? '模型返回空内容'
        : `模型返回内容过短（${summary.length} 字）`
      log?.('error', `大纲简述无效响应[ch${chapterIndex}]: ${reason}，原始响应前400字: ${raw.slice(0, 400)}`)
      return { chapterIndex, summary: '', error: reason }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log?.('error', `大纲简述请求失败[ch${chapterIndex}]: ${msg}`)
      return { chapterIndex, error: msg }
    }
  }
}
