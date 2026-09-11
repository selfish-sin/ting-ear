import type { ChapterOutlineGenerateRequest } from '../../../src/global'
import { chapterDisplayTitle, chapterKey } from '../../../src/utils/bookData'
import { LibraryStorage } from '../library-storage'

export interface CanonicalOutlineInput {
  bookId: string
  chapterIndex: number
  chapterKey: string
  chapterTitle: string
  sentences: string[]
  /**
   * true = 书架库查无此书的内存临时书（剪贴板/OCR/悬浮球/快速文本），
   * 正文来自渲染端随包 ephemeralText；缓存走进程内内存，不落 outlines/ 盘。
   */
  ephemeral: boolean
}

/** 临时文本章句子数上限：防异常 IPC 载荷；正常 LLM 上下文会先于该上限失败并正常报错 */
const EPHEMERAL_SENTENCE_LIMIT = 100000

type OutlineRequest = Pick<
  ChapterOutlineGenerateRequest,
  'bookId' | 'chapterIndex' | 'chapterKey' | 'ephemeralText'
>

/** 严格校验渲染端随包的临时文本；任何不合规都显式报错，禁止静默降级为空内容 */
function resolveEphemeralInput(request: OutlineRequest): CanonicalOutlineInput | string {
  const payload = request.ephemeralText
  if (!payload || typeof payload !== 'object') return 'book not found'
  if (typeof request.chapterKey !== 'string' || request.chapterKey.length === 0) {
    return 'ephemeral text is invalid'
  }
  if (
    !Array.isArray(payload.sentences) ||
    payload.sentences.length === 0 ||
    payload.sentences.length > EPHEMERAL_SENTENCE_LIMIT ||
    !payload.sentences.every((sentence) => typeof sentence === 'string')
  ) {
    return 'ephemeral text is invalid'
  }
  // 至少有一条非空白句
  if (!payload.sentences.some((sentence) => sentence.trim().length > 0)) {
    return 'ephemeral text is invalid'
  }
  const rawTitle = typeof payload.chapterTitle === 'string' ? payload.chapterTitle.trim() : ''
  return {
    bookId: request.bookId,
    chapterIndex: request.chapterIndex,
    chapterKey: request.chapterKey,
    chapterTitle: rawTitle || '临时文本',
    sentences: payload.sentences,
    ephemeral: true
  }
}

export function resolveCanonicalOutlineInput(
  dataDir: string,
  request: OutlineRequest
): { input?: CanonicalOutlineInput; error?: string } {
  let book
  try {
    // 只按需读单本书，避免 loadAll() 同步加载全部书架（394MB JSON.parse + heal）阻塞主进程
    const storage = new LibraryStorage(() => dataDir)
    book = storage.loadSingleBook(request.bookId)
  } catch {
    // 库文件损坏是真错误：不得用渲染端随包文本掩盖（即使带了 ephemeralText）
    return { error: 'book data is invalid' }
  }
  // 书架命中：一律以库内 canonical 正文为准，忽略 ephemeralText（防伪造/污染缓存）
  if (book) {
    if (!Number.isInteger(request.chapterIndex) || request.chapterIndex < 0 || request.chapterIndex >= book.chapters.length) {
      return { error: 'chapter not found' }
    }

    const chapter = book.chapters[request.chapterIndex]
    const expectedKey = chapterKey(chapter, request.chapterIndex)
    if (request.chapterKey !== expectedKey) return { error: 'chapter key does not match canonical book' }

    const sentences = book.sentences.slice(chapter.startIndex, chapter.startIndex + chapter.sentenceCount)
    return {
      input: {
        bookId: book.id,
        chapterIndex: request.chapterIndex,
        chapterKey: expectedKey,
        chapterTitle: chapterDisplayTitle(chapter, book.title || '正文'),
        sentences,
        ephemeral: false
      }
    }
  }

  // 书架查无此书：仅接受显式随包的临时文本（剪贴板/OCR/悬浮球/快速文本朗读）
  const ephemeral = resolveEphemeralInput(request)
  return typeof ephemeral === 'string' ? { error: ephemeral } : { input: ephemeral }
}
