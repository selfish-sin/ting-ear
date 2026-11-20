import type {
  MemoryClaimStatus,
  MemoryErrorCode,
  MemoryGetResult,
  MemoryMutationResult
} from '../../../src/global'
import type {
  MemoryStore,
  MemoryLoadResult,
  MemoryStoreMutationResult
} from './memory-store'

const CLAIM_TEXT_MAX = 500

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

function invalidMutation(error: string): MemoryMutationResult {
  return { success: false, error, code: 'invalid_request' }
}

function isValidClaimId(claimId: unknown): claimId is string {
  return typeof claimId === 'string' && claimId.trim() === claimId && claimId.length > 0 && claimId.length <= 100
}

function toMutationResult(result: MemoryStoreMutationResult): MemoryMutationResult {
  if (result.ok) {
    return {
      success: true,
      file: result.file,
      ...(result.warning ? { warning: result.warning } : {})
    }
  }
  return { success: false, error: result.error, code: result.code }
}

function logMutation(
  logService: MemoryIpcLog,
  action: string,
  bookId: string | null,
  claimId: string,
  result: MemoryStoreMutationResult
): void {
  if (result.ok) {
    logService.info('TranscriptMemory', `${action} 记忆条目`, {
      bookId: bookId ?? 'global',
      claimId,
      revision: result.file.revision
    })
  } else {
    logService.warn('TranscriptMemory', `${action} 记忆条目失败`, result.error, {
      bookId: bookId ?? 'global',
      claimId,
      code: result.code
    })
  }
}

/** 只改文本：1～500 字，折叠换行后写入；只动 text/userEdited/updatedAt/confidence */
export function createMemoryUpdateHandler(
  logService: MemoryIpcLog,
  memoryStore: Pick<MemoryStore, 'updateClaimText'>
): (bookId: string | null, claimId: string, text: string) => Promise<MemoryMutationResult> {
  return async (bookId, claimId, text) => {
    if (!isValidMemoryScope(bookId)) return invalidMutation('非法的书籍 ID')
    if (!isValidClaimId(claimId)) return invalidMutation('非法条目 ID')
    if (typeof text !== 'string') return invalidMutation('记忆文本必须是字符串')
    const trimmed = text.trim()
    if (!trimmed) return invalidMutation('记忆文本不能为空')
    if (trimmed.length > CLAIM_TEXT_MAX) {
      return invalidMutation(`记忆文本不能超过 ${CLAIM_TEXT_MAX} 字`)
    }
    const result = await memoryStore.updateClaimText(bookId, claimId, trimmed)
    logMutation(logService, '编辑', bookId, claimId, result)
    return toMutationResult(result)
  }
}

/** 物理删除：后继 predecessor 重接被删条目的前驱，清理 premises 引用 */
export function createMemoryDeleteHandler(
  logService: MemoryIpcLog,
  memoryStore: Pick<MemoryStore, 'deleteClaim'>
): (bookId: string | null, claimId: string) => Promise<MemoryMutationResult> {
  return async (bookId, claimId) => {
    if (!isValidMemoryScope(bookId)) return invalidMutation('非法的书籍 ID')
    if (!isValidClaimId(claimId)) return invalidMutation('非法条目 ID')
    const result = await memoryStore.deleteClaim(bookId, claimId)
    logMutation(logService, '删除', bookId, claimId, result)
    return toMutationResult(result)
  }
}

/** 手动状态迁移：resolved 仅允许困惑/问题；superseded/retracted 触发直接前提复核 */
export function createMemoryChangeStatusHandler(
  logService: MemoryIpcLog,
  memoryStore: Pick<MemoryStore, 'changeClaimStatus'>
): (
  bookId: string | null,
  claimId: string,
  status: MemoryClaimStatus
) => Promise<MemoryMutationResult> {
  return async (bookId, claimId, status) => {
    if (!isValidMemoryScope(bookId)) return invalidMutation('非法的书籍 ID')
    if (!isValidClaimId(claimId)) return invalidMutation('非法条目 ID')
    const result = await memoryStore.changeClaimStatus(bookId, claimId, status)
    logMutation(logService, '改状态', bookId, claimId, result)
    return toMutationResult(result)
  }
}

/** 合并同文件两条：保留 keep 文本，合并证据/前提与演进引用；成环返回 conflict */
export function createMemoryMergeHandler(
  logService: MemoryIpcLog,
  memoryStore: Pick<MemoryStore, 'mergeClaims'>
): (
  bookId: string | null,
  keepId: string,
  removeId: string
) => Promise<MemoryMutationResult> {
  return async (bookId, keepId, removeId) => {
    if (!isValidMemoryScope(bookId)) return invalidMutation('非法的书籍 ID')
    if (!isValidClaimId(keepId) || !isValidClaimId(removeId)) {
      return invalidMutation('非法条目 ID')
    }
    if (keepId === removeId) return invalidMutation('不能合并同一条记忆')
    const result = await memoryStore.mergeClaims(bookId, keepId, removeId)
    logMutation(logService, '合并', bookId, keepId, result)
    return toMutationResult(result)
  }
}
