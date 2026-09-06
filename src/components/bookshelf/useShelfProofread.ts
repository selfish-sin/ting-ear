import { useCallback, useState } from 'react'
import { buildProofreadPrompt } from '../../utils/proofreadPrompt'
import type { BookData } from '../../global'
import type { ExportProofreadConfirmState, ProofreadPreviewState } from './BookShelfDialogs'

interface UseShelfProofreadParams {
  loadBooks: () => Promise<void>
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

/** 外部 Agent 校对通道：导出前确认（含推荐提示词）+ 导入前预览确认，状态与操作都在这里 */
export function useShelfProofread({ loadBooks, showToast }: UseShelfProofreadParams) {
  /** 校对稿导入前预览（统计 + 抽样，确认后才真正导入）；null 表示未打开 */
  const [proofreadPreview, setProofreadPreview] = useState<ProofreadPreviewState | null>(null)
  /** 校对稿导出前确认（句数/字符数/抽样 + 推荐提示词）；null 表示未打开 */
  const [exportProofreadConfirm, setExportProofreadConfirm] = useState<ExportProofreadConfirmState | null>(null)

  const handleExportProofread = useCallback(
    async (book: BookData) => {
      try {
        const result = await window.api?.exportProofreadPreview(book.id)
        if (!result?.success) {
          showToast('error', result?.error || '无法读取书籍文本')
          return
        }
        setExportProofreadConfirm({
          book,
          sentenceCount: result.sentenceCount || 0,
          charCount: result.charCount || 0,
          preview: result.preview || []
        })
      } catch (error) {
        showToast('error', `导出校对稿失败: ${(error as Error)?.message || '未知'}`)
      }
    },
    [showToast]
  )

  const handleConfirmExportProofread = useCallback(async () => {
    if (!exportProofreadConfirm) return
    const book = exportProofreadConfirm.book
    setExportProofreadConfirm(null)
    try {
      const result = await window.api?.exportProofread(book.id)
      if (result?.success) {
        showToast('success', result.filePath ? `已导出校对稿：${result.filePath}` : '已导出校对稿')
      } else {
        showToast('error', result?.error || '导出失败')
      }
    } catch (error) {
      showToast('error', `导出校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }, [exportProofreadConfirm, showToast])

  /** 一键复制推荐提示词到剪贴板 */
  const handleCopyProofreadPrompt = useCallback(async () => {
    const text = buildProofreadPrompt(exportProofreadConfirm?.book.title || '')
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      showToast('success', '提示词已复制，连同校对稿一起发给 AI 即可')
    } catch {
      showToast('error', '复制失败，请手动复制提示词')
    }
  }, [exportProofreadConfirm, showToast])

  const handleImportProofread = useCallback(
    async (book: BookData) => {
      try {
        const preview = await window.api?.proofreadPreview(book.id)
        if (!preview?.success) {
          if (!preview?.canceled) showToast('error', preview?.error || '无法读取校对稿')
          return
        }
        if (!preview.filePath || !preview.stats) return
        setProofreadPreview({
          book,
          filePath: preview.filePath,
          stats: preview.stats,
          preview: preview.preview || []
        })
      } catch (error) {
        showToast('error', `读取校对稿失败: ${(error as Error)?.message || '未知'}`)
      }
    },
    [showToast]
  )

  const handleConfirmImportProofread = useCallback(async () => {
    if (!proofreadPreview) return
    const { book, filePath } = proofreadPreview
    setProofreadPreview(null)
    try {
      const result = await window.api?.importProofread(book.id, filePath)
      if (result?.success) {
        const stats = result.stats
        const countNote = stats ? `（${stats.oldCount} 句 → ${stats.newCount} 句）` : ''
        showToast('success', `已导入校对稿${countNote}，导入前文本已备份为版本`)
        await loadBooks()
      } else {
        showToast('error', result?.error || '导入失败')
      }
    } catch (error) {
      showToast('error', `导入校对稿失败: ${(error as Error)?.message || '未知'}`)
    }
  }, [proofreadPreview, loadBooks, showToast])

  return {
    proofreadPreview,
    setProofreadPreview,
    exportProofreadConfirm,
    setExportProofreadConfirm,
    handleExportProofread,
    handleConfirmExportProofread,
    handleCopyProofreadPrompt,
    handleImportProofread,
    handleConfirmImportProofread
  }
}
