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
/** 表格说明（<caption>）上限：只做说明，不需要长文本 */
export const TABLE_MAX_CAPTION_CHARS = 200

/** 合并单元格锚点（0 基）；被覆盖的格子在 rows 里是空串 */
export interface TableMerge {
  row: number
  col: number
  rowSpan: number
  colSpan: number
}

export interface TableData {
  rows: string[][]
  header: boolean
  /** <td colspan/rowspan> 合并锚点；重渲染时按锚点还原跨行跨列 */
  merges?: TableMerge[]
  /** <caption>：同时写进 block.text 首行，保证表格标题可被检索 */
  caption?: string
  /** 行/列/单元格触到上限被裁过（渲染层据此提示，不静默丢内容） */
  truncated?: boolean
}

/** 解析层可给单元格带跨度；纯字符串等价 colspan=rowspan=1 */
export interface TableCellInput {
  text?: unknown
  colSpan?: unknown
  rowSpan?: unknown
}

interface RawCell {
  text: string
  cut: boolean
  colSpan: number
  rowSpan: number
}

export interface NormalizeTableOptions {
  /** <caption> 原文；为空/超长会清洗或截断 */
  caption?: string
  /**
   * 读回已展开的网格时保留纯空行。
   * 行合并（rowspan）覆盖到的行在 rows 里全是空串，按「空行=无内容」丢掉会让合并错位。
   */
  keepEmptyRows?: boolean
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

/** 单元格文本清洗：去控制符、压空白、截断（返回是否被截断） */
function cleanCellText(value: unknown): { text: string; cut: boolean } {
  const source = stripControlChars(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
  return {
    text: source.slice(0, TABLE_MAX_CELL_CHARS),
    cut: source.length > TABLE_MAX_CELL_CHARS
  }
}

function normalizeCaption(value: unknown): string {
  if (typeof value !== 'string') return ''
  return stripControlChars(value).replace(/\s+/g, ' ').trim().slice(0, TABLE_MAX_CAPTION_CHARS)
}

/** colspan/rowspan：非法/缺省按 1，超过上限按上限（由调用方记录截断） */
function readSpan(value: unknown, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 1) return 1
  return Math.min(Math.floor(parsed), max)
}

function toRawCell(value: unknown): RawCell {
  if (value && typeof value === 'object') {
    const cell = value as TableCellInput
    const { text, cut } = cleanCellText(cell.text)
    return {
      text,
      cut,
      colSpan: readSpan(cell.colSpan, TABLE_MAX_COLS),
      rowSpan: readSpan(cell.rowSpan, TABLE_MAX_ROWS)
    }
  }
  const { text, cut } = cleanCellText(value)
  return { text, cut, colSpan: 1, rowSpan: 1 }
}

/**
 * 规整表格：清单元格、丢全空行、按 colspan/rowspan 展开成矩阵、套限额。
 * 返回 null 表示没有可显示内容（调用方按普通文本降级）。
 */
export function normalizeTableRows(
  input: unknown,
  header = false,
  options: NormalizeTableOptions = {}
): TableData | null {
  if (!Array.isArray(input)) return null

  let truncated = false
  const rawRows: RawCell[][] = []
  for (const row of input) {
    if (!Array.isArray(row)) continue
    if (rawRows.length >= TABLE_MAX_ROWS) {
      truncated = true
      break
    }
    const cells: RawCell[] = []
    for (const value of row) {
      const cell = toRawCell(value)
      if (cell.cut) truncated = true
      // 空串保留列位：`| a |  | c |` 的空列不能被挤掉
      cells.push(cell)
    }
    if (cells.every((cell) => cell.text === '' && cell.colSpan === 1 && cell.rowSpan === 1)) {
      // 展开网格里被行合并覆盖的空行要保留，否则整行合并会错位
      if (options.keepEmptyRows) rawRows.push([])
      continue
    }
    rawRows.push(cells)
  }
  if (rawRows.length === 0) return null

  // 表宽上限取「各行 colspan 之和」的最大值，避免畸形 colspan=99 凭空撑出 16 列
  let naturalWidth = 0
  for (const row of rawRows) {
    let width = 0
    for (const cell of row) width += cell.colSpan
    if (width > naturalWidth) naturalWidth = width
  }
  const maxCols = Math.min(TABLE_MAX_COLS, Math.max(1, naturalWidth))

  const grid: string[][] = []
  const merges: TableMerge[] = []
  const totalRows = rawRows.length

  rawRows.forEach((cells, rowIndex) => {
    const row: string[] = (grid[rowIndex] ||= [])
    let col = 0
    for (const cell of cells) {
      while (row[col] !== undefined) col += 1
      if (col >= maxCols) {
        truncated = true
        break
      }
      const colSpan = Math.min(cell.colSpan, maxCols - col)
      const rowSpan = Math.min(cell.rowSpan, totalRows - rowIndex)
      if (colSpan < cell.colSpan || rowSpan < cell.rowSpan) truncated = true
      for (let dr = 0; dr < rowSpan; dr += 1) {
        const target: string[] = (grid[rowIndex + dr] ||= [])
        for (let dc = 0; dc < colSpan; dc += 1) {
          target[col + dc] = dr === 0 && dc === 0 ? cell.text : ''
        }
      }
      if (rowSpan > 1 || colSpan > 1) {
        merges.push({ row: rowIndex, col, rowSpan, colSpan })
      }
      col += colSpan
    }
  })

  const width = Math.min(
    maxCols,
    Math.max(...grid.map((row) => row.length))
  )
  if (width <= 0) return null

  const rows = grid.map((row) => {
    const cells = row.slice(0, width)
    while (cells.length < width) cells.push('')
    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index] === undefined) cells[index] = ''
    }
    return cells
  })

  const caption = normalizeCaption(options.caption)
  // 单行表没有表头意义，按普通单元格渲染
  return {
    rows,
    header: header && rows.length > 1,
    ...(merges.length > 0 ? { merges } : {}),
    ...(caption ? { caption } : {}),
    ...(truncated ? { truncated: true } : {})
  }
}

/** 表格 → Block 的 text / meta 两个字段 */
export function toTableBlockFields(table: TableData): {
  text: string
  meta: Record<string, string>
} {
  const lines = table.rows.map((row) => row.join(' | '))
  // 说明放首行：句子索引 / 检索 / 降级文本都能看到表格标题
  const text = table.caption ? [table.caption, ...lines].join('\n') : lines.join('\n')
  const payload: Record<string, unknown> = { rows: table.rows, header: table.header }
  if (table.merges?.length) payload.merges = table.merges
  if (table.caption) payload.caption = table.caption
  if (table.truncated) payload.truncated = true
  return { text, meta: { table: JSON.stringify(payload) } }
}

/** 读回合并信息：只保留落在当前网格内的锚点，跨度按剩余行列收紧 */
function readMerges(value: unknown, rowCount: number, colCount: number): TableMerge[] {
  if (!Array.isArray(value)) return []
  const merges: TableMerge[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { row, col, rowSpan, colSpan } = item as Record<string, unknown>
    if (!Number.isInteger(row) || !Number.isInteger(col)) continue
    const r = row as number
    const c = col as number
    if (r < 0 || c < 0 || r >= rowCount || c >= colCount) continue
    const rs = Math.min(rowCount - r, readSpan(rowSpan, TABLE_MAX_ROWS))
    const cs = Math.min(colCount - c, readSpan(colSpan, TABLE_MAX_COLS))
    if (rs > 1 || cs > 1) merges.push({ row: r, col: c, rowSpan: rs, colSpan: cs })
  }
  return merges
}

/** 读回表格渲染数据；meta 缺失或损坏 → null（渲染层回退纯文本） */
export function readTableBlock(block: Pick<Block, 'meta'> | null | undefined): TableData | null {
  const raw = block?.meta?.table
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const { rows, header, merges, caption, truncated } = parsed as {
      rows?: unknown
      header?: unknown
      merges?: unknown
      caption?: unknown
      truncated?: unknown
    }
    const storedMerges = Array.isArray(merges) && merges.length > 0
    const normalized = normalizeTableRows(rows, header === true, {
      caption: typeof caption === 'string' ? caption : undefined,
      // 有合并信息时，被覆盖的空行是结构的一部分，不能当空行丢掉
      keepEmptyRows: storedMerges
    })
    if (!normalized) return null
    const rowCount = normalized.rows.length
    const colCount = normalized.rows[0]?.length || 0
    const safeMerges = storedMerges ? readMerges(merges, rowCount, colCount) : []
    return {
      ...normalized,
      ...(safeMerges.length > 0 ? { merges: safeMerges } : {}),
      // 存的时候已被裁过，重算不出来，只能沿用标记
      ...(truncated === true ? { truncated: true } : {})
    }
  } catch {
    return null
  }
}
