import type { AiChapterTitleItem, BookData } from '../global'
import { useBookStore } from '../stores/bookStore'
import { collectAiChapterTitleTargets } from './bookData'

export type ShowToast = (type: 'success' | 'error' | 'warning' | 'info', message: string) => void

/**
 * AI 章节名端到端执行：items → `ai:chapter-title:generate`（aux 引擎）→
 * `renameChaptersBatch` 批量落库 → Toast 汇总（失败保留原标题且原因可见）。
 * 阅读页顶栏与书架右键共用；调用方负责先行收集 items（`collectAiChapterTitleTargets`）
 * 并处理确认交互。onStart/onEnd 供调用方控制 busy 态。
 */
export async function generateAndApplyChapterTitles(
  book: Pick<BookData, 'id' | 'title'>,
  items: AiChapterTitleItem[],
  showToast: ShowToast,
  hooks?: { onStart?: () => void; onEnd?: () => void }
): Promise<void> {
  if (!window.api?.aiChapterTitleGenerate) return
  hooks?.onStart?.()
  try {
    const result = await window.api.aiChapterTitleGenerate({
      bookId: book.id,
      bookTitle: book.title,
      items
    })
    if (!result.success) {
      showToast('error', `AI 章节名失败：${result.error ?? '未知错误'}`)
      return
    }
    const titles = new Map<number, string>()
    let failed = 0
    let firstError = ''
    for (const r of result.results ?? []) {
      if (r.title) titles.set(r.index, r.title)
      else {
        failed += 1
        if (!firstError) firstError = r.error ?? ''
      }
    }
    if (titles.size === 0) {
      showToast('error', `AI 章节名失败：${firstError || '未能生成有效标题'}`)
      return
    }
    const saved = await useBookStore.getState().renameChaptersBatch(book.id, titles)
    if (!saved) {
      showToast('error', 'AI 章节名已生成但落库失败，请重试。')
      return
    }
    showToast(
      failed > 0 ? 'warning' : 'success',
      failed > 0
        ? `AI 章节名完成：成功 ${titles.size} 章、失败 ${failed} 章（首因：${firstError.slice(0, 60)}）`
        : `AI 章节名完成：已为 ${titles.size} 章按内容命名`
    )
  } catch (error) {
    showToast('error', `AI 章节名失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    hooks?.onEnd?.()
  }
}

/**
 * 书架入口便捷路径：loadFullBook 确保完整数据（书架 stub 无 sentences）→
 * 收集目标 → 直接执行（无确认框，右键即显式意图）。
 */
export async function generateChapterTitlesForShelf(
  book: BookData,
  showToast: ShowToast
): Promise<void> {
  const fullBook =
    book.sentences && book.sentences.length > 0
      ? book
      : await useBookStore.getState().loadFullBook(book.id)
  if (!fullBook) {
    showToast('error', '书籍数据加载失败，无法生成章节名')
    return
  }
  const items = collectAiChapterTitleTargets(fullBook)
  if (items.length === 0) {
    showToast('info', '没有需要 AI 命名的章节：原章标题与纯编号（第N部分）章节保持不变。')
    return
  }
  await generateAndApplyChapterTitles(fullBook, items, showToast)
}
