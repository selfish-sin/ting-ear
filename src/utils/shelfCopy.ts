export type ShelfEmptyKind = 'library' | 'album' | 'search'

export function resolveShelfEmptyKind(opts: {
  displayCount: number
  searchKeyword: string
  activeAlbumId: string | null
}): ShelfEmptyKind | null {
  const { displayCount, searchKeyword, activeAlbumId } = opts
  if (displayCount > 0) return null
  if (searchKeyword.trim() !== '') return 'search'
  if (activeAlbumId) return 'album'
  return 'library'
}

export function formatBookProgress(chapterTitle: string | undefined, percent: number): string {
  const rounded = Math.round(percent)
  return chapterTitle ? `${chapterTitle} · ${rounded}%` : `已读 ${rounded}%`
}
