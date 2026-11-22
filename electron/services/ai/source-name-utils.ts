/**
 * 知识库源名解析纯函数（叶子模块，无运行时依赖）。
 * 从 ingest-scheduler 抽出，避免 kb-reconcile ↔ ingest-scheduler 的值导入环。
 */
import type { NmemSourceInfo } from './nmem-bridge'

/** 从 source 显示名解析听伴 bookId（`… [bookId=uuid]`） */
export function parseBookIdFromSourceName(name: string): string | null {
  if (!name) return null
  const m = name.match(/\[bookId=([^\]]+)\]/)
  return m ? m[1] : null
}

/**
 * 同 bookId 多源时选保留哪一个：
 * 1) status=ready 优先
 * 2) version 更高优先（nmem v2/v3）
 * 3) 与 preferSourceId 一致的优先（本地状态记录的那条）
 * 4) id 字典序兜底（稳定）
 */
export function pickPreferredSource(
  list: NmemSourceInfo[],
  preferSourceId?: string
): NmemSourceInfo {
  const ranked = [...list].sort((a, b) => {
    const readyA = a.status === 'ready' ? 0 : 1
    const readyB = b.status === 'ready' ? 0 : 1
    if (readyA !== readyB) return readyA - readyB
    const verA = typeof a.version === 'number' ? a.version : 0
    const verB = typeof b.version === 'number' ? b.version : 0
    if (verA !== verB) return verB - verA
    if (preferSourceId) {
      if (a.id === preferSourceId && b.id !== preferSourceId) return -1
      if (b.id === preferSourceId && a.id !== preferSourceId) return 1
    }
    return a.id.localeCompare(b.id)
  })
  return ranked[0]
}
