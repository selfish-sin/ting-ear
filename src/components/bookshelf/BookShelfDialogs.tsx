import { Copy, X } from 'lucide-react'
import type { BookData, CustomAlbum } from '../../global'
import { ALBUM_TITLE_MAX_LENGTH } from '../../utils/albumUtils'
import { BOOK_TITLE_MAX_LENGTH } from '../../utils/bookData'
import { buildProofreadPrompt } from '../../utils/proofreadPrompt'
import ContextMenu, { type ContextMenuGroup } from '../ui/ContextMenu'
import { ConfirmDialog } from '../ui/ConfirmDialog'

export type AlbumEditor =
  { mode: 'create'; parentId: string | null } | { mode: 'rename'; album: CustomAlbum }

export interface ProofreadPreviewState {
  book: BookData
  filePath: string
  stats: { oldCount: number; newCount: number; unchanged: number; added: number; removed: number }
  preview: string[]
}

export interface ExportProofreadConfirmState {
  book: BookData
  sentenceCount: number
  charCount: number
  preview: string[]
}

interface BookShelfDialogsProps {
  // 右键菜单
  contextMenu: { book: BookData; x: number; y: number; triggerElement: HTMLElement | null } | null
  bookMenuGroups: ContextMenuGroup[]
  onCloseMenu: () => void
  // 删除书确认
  deleteTarget: { mode: 'single'; book: BookData } | { mode: 'batch'; ids: string[] } | null
  deleteRemoteChecked: boolean
  onDeleteRemoteChecked: (checked: boolean) => void
  onDeleteConfirm: () => void
  onDeleteCancel: () => void
  // 删除专辑确认
  albumDeleteTarget: CustomAlbum | null
  onDeleteAlbum: (album: CustomAlbum) => void
  onAlbumDeleteCancel: () => void
  // 编辑书名
  bookTitleEditor: BookData | null
  bookTitleDraft: string
  onBookTitleDraft: (value: string) => void
  onSubmitBookTitle: (event: React.FormEvent) => void
  onCloseBookTitle: () => void
  // 导入校对稿预览
  proofreadPreview: ProofreadPreviewState | null
  onCloseProofreadPreview: () => void
  onConfirmImportProofread: () => void
  // 导出校对稿确认
  exportProofreadConfirm: ExportProofreadConfirmState | null
  onCloseExportProofread: () => void
  onConfirmExportProofread: () => void
  onCopyProofreadPrompt: () => void
  // 新建/编辑专辑
  albumEditor: AlbumEditor | null
  albumTitleDraft: string
  onAlbumTitleDraft: (value: string) => void
  onSubmitAlbum: (event: React.FormEvent) => void
  onCloseAlbumEditor: () => void
  // 添加内容到专辑
  addContentOpen: boolean
  addContentAlbum: CustomAlbum | null
  books: BookData[]
  onToggleAlbumBook: (bookId: string) => void
  onCloseAddContent: () => void
}

/** 书架全部浮层：右键菜单 + 删除/专辑/书名/校对稿弹窗。状态由 BookShelf 持有，此处纯展示。 */
export default function BookShelfDialogs(props: BookShelfDialogsProps) {
  const {
    contextMenu,
    bookMenuGroups,
    onCloseMenu,
    deleteTarget,
    deleteRemoteChecked,
    onDeleteRemoteChecked,
    onDeleteConfirm,
    onDeleteCancel,
    albumDeleteTarget,
    onDeleteAlbum,
    onAlbumDeleteCancel,
    bookTitleEditor,
    bookTitleDraft,
    onBookTitleDraft,
    onSubmitBookTitle,
    onCloseBookTitle,
    proofreadPreview,
    onCloseProofreadPreview,
    onConfirmImportProofread,
    exportProofreadConfirm,
    onCloseExportProofread,
    onConfirmExportProofread,
    onCopyProofreadPrompt,
    albumEditor,
    albumTitleDraft,
    onAlbumTitleDraft,
    onSubmitAlbum,
    onCloseAlbumEditor,
    addContentOpen,
    addContentAlbum,
    books,
    onToggleAlbumBook,
    onCloseAddContent
  } = props

  return (
    <>
      <ContextMenu
        open={contextMenu !== null}
        point={{ x: contextMenu?.x ?? 0, y: contextMenu?.y ?? 0 }}
        groups={bookMenuGroups}
        ariaLabel="书籍操作"
        triggerElement={contextMenu?.triggerElement}
        onClose={onCloseMenu}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget?.mode === 'single'
            ? `删除《${deleteTarget.book.title}》`
            : deleteTarget
              ? `删除选中的 ${deleteTarget.ids.length} 本书`
              : ''
        }
        description="进度和书签将一并清除。"
        checkboxLabel="同时删除远程知识库源"
        checkboxChecked={deleteRemoteChecked}
        onCheckboxChange={onDeleteRemoteChecked}
        danger
        onConfirm={() => void onDeleteConfirm()}
        onCancel={onDeleteCancel}
      />

      <ConfirmDialog
        open={albumDeleteTarget !== null}
        title={albumDeleteTarget ? `删除专辑「${albumDeleteTarget.title}」` : ''}
        description="专辑内的书籍不会被删除，只是移出该专辑。"
        danger
        confirmLabel="删除"
        onConfirm={() => {
          const album = albumDeleteTarget
          onAlbumDeleteCancel()
          if (album) onDeleteAlbum(album)
        }}
        onCancel={onAlbumDeleteCancel}
      />

      {bookTitleEditor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCloseBookTitle}
        >
          <form
            onSubmit={onSubmitBookTitle}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md rounded-lg bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">编辑文章标题</h3>
              <button
                type="button"
                onClick={onCloseBookTitle}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <label
              className="block text-sm text-gray-600 dark:text-gray-300 mb-2"
              htmlFor="book-title-input"
            >
              文章标题（1-{BOOK_TITLE_MAX_LENGTH} 个字符）
            </label>
            <input
              id="book-title-input"
              autoFocus
              value={bookTitleDraft}
              maxLength={BOOK_TITLE_MAX_LENGTH}
              onChange={(event) => onBookTitleDraft(event.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={onCloseBookTitle}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {proofreadPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCloseProofreadPreview}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                导入校对稿 · 《{proofreadPreview.book.title}》
              </h3>
              <button
                type="button"
                onClick={onCloseProofreadPreview}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-400 mb-3">
              请确认校对稿内容后再导入；导入前当前文本会备份为「外部校对」版本，可从阅读器版本菜单回退。
            </p>
            <div className="grid grid-cols-4 gap-2 mb-3 text-center">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.oldCount}
                </div>
                <div className="text-[10px] text-gray-400">原句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.newCount}
                </div>
                <div className="text-[10px] text-gray-400">新句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {proofreadPreview.stats.unchanged}
                </div>
                <div className="text-[10px] text-gray-400">完全相同</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  +{proofreadPreview.stats.added} / -{proofreadPreview.stats.removed}
                </div>
                <div className="text-[10px] text-gray-400">新增 / 删除</div>
              </div>
            </div>
            <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-56 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line">
              {proofreadPreview.preview.join('\n')}
              {proofreadPreview.stats.newCount > proofreadPreview.preview.length && (
                <span className="text-gray-400">
                  {'\n'}(…共 {proofreadPreview.stats.newCount} 句，导入后可全文查看)
                </span>
              )}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={onCloseProofreadPreview}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void onConfirmImportProofread()}
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {exportProofreadConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCloseExportProofread}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                导出校对稿 · 《{exportProofreadConfirm.book.title}》
              </h3>
              <button
                type="button"
                onClick={onCloseExportProofread}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                title="关闭"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-400 mb-3">
              将导出当前正文为 TXT（每句一行，UTF-8），供外部 AI 校对；校对结果通过「导入校对稿」回写，
              导入前文本会自动备份，可在阅读器版本菜单回退。
            </p>
            <div className="grid grid-cols-3 gap-2 mb-3 text-center">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {exportProofreadConfirm.sentenceCount}
                </div>
                <div className="text-[10px] text-gray-400">句数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                  {exportProofreadConfirm.charCount.toLocaleString()}
                </div>
                <div className="text-[10px] text-gray-400">字符数</div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-2">
                <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">每句一行</div>
                <div className="text-[10px] text-gray-400">TXT · UTF-8</div>
              </div>
            </div>
            <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-40 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line mb-3">
              {exportProofreadConfirm.preview.join('\n')}
              {exportProofreadConfirm.sentenceCount > exportProofreadConfirm.preview.length && (
                <span className="text-gray-400">
                  {'\n'}(…共 {exportProofreadConfirm.sentenceCount} 句，导出后可全文查看)
                </span>
              )}
            </div>
            <div className="mb-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                  推荐 AI 提示词（连同校对稿一起发给 AI）
                </span>
                <button
                  type="button"
                  onClick={() => void onCopyProofreadPrompt()}
                  className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Copy className="w-3.5 h-3.5" />复制提示词
                </button>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 max-h-40 overflow-y-auto text-xs leading-relaxed text-gray-600 dark:text-gray-300 whitespace-pre-line">
                {buildProofreadPrompt(exportProofreadConfirm.book.title)}
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={onCloseExportProofread}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void onConfirmExportProofread()}
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                确认导出
              </button>
            </div>
          </div>
        </div>
      )}

      {albumEditor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCloseAlbumEditor}
        >
          <form
            onSubmit={onSubmitAlbum}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white dark:bg-dark-raised shadow-2xl p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                {albumEditor.mode === 'create' ? '新建专辑' : '编辑专辑标题'}
              </h3>
              <button
                type="button"
                onClick={onCloseAlbumEditor}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <label
              className="block text-sm text-gray-600 dark:text-gray-300 mb-2"
              htmlFor="album-title-input"
            >
              专辑标题（1-{ALBUM_TITLE_MAX_LENGTH} 个字符）
            </label>
            <input
              id="album-title-input"
              autoFocus
              value={albumTitleDraft}
              maxLength={ALBUM_TITLE_MAX_LENGTH}
              onChange={(event) => onAlbumTitleDraft(event.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary/30"
              placeholder="例如：通勤听书"
            />
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={onCloseAlbumEditor}
                className="px-3 py-1.5 text-sm rounded-lg text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {addContentOpen && addContentAlbum && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={onCloseAddContent}
        >
          <div
            className="w-full max-w-lg max-h-[80vh] flex flex-col rounded-xl bg-white dark:bg-dark-raised shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-gray-700">
              <div>
                <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                  添加内容到“{addContentAlbum.title}”
                </h3>
                <p className="text-xs text-gray-400 mt-1">当前支持添加书籍；勾选后会立即保存。</p>
              </div>
              <button
                onClick={onCloseAddContent}
                className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {books.length === 0 ? (
                <p className="p-6 text-center text-sm text-gray-400">请先导入书籍。</p>
              ) : (
                books.map((book) => {
                  const checked = addContentAlbum.items.some(
                    (item) => item.resourceType === 'book' && item.resourceId === book.id
                  )
                  return (
                    <label
                      key={book.id}
                      className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleAlbumBook(book.id)}
                        className="w-4 h-4 accent-primary"
                      />
                      <span
                        className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200"
                        title={book.title}
                      >
                        {book.title}
                      </span>
                      <span className="text-xs text-gray-400 truncate max-w-28">{book.author}</span>
                    </label>
                  )
                })
              )}
            </div>
            <div className="flex justify-end px-5 py-3 border-t border-gray-100 dark:border-gray-700">
              <button
                onClick={onCloseAddContent}
                className="px-4 py-1.5 text-sm rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
