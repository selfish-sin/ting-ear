import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Search } from 'lucide-react'
import type { KbOverviewResult } from '../../global'
import { useBookStore } from '../../stores/bookStore'

/**
 * 全库对话「指定书」选择弹窗：
 * 从书架书目多选，作为当前全库会话的检索范围（会话级持久，随会话保存）。
 * 空选确认 = 清空指定，回到全库检索。未入库仅中性标记，不做同步引导。
 */
export default function BookPickerDialog({
  open,
  selectedIds,
  kbRows = [],
  onConfirm,
  onCancel
}: {
  open: boolean
  /** 当前会话已指定的书；null/undefined=未指定（检索全库） */
  selectedIds?: string[] | null
  /** 知识库总览行（用于未入库中性标记；不传则不标记） */
  kbRows?: KbOverviewResult['rows']
  onConfirm: (bookIds: string[] | null) => void
  onCancel: () => void
}) {
  const books = useBookStore((s) => s.books)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Set<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)

  // bookId → 是否可被全库检索（nmem 可检索或本地已建向量）
  const retrievableById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const row of kbRows) {
      map.set(row.bookId, row.local?.status === 'searchable' || Boolean(row.vector?.exists))
    }
    return map
  }, [kbRows])

  // 每次打开以当前会话指定为草稿起点
  useEffect(() => {
    if (open) {
      setDraft(new Set(selectedIds ?? []))
      setQuery('')
      // 等挂载后聚焦搜索框
      requestAnimationFrame(() => searchRef.current?.focus())
    }
  }, [open, selectedIds])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return books
    return books.filter(
      (b) => b.title.toLowerCase().includes(q) || (b.author ?? '').toLowerCase().includes(q)
    )
  }, [books, query])

  if (!open) return null

  const toggle = (id: string) => {
    setDraft((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={onCancel} />
      <div className="panel-surface panel-dialog relative z-10 flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl bg-white/80 p-5 outline-none dark:bg-dark-surface/80">
        <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">指定检索的书</h3>
        <p className="mt-1 text-xs leading-relaxed text-gray-400">
          只在这些书里检索（对当前对话持久）；清空则恢复全库检索。
        </p>
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜书名或作者"
            className="w-full rounded-lg border border-gray-200 bg-white/70 py-1.5 pl-8 pr-3 text-sm text-gray-700 outline-none transition-colors placeholder:text-gray-400 focus:border-primary/50 dark:border-dark-border dark:bg-white/5 dark:text-gray-200"
          />
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto" style={{ maxHeight: '46vh' }}>
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-gray-400">没有匹配的书</div>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {filtered.map((b) => {
                const checked = draft.has(b.id)
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      onClick={() => toggle(b.id)}
                      aria-pressed={checked}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-primary/5 dark:hover:bg-primary/10"
                    >
                      <span
                        className={
                          'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border transition-colors ' +
                          (checked
                            ? 'border-primary bg-primary text-white'
                            : 'border-gray-300 bg-transparent text-transparent dark:border-gray-500')
                        }
                      >
                        <Check className="h-3 w-3" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200">
                        {b.title}
                      </span>
                      {b.author ? (
                        <span className="max-w-28 flex-shrink-0 truncate text-[11px] text-gray-400">
                          {b.author}
                        </span>
                      ) : null}
                      {retrievableById.get(b.id) === false ? (
                        <span
                          className="flex-shrink-0 rounded bg-gray-100 px-1 py-px text-[9px] text-gray-400 dark:bg-white/10"
                          title="这本书未在知识库中，全库检索找不到它；勾选指定不会报错，只是检不到内容"
                        >
                          未入库
                        </span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setDraft(new Set())}
            disabled={draft.size === 0}
            className="text-xs text-gray-400 transition-colors hover:text-gray-600 disabled:opacity-40 dark:hover:text-gray-300"
          >
            清空
          </button>
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">
              {draft.size > 0 ? `已选 ${draft.size} 本` : '未指定（全库检索）'}
            </span>
            <button type="button" onClick={onCancel} className="btn-secondary px-3 py-1.5 text-sm">
              取消
            </button>
            <button
              type="button"
              onClick={() => onConfirm(draft.size > 0 ? [...draft] : null)}
              className="btn-primary px-3.5 py-1.5 text-sm"
            >
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
