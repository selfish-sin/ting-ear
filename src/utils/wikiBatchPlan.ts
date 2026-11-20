import type { WikiExportPreview } from '../global'

export interface WikiBatchClassification {
  /** 需要导出的书 ID（保持选择顺序） */
  exportIds: string[]
  /** 已是最新、无需重写的书名 */
  unchanged: string[]
  /** 与前面某本内容完全相同的重复副本书名 */
  duplicates: string[]
  /** 没有可导出章节的书名 */
  empty: string[]
}

/** 导出侧只导出有句子的章，这里必须用同一口径 */
function exportableChapters(preview: WikiExportPreview) {
  return preview.chapters.filter((chapter) => chapter.sentenceCount > 0)
}

/**
 * 章 hash 覆盖书名/作者/章标题/正文，整套 hash 相同即可视为同一本书的重复副本；
 * 指纹不含书 ID，所以重复导入得到的两个副本会被识别为同一内容。
 */
export function previewFingerprint(preview: WikiExportPreview): string {
  return exportableChapters(preview)
    .map((chapter) => chapter.contentHash)
    .join('|')
}

/**
 * 批量导出前的预检分类：提前剔除法重复占用导出流程的书。
 * 已是最新的书优先归入 unchanged，不参与重复判定。
 */
export function classifyWikiBatch(previews: WikiExportPreview[]): WikiBatchClassification {
  const result: WikiBatchClassification = {
    exportIds: [],
    unchanged: [],
    duplicates: [],
    empty: []
  }
  const seen = new Set<string>()
  for (const preview of previews) {
    const exportable = exportableChapters(preview)
    if (exportable.length === 0 || preview.filePaths.length === 0) {
      result.empty.push(preview.bookTitle)
      continue
    }
    if (exportable.every((chapter) => chapter.status === 'exported')) {
      seen.add(previewFingerprint(preview))
      result.unchanged.push(preview.bookTitle)
      continue
    }
    const fingerprint = previewFingerprint(preview)
    if (seen.has(fingerprint)) {
      result.duplicates.push(preview.bookTitle)
      continue
    }
    seen.add(fingerprint)
    result.exportIds.push(preview.bookId)
  }
  return result
}
