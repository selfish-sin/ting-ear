/**
 * AI 封面「单本」编排（书架右键与设置页批量共用同一份）。
 *
 * 三步：主进程取背景图 → 渲染层按文字策略出整图 → `cover:save` 落盘（source='ai'）。
 *
 * 刻意不做的事：
 * - 不弹 Toast：同一逻辑被单本点击与批量循环复用，提示语要由调用方决定；
 * - 不依赖内存态持久化：`cover:save` 已把 coverPath/coverSource 写进图书馆索引，
 *   书架里的 stub 书即使 `updateBook` 不落盘，重启后来源标记也不会丢。
 */
import {
  computeCoverHash,
  generateAiCoverDataUrl,
  generateGenerativeCoverDataUrl,
  generateNativeCoverDataUrl,
  setStoredCoverHash
} from './coverGenerator'
import { useBookStore } from '../stores/bookStore'
import { preprocessCoverAuthor, preprocessCoverTitle } from '../coverTitle'

/**
 * 封面变更广播：单本入口自己就能 `setCoverUrls`，但**设置页批量**拿不到书架的
 * 局部状态。用一条窗口事件让书架重新从磁盘读一次（`cover:getDataUrl`），
 * 避免协议 URL 相同而被浏览器缓存挡住、列表里还是旧图。
 */
export const COVER_UPDATED_EVENT = 'ting-ear:cover-updated'

export function notifyCoverUpdated(bookId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(COVER_UPDATED_EVENT, { detail: { bookId } }))
  } catch {
    // 自定义事件失败不影响封面已落盘的事实
  }
}

export interface AiCoverRunResult {
  ok: boolean
  error?: string
  /** 命中背景缓存（没有发起生图请求） */
  cached?: boolean
  /** 主进程实际使用的文字策略 */
  textMode?: 'overlay' | 'native'
  coverPath?: string
  /** 最终封面 data URL（调用方可直接用于就地刷新卡片） */
  dataUrl?: string
}

export async function runAiCoverForBook(
  book: { id: string; title: string; author?: string },
  options: { ignoreCache?: boolean } = {}
): Promise<AiCoverRunResult> {
  const api = window.api
  if (!api?.generateAiCover || !api?.saveCover) {
    return { ok: false, error: '当前版本不支持 AI 封面' }
  }

  const generated = await api.generateAiCover(book.id, {
    title: book.title,
    author: book.author,
    ignoreCache: options.ignoreCache
  })
  if (!generated?.ok) {
    return { ok: false, error: generated?.error || 'AI 封面生成失败' }
  }
  // 程序化生成不返回背景图，直接走本地 canvas
  if (!generated.generative && !generated.backgroundDataUrl) {
    return { ok: false, error: generated?.error || 'AI 封面生成失败' }
  }

  try {
    // 主进程已按「规则清洗 + AI 纠错闸门」给出最终书名/作者；缺失时本地再清洗一次
    const coverTitle =
      generated.displayTitle || preprocessCoverTitle(book.title) || book.title
    const coverAuthor =
      generated.displayAuthor !== undefined
        ? generated.displayAuthor
        : preprocessCoverAuthor(book.author)
    const background = generated.backgroundDataUrl || ''
    const dataUrl =
      generated.generative
        ? generateGenerativeCoverDataUrl(coverTitle, coverAuthor, {
            paletteSeed: `${coverTitle}|${coverAuthor}`,
            titlePlacement: generated.titlePlacement
          })
        : generated.textMode === 'native'
        ? // native：模型已把书名排进画面，这里只缩放裁切，绝不重复叠字
          await generateNativeCoverDataUrl(background)
        : await generateAiCoverDataUrl(coverTitle, coverAuthor, background, {
            titleLayout: generated.titleLayout,
            finish: generated.finish,
            titleStyle: generated.titleStyle,
            titlePlacement: generated.titlePlacement,
            seriesDesign: generated.seriesDesign
          })

    const saved = await api.saveCover(book.id, dataUrl, 'ai')
    if (!saved?.success) {
      return { ok: false, error: saved?.error || '封面写入失败' }
    }
    setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))

    // 内存态同步（落盘已由 cover:save 写索引完成，不依赖这次 updateBook）
    const current = useBookStore.getState().books.find((b) => b.id === book.id)
    if (current) {
      useBookStore
        .getState()
        .updateBook({ ...current, coverPath: saved.coverPath, coverSource: 'ai' })
    }

    notifyCoverUpdated(book.id)

    return {
      ok: true,
      cached: generated.cached,
      textMode: generated.textMode,
      coverPath: saved.coverPath,
      dataUrl
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
