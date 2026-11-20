/**
 * progress.json 的容错读取（不依赖 electron，便于单测）。
 * 该文件是 `bookId → 进度对象` 的映射；历史清理逻辑曾把它写成 `[]`，
 * 直接当对象用会把索引键混进进度表，因此统一在读取处收敛类型。
 */
export function normalizeProgressMap<T>(raw: unknown): Record<string, T> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as Record<string, T>
}
