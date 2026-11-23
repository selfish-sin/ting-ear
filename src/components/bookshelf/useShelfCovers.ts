import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBookStore } from '../../stores/bookStore'
import {
  generateCoverDataUrl,
  computeCoverHash,
  getStoredCoverHash,
  setStoredCoverHash,
  coverProtocolUrl
} from '../../utils/coverGenerator'
import { shouldAutoManageCover } from '../../utils/coverSource'
import { COVER_UPDATED_EVENT, runAiCoverForBook } from '../../utils/aiCoverRun'
import type { BookData } from '../../global'

interface UseShelfCoversParams {
  books: BookData[]
  /** 多选模式下点封面 = 切换勾选；正常模式才进上传流程 */
  coverClickSafe: (book: BookData, onUpload: (b: BookData) => void) => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/**
 * 书架封面：协议直读 + 缺失懒生成 + 空闲批量重生 + 上传/重生成。
 * 状态（coverUrls/缺失集合）与全部封面操作都收在这里。
 */
export function useShelfCovers({ books, coverClickSafe, showToast }: UseShelfCoversParams) {
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({})

  /**
   * 封面加载（启动加速）：
   * 1) 默认用 ting-cover 协议直读磁盘 PNG（零 base64 IPC）
   * 2) 仅对「标题/作者变了」或「协议 404」的书才生成
   * 3) 依赖 coverKey 而非整个 books，进度刷新不会重跑
   */
  const coverKey = useMemo(
    () =>
      books
        .map((b) => `${b.id}\t${b.title}\t${b.author}\t${b.coverPath || ''}\t${b.coverSource || ''}`)
        .join('\n'),
    [books]
  )

  // 协议 URL 立即可用；生成结果覆盖到 coverUrls
  const resolveCoverSrc = useCallback(
    (book: BookData): string => {
      return coverUrls[book.id] || coverProtocolUrl(book.id)
    },
    [coverUrls]
  )

  // 缺失封面：懒生成（img onError 或空闲批处理）
  const missingCoverIdsRef = useRef<Set<string>>(new Set())
  const ensureCover = useCallback(async (book: BookData) => {
    if (missingCoverIdsRef.current.has(book.id)) return
    // custom 且已有 path：协议应能加载，失败再生成
    const currentHash = computeCoverHash(book.title, book.author)
    const storedHash = getStoredCoverHash(book.id)
    // 哈希一致且非强制缺失时不重生成（协议 404 仍会走这里）
    if (storedHash === currentHash && book.coverPath) {
      // 已有匹配哈希，但协议失败 → 仍尝试读一次 dataUrl 兜底
      try {
        const dataUrl = await window.api?.getCoverDataUrl(book.id)
        if (dataUrl) {
          setCoverUrls((prev) => (prev[book.id] === dataUrl ? prev : { ...prev, [book.id]: dataUrl }))
          return
        }
      } catch {
        /* fall through */
      }
    }
    missingCoverIdsRef.current.add(book.id)
    try {
      const dataUrl = generateCoverDataUrl(book.title, book.author)
      await window.api?.saveCover?.(book.id, dataUrl)
      setStoredCoverHash(book.id, currentHash)
      setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
    } catch {
      missingCoverIdsRef.current.delete(book.id)
    }
  }, [])

  // 空闲时检查「标题变了」的 auto 封面，批量重生（不阻塞首屏）
  useEffect(() => {
    let cancelled = false
    const run = () => {
      if (cancelled) return
      const needRegen = books.filter((book) => {
        // custom（用户上传）与 ai（花额度生成）都不归程序化样式管理
        if (!shouldAutoManageCover(book.coverSource)) return false
        const currentHash = computeCoverHash(book.title, book.author)
        const stored = getStoredCoverHash(book.id)
        // 无历史哈希：沿用磁盘协议图，只记哈希
        if (stored === null) {
          setStoredCoverHash(book.id, currentHash)
          return false
        }
        return stored !== currentHash
      })
      if (needRegen.length === 0) return
      // 串行少量并发，避免启动抢 CPU
      void (async () => {
        for (const book of needRegen) {
          if (cancelled) return
          await ensureCover(book)
          await new Promise((r) => setTimeout(r, 0))
        }
      })()
    }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback
    const id = ric ? ric(run, { timeout: 2500 }) : window.setTimeout(run, 400)
    return () => {
      cancelled = true
      if (ric && typeof id === 'number') {
        const cancel = (window as unknown as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback
        cancel?.(id)
      } else {
        clearTimeout(id as number)
      }
    }
  }, [coverKey, books, ensureCover])

  const handleUploadCover = useCallback(
    async (book: BookData) => {
      try {
        const res = await window.api?.uploadCover(book.id)
        if (res?.success && res.coverPath) {
          const dataUrl = await window.api?.getCoverDataUrl(book.id)
          if (dataUrl) {
            setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
          }
          // custom 封面也更新哈希，以备切换回 auto 时保持一致
          setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))
          useBookStore.getState().updateBook({ ...book, coverPath: res.coverPath, coverSource: 'custom' })
          showToast('success', '封面已更换')
        }
      } catch (error) {
        showToast('error', `更换封面失败: ${String(error)}`)
      }
    },
    [showToast]
  )

  const handleRegenerateCover = useCallback(
    async (book: BookData) => {
      const dataUrl = generateCoverDataUrl(book.title, book.author)
      const res = await window.api?.saveCover?.(book.id, dataUrl)
      setCoverUrls((prev) => ({ ...prev, [book.id]: dataUrl }))
      // 同步更新哈希缓存
      setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))
      if (res?.success && res.coverPath) {
        useBookStore.getState().updateBook({ ...book, coverPath: res.coverPath, coverSource: 'auto' })
      }
      showToast('success', '封面已按最新样式重新生成')
    },
    [showToast]
  )

  // handleUploadCover 在上方定义；用 ref 避免与 handleCoverClick 的顺序问题
  const uploadCoverRef = useRef<(book: BookData) => void | Promise<void>>(() => {})
  uploadCoverRef.current = handleUploadCover

  /** 正在 AI 生成封面的书（右键菜单文案与防连点） */
  const [aiCoverRunning, setAiCoverRunning] = useState<Record<string, boolean>>({})

  const handleAiCover = useCallback(
    async (book: BookData) => {
      if (aiCoverRunning[book.id]) return
      setAiCoverRunning((prev) => ({ ...prev, [book.id]: true }))
      try {
        const result = await runAiCoverForBook({
          id: book.id,
          title: book.title,
          author: book.author
        })
        if (!result.ok) {
          showToast('error', result.error || 'AI 封面生成失败')
          return
        }
        if (result.dataUrl) {
          setCoverUrls((prev) => ({ ...prev, [book.id]: result.dataUrl as string }))
        }
        showToast(
          'success',
          result.textMode === 'native'
            ? 'AI 封面已生成，请检查书名是否写对（错字可再点一次重新生成）'
            : result.cached
              ? '已用缓存的插画生成封面'
              : 'AI 封面已生成'
        )
      } catch (error) {
        showToast('error', `AI 封面生成失败: ${String(error)}`)
      } finally {
        setAiCoverRunning((prev) => {
          const next = { ...prev }
          delete next[book.id]
          return next
        })
      }
    },
    [aiCoverRunning, showToast]
  )
  const handleCoverClick = useCallback(
    (book: BookData) => {
      coverClickSafe(book, (b) => {
        void uploadCoverRef.current(b)
      })
    },
    [coverClickSafe]
  )

  // 设置页批量生成后广播：从磁盘重读一次，避免协议 URL 相同被缓存挡住旧图
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const bookId = (event as CustomEvent<{ bookId?: string }>).detail?.bookId
      if (!bookId) return
      void window.api
        ?.getCoverDataUrl(bookId)
        .then((dataUrl) => {
          if (dataUrl) setCoverUrls((prev) => ({ ...prev, [bookId]: dataUrl }))
        })
        .catch(() => undefined)
    }
    window.addEventListener(COVER_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(COVER_UPDATED_EVENT, onUpdated)
  }, [])

  return {
    resolveCoverSrc,
    ensureCover,
    handleCoverClick,
    handleUploadCover,
    handleRegenerateCover,
    handleAiCover,
    aiCoverRunning
  }
}
