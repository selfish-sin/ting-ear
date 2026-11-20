import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import type {
  WikiExportChapterPreview,
  WikiExportPreview,
  WikiExportProgress,
  WikiExportResult,
  WikiOpError
} from '../../global'

interface WikiExportDialogProps {
  book: { id: string; title: string } | null
  onClose: () => void
  onExported?: () => void
  showToast: (type: 'success' | 'error' | 'warning' | 'info', message: string) => void
}

const STATUS_LABEL: Record<WikiExportChapterPreview['status'], string> = {
  notExported: '未导出',
  exported: '已导出',
  stale: '内容已变',
  error: '上次失败'
}

const STATUS_CLASS: Record<WikiExportChapterPreview['status'], string> = {
  notExported: 'text-fg-subtle',
  exported: 'text-primary',
  stale: 'text-amber-500',
  error: 'text-red-500'
}

function isError<T>(value: T | WikiOpError): value is WikiOpError {
  return (value as { ok?: boolean }).ok === false
}

export default function WikiExportDialog({ book, onClose, onExported, showToast }: WikiExportDialogProps) {
  const [preview, setPreview] = useState<WikiExportPreview | null>(null)
  const [error, setError] = useState<WikiOpError | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [force, setForce] = useState(false)
  const [progress, setProgress] = useState<WikiExportProgress | null>(null)
  const [result, setResult] = useState<WikiExportResult | null>(null)
  const exportingRef = useRef(false)
  const bookIdRef = useRef(book?.id)

  useEffect(() => {
    bookIdRef.current = book?.id
  }, [book?.id])

  const loadPreview = useCallback(
    async (options?: { keepResult?: boolean }) => {
      if (!book) return
      const requestBookId = book.id
      if (!options?.keepResult) {
        setPreview(null)
        setResult(null)
        setProgress(null)
        setForce(false)
      }
      setError(null)
      setLoading(true)
      try {
        const res = await window.api.wikiPreviewExport(requestBookId)
        if (bookIdRef.current !== requestBookId) return
        if (isError(res)) {
          setError(res)
          return
        }
        setPreview(res)
      } catch (err) {
        if (bookIdRef.current === requestBookId) setError({ ok: false, code: 'httpError', error: String(err) })
      } finally {
        if (bookIdRef.current === requestBookId) setLoading(false)
      }
    },
    [book]
  )

  useEffect(() => {
    void loadPreview()
  }, [loadPreview])

  useEffect(() => {
    const off = window.api.onWikiExportProgress((payload) => {
      if (!exportingRef.current || payload.bookId !== book?.id) return
      setProgress(payload)
    })
    return off
  }, [book?.id])

  // 只关闭最上层预览：拦下 Esc，避免设置页的全局 Esc 把设置一起关掉
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!exportingRef.current) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const handleExport = useCallback(async () => {
    if (!book || !preview) return
    exportingRef.current = true
    setExporting(true)
    setResult(null)
    setProgress(null)
    try {
      const res = await window.api.wikiExportBook({ bookId: book.id, force })
      if (isError(res)) {
        showToast('error', res.error)
        return
      }
      setResult(res)
      if (res.status === 'done') {
        showToast(
          'success',
          res.exported > 0
            ? `已导出整本 ${res.exported} 章${res.wikiRunning ? '' : '（Wiki 未启动，文件已写出）'}`
            : '没有需要导出的章节'
        )
      } else if (res.status === 'partial') {
        showToast('warning', `导出完成，${res.failed} 章失败，详见结果列表`)
      } else {
        showToast('info', '已取消导出，已写出的文件保留')
      }
      onExported?.()
      await loadPreview({ keepResult: true })
    } catch (err) {
      showToast('error', `导出失败：${String(err)}`)
    } finally {
      exportingRef.current = false
      setExporting(false)
    }
  }, [book, preview, force, showToast, onExported, loadPreview])

  const handleCancel = useCallback(async () => {
    if (!book) return
    await window.api.wikiCancelExport(book.id)
  }, [book])

  if (!book) return null

  const projectName = preview
    ? preview.projectRoot.split(/[\\/]/).filter(Boolean).pop() || preview.projectRoot
    : ''

  const allExported = Boolean(preview && preview.chapters.length > 0 && preview.alreadyExported === preview.chapters.length)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="导出到 Wiki">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={() => (exporting ? undefined : onClose())} />
      <div className="panel-surface panel-dialog relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-surface shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line/80 px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-fg">导出整本到 LLM Wiki</h3>
            <p className="mt-0.5 truncate text-[11px] text-fg-subtle">{book.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={exporting}
            className="rounded p-1.5 text-fg-subtle hover:bg-surface-muted hover:text-fg disabled:pointer-events-none disabled:opacity-40"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading && (
            <div className="flex items-center gap-2 py-8 text-sm text-fg-subtle">
              <Loader2 className="h-4 w-4 animate-spin" /> 正在生成导出预览…
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-line/80 bg-surface-muted/60 p-3 text-sm text-fg">
              <div className="font-medium">{error.error}</div>
              {error.hint ? <div className="mt-1 text-[11px] text-fg-subtle">{error.hint}</div> : null}
            </div>
          )}
          {preview && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-subtle">
                <span>{preview.chapters.length} 章</span>
                <span>共 {preview.totalChars.toLocaleString()} 字符</span>
                <span>约 {preview.estimatedTokens.toLocaleString()} tokens</span>
                <span>{preview.fileParts > 0 ? `写入 ${preview.fileParts} 个文件` : '无可导出章节'}</span>
                <span>已导出 {preview.alreadyExported} 章</span>
                <span>内容已变 {preview.stale} 章</span>
              </div>
              <div className="mb-3 rounded-lg border border-line/80 bg-surface-muted/40 px-3 py-2 text-[11px] text-fg-subtle">
                <div className="truncate text-fg-muted">
                  项目：{projectName}
                  <span className="ml-1 text-fg-subtle">{preview.projectRoot}</span>
                </div>
                <div className="mt-1 break-all">
                  将写入 {preview.fileParts} 个文件：
                  {preview.filePaths.length > 0 ? preview.filePaths.join('\n') : preview.destDir}
                </div>
                <div className="mt-1">整本固定导出，不再逐章勾选；同一本书只写这一套文件，重导会整体重写。</div>
              </div>
              {preview.leftoverPaths?.length ? (
                <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-600">
                  <div className="font-medium">旧文件残留 {preview.leftoverPaths.length} 个</div>
                  <div className="mt-1 break-all">{preview.leftoverPaths.join('\n')}</div>
                  <div className="mt-1">听伴不会删除这些文件；请在 Wiki 侧手动清理，清理后提醒会自动消失。</div>
                </div>
              ) : null}
              <label className="mb-2 flex items-start gap-2 text-[11px] text-fg-subtle">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-primary"
                  checked={force}
                  disabled={exporting}
                  onChange={(e) => setForce(e.target.checked)}
                />
                <span>
                  强制重写
                  <span className="ml-1">（不勾选时，整本未变化会跳过；换项目不需要勾选）</span>
                </span>
              </label>
              <div className="divide-y divide-line overflow-hidden rounded-lg border border-line/80">
                {preview.chapters.map((chapter) => (
                  <div key={chapter.chapterKey} className="flex items-start gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-fg">{chapter.chapterTitle}</span>
                      <span className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-fg-subtle">
                        <span>{chapter.sentenceCount} 句</span>
                        <span>{chapter.chars.toLocaleString()} 字符</span>
                        {chapter.excludeReason === 'empty' ? <span>空章，跳过</span> : null}
                        {chapter.excludeReason === 'reference' ? <span>参考文献/附录</span> : null}
                      </span>
                    </span>
                    <span className={`shrink-0 text-[11px] ${STATUS_CLASS[chapter.status]}`}>
                      {STATUS_LABEL[chapter.status]}
                    </span>
                  </div>
                ))}
              </div>
              {result && (
                <div className="mt-3 rounded-lg border border-line/80 bg-surface-muted/40 p-3">
                  <div className="text-sm text-fg">
                    {result.status === 'done' ? '导出完成' : result.status === 'partial' ? '导出失败' : '已取消'}
                    <span className="ml-2 text-[11px] text-fg-subtle">
                      成功 {result.exported} / 跳过 {result.skipped} / 失败 {result.failed}
                      {result.oversized > 0 ? ` / 超长章 ${result.oversized}` : ''}
                    </span>
                  </div>
                  {!result.wikiRunning ? (
                    <div className="mt-1 text-[11px] text-fg-subtle">
                      文件已写出，但当前未连上 Wiki；打开 LLM Wiki 后到「活动」查看导入进度。
                    </div>
                  ) : null}
                  {result.chapters.some((item) => item.status === 'failed') ? (
                    <ul className="mt-2 space-y-1 text-[11px] text-red-500">
                      {result.chapters
                        .filter((item) => item.status === 'failed')
                        .map((item) => (
                          <li key={item.chapterKey} className="truncate">
                            {item.chapterTitle}：{item.error || '导出失败'}
                          </li>
                        ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line/80 px-4 py-3">
          <div className="min-w-0 text-[11px] text-fg-subtle">
            {exporting
              ? progress
                ? `${progress.phase === 'writing' ? '写入' : progress.phase === 'skipped' ? '跳过' : '失败'}：${progress.chapterTitle}（${progress.done}/${progress.total}）`
                : '正在导出…'
              : preview
                ? `整本 ${preview.chapters.length} 章 · ${preview.totalChars.toLocaleString()} 字符 · 写入 ${preview.fileParts} 个文件${
                    !force && allExported ? ' · 整本已导出，将跳过' : ''
                  }`
                : ''}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {exporting ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="rounded-lg border border-line px-3 py-1.5 text-xs text-fg-muted hover:bg-surface-muted"
              >
                取消导出
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line px-3 py-1.5 text-xs text-fg-muted hover:bg-surface-muted"
              >
                关闭
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exporting || !preview || preview.filePaths.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {exporting ? '导出中…' : '导出整本'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
