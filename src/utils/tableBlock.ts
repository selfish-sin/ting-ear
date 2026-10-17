import type { Block } from '../global'

/**
 * 表格块单点定义（渲染层 + 主进程共用）。
 *
 * 数据落在 Block.meta.table（JSON 字符串）里，Block.text 仍是扁平文本：
 * - text 参与 deriveSentences → 句子索引、章节切分、知识库 ingest 都照常工作
 * - meta.table 只负责渲染真表格
 * 这样无需给 Block 增加新字段，也不破坏 `isValidStructure` 的「块=章内连续分区」契约。
 */

/** 渲染与 JSON 体积上限：超宽/超长表只截断，不整块丢弃 */
export const TABLE_MAX_ROWS = 300
export const TABLE_MAX_COLS = 16
export const TABLE_MAX_CELL_CHARS = 500

export interface TableData {
  rows: string[][]
  header: boolean
}

/** 去控制符（用码点判断，避免 control-regex） */
function stripControlChars(value: string): string {
  let out = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    out += code < 0x20 || code === 0x7f ? ' ' : char
  }
  return out
}

/** 单元格文本清洗：去控制符、压空白、截断 */
function normalizeCell(value: unknown): string {
  return stripControlChars(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TABLE_MAX_CELL_CHARS)
}

/**
 * 规整表格：清单元格、丢全空行、右侧补空对齐列数、套限额。
 * 返回 null 表示没有可显示内容（调用方按普通文本降级）。
 */
export function normalizeTableRows(input: unknown, header = false): TableData | null {
  if (!Array.isArray(input)) return null
  const cleaned: string[][] = []
  for (const row of input) {
    if (!Array.isArray(row)) continue
    const cells = row.map(normalizeCell)
    if (cells.some((cell) => cell !== '')) cleaned.push(cells)
    if (cleaned.length >= TABLE_MAX_ROWS) break
  }
  if (cleaned.length === 0) return null

  const width = Math.min(
    TABLE_MAX_COLS,
    Math.max(...cleaned.map((row) => Math.min(row.length, TABLE_MAX_COLS)))
  )
  if (width <= 0) return null

  const rows = cleaned.map((row) => {
    const cells = row.slice(0, width)
    while (cells.length < width) cells.push('')
    return cells
  })

  // 单行表没有表头意义，按普通单元格渲染
  return { rows, header: header && rows.length > 1 }
}

/** 表格 → Block 的 text / meta 两个字段 */
export function toTableBlockFields(table: TableData): {
  text: string
  meta: Record<string, string>
} {
  return {
    text: table.rows.map((row) => row.join(' | ')).join('\n'),
    meta: { table: JSON.stringify({ rows: table.rows, header: table.header }) }
  }
}

/** 读回表格渲染数据；meta 缺失或损坏 → null（渲染层回退纯文本） */
export function readTableBlock(block: Pick<Block, 'meta'> | null | undefined): TableData | null {
  const raw = block?.meta?.table
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const { rows, header } = parsed as { rows?: unknown; header?: unknown }
    const normalized = normalizeTableRows(rows, header === true)
    return normalized
  } catch {
    return null
  }
}
