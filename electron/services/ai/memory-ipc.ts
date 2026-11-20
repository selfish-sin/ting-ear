import type { MemoryGetResult, MemoryErrorCode } from '../../../src/global'
import type { MemoryStore, MemoryLoadResult } from './memory-store'

const RESERVED_SCOPE_IDS = new Set(['global', '__global__', 'null', 'undefined'])

/** bookId 只接受 null（全局）或合法书籍 ID，拒绝路径与保留字 */
export function isValidMemoryScope(bookId: string | null): boolean {
  if (bookId === null) return true
  if (typeof bookId !== 'string') return false
  const trimmed = bookId.trim()
  if (!trimmed || trimmed !== bookId) return false
  if (RESERVED_SCOPE_IDS.has(trimmed)) return false
  return !/[\\/]/.test(trimmed)
}

interface MemoryIpcLog {
  info: (source: string, message: string, context?: Record<string, unknown>) => void
  warn: (
    source: string,
    message: string,
    details?: string,
    context?: Record<string, unknown>
  ) => void
}

/**
 * 记忆读取（设计 §2.2.3）：纯逻辑，不依赖 Electron 运行时，便于单测。
 * - 全局文件只能通过 null 访问；
 * - 可预期失败走判别联合；
 * - 每次调用写 TranscriptMemory 日志。
 */
export function createMemoryGetHandler(
  logService: MemoryIpcLog,
  memoryStore: Pick<MemoryStore, 'load'>
): (bookId: string | null) => Promise<MemoryGetResult> {
  return async (bookId) => {
    if (!isValidMemoryScope(bookId)) {
      logService.warn('TranscriptMemory', '拒绝非法的记忆作用域', undefined, {
        bookId: String(bookId)
      })
      return { success: false, error: '非法的书籍 ID', code: 'invalid_request' }
    }
    const result: MemoryLoadResult = await memoryStore.load(bookId)
    if (!result.ok) {
      logService.warn('TranscriptMemory', '读取记忆失败', result.error, {
        bookId: bookId ?? 'global',
        code: result.code
      })
      return { success: false, error: result.error, code: result.code as MemoryErrorCode }
    }
    logService.info('TranscriptMemory', `读取记忆 ${bookId ?? 'global'}`, {
      claims: result.file.claims.length,
      revision: result.file.revision,
      status: result.status
    })
    return {
      success: true,
      file: result.file,
      ...(result.warning ? { warning: result.warning } : {})
    }
  }
}
