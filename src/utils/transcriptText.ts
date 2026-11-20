import type { TranscriptSegment } from '../global'

/** 人工稿单段上限（与记忆 claim 的 500 字是两套限制，不要混用） */
export const EDITED_TEXT_MAX = 2000

/**
 * 转写文本取值单点（渲染层与主进程共用）。
 *
 * 三层语义：
 * - `editedText`：人工改稿，只有用户能写，优先级最高；
 * - `correctedText`：分析遍模型清洗稿，每次整理都会被重算覆盖；
 * - `rawText`：ASR 原稿，创建后不再覆盖。
 *
 * 空串/null 视为该层不存在，继续向下回退。所有消费方（显示、导出、分析输入、
 * 记忆注入、quote 校验、幂等指纹、发现出处、深挖、提问）都必须走这里，
 * 不允许各自写 `correctedText || rawText`。
 */
export function resolveSegmentText(
  segment:
    | Pick<TranscriptSegment, 'rawText' | 'correctedText' | 'editedText'>
    | null
    | undefined
): string {
  if (!segment) return ''
  const edited = segment.editedText
  if (typeof edited === 'string' && edited.trim()) return edited
  const corrected = segment.correctedText
  if (typeof corrected === 'string' && corrected.trim()) return corrected
  const raw = segment.rawText
  return typeof raw === 'string' ? raw : ''
}

/** 该段是否有可展示/可分析的正文（空白不算） */
export function segmentHasText(
  segment:
    | Pick<TranscriptSegment, 'rawText' | 'correctedText' | 'editedText'>
    | null
    | undefined
): boolean {
  return resolveSegmentText(segment).trim().length > 0
}

/** 该段是否已被用户人工改稿 */
export function isUserEdited(
  segment: Pick<TranscriptSegment, 'editedText'> | null | undefined
): boolean {
  return typeof segment?.editedText === 'string' && !!segment.editedText.trim()
}

export type ResolvedTextSource = 'user_edited' | 'corrected' | 'raw'

/**
 * 当前生效文本来自哪一层；三层都空时返回 null。
 * 用于记忆证据的 quoteSource 与「引文来自人工稿」提示，不要用 raw/corrected 冒充人工稿。
 */
export function resolveSegmentTextSource(
  segment:
    | Pick<TranscriptSegment, 'rawText' | 'correctedText' | 'editedText'>
    | null
    | undefined
): ResolvedTextSource | null {
  if (!segment) return null
  if (isUserEdited(segment)) return 'user_edited'
  if (typeof segment.correctedText === 'string' && segment.correctedText.trim()) return 'corrected'
  if (typeof segment.rawText === 'string' && segment.rawText.trim()) return 'raw'
  return null
}
