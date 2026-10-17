/**
 * 兼容 re-export：实现已迁至 src/utils/chapterBuilder.ts（前后端共用）。
 */
export {
  type Boundary,
  type BuiltChapter,
  type ChapterBuildOptions,
  type ChapterMode,
  type ChapterTitleKind,
  type CustomMergePlan,
  CHAPTER_MIN_SENTENCES,
  CHAPTER_MAX_SENTENCES,
  CHAPTER_PSEUDO_CHUNK,
  DEFAULT_TARGET_MAX_CHAPTERS,
  toChineseNumber,
  buildPseudoChapterTitle,
  buildPartSuffix,
  classifyChapterTitle,
  isAiRenamableTitle,
  reassignBlocksToChapters,
  mergeUndersizedDownward,
  mergeByTargetCount,
  applyCustomMerges,
  adaptiveMinSentences,
  buildChapters,
  buildChaptersByMode,
  chaptersToBoundaries,
  refineChapters,
  rebuildChaptersForSentences,
  detectHeadingBoundaries
} from '../../../src/utils/chapterBuilder'
