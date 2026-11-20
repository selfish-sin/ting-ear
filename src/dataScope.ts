/**
 * 数据目录的「有什么」清单：主进程清理逻辑与设置页文案共用同一份，
 * 避免界面宣称删除的范围和实际删除的范围对不上（新增数据类别只改这里）。
 */

export interface DataDirJsonFile {
  name: string
  /**
   * 清空方式：
   * - `'[]'`：写入空数组（数组型文件；Windows 文件被占用时删不掉，截断更稳）
   * - `'{}'`：写入空对象（映射型文件，如 progress.json 的 bookId→进度）
   * - `'delete'`：直接删除（状态型文件，缺文件即空状态，避免空 `{}` 触发「账本缺少版本号」告警）
   */
  empty: '[]' | '{}' | 'delete'
}

/** 数据目录顶层的 JSON 文件 */
export const DATA_DIR_JSON_FILES: readonly DataDirJsonFile[] = [
  { name: 'books.json', empty: '[]' },
  // progress.json 是 ProgressMap（bookId → 进度对象），不是数组
  { name: 'progress.json', empty: '{}' },
  { name: 'history.json', empty: '[]' },
  { name: 'logs.json', empty: '[]' },
  { name: 'bookmarks.json', empty: '[]' },
  { name: 'albums.json', empty: '[]' },
  { name: 'ai-history.json', empty: 'delete' },
  { name: 'ingest-status.json', empty: 'delete' },
  { name: 'kb-dashboard-cache.json', empty: 'delete' },
  { name: 'wiki-sync.json', empty: 'delete' }
]

/**
 * 数据目录下随「删除全部」一起清掉的子目录。
 * 含正文衍生数据（outlines/vectors/atlas/library）与用户口述数据（transcripts/memory）。
 */
export const DATA_DIR_CLEAR_DIRS: readonly string[] = [
  'covers',
  'cache',
  'outlines',
  'library',
  'transcripts',
  'memory',
  'vectors',
  'atlas'
]

/** 固定名字的音频缓存目录 */
export const AUDIO_CACHE_DIRS: readonly string[] = ['edge_cache']
/** 通用引擎缓存目录前缀（cache_<engineId>） */
export const AUDIO_CACHE_PREFIX = 'cache_'

/** 「删除全部」明确保留的内容：自定义背景图由保留的设置引用，删了会变成坏配置 */
export const DATA_DIR_PRESERVED: readonly string[] = ['backgrounds']

/** 清空型操作的返回：界面据此显示真实范围与失败项 */
export interface ClearDataResult {
  success: boolean
  removed: string[]
  failed: { path: string; error: string }[]
  error?: string
}
