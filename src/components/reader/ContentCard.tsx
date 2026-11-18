import { memo, useState, type ElementType } from 'react'
import { ChevronDown, ChevronRight, Code2, Quote, Square, Volume2 } from 'lucide-react'
import type { Block } from '../../global'
import { cn } from '../../utils/cn'
import { readLineBreaks } from '../../utils/lineBreaks'
import { MathText } from './MathText'
import { TABLE_MAX_COLS, TABLE_MAX_ROWS, readTableBlock, type TableData } from '../../utils/tableBlock'

interface ContentCardProps {
  block: Block
  sentences: string[]
  currentSentenceIndex: number
  onSpeakRaw?: (
    text: string,
    onSentence?: (sentenceIndex: number, total: number) => void
  ) => Promise<void>
  onStopRaw?: () => void
  /** 点击某句：只设定播放起点 */
  onSeekToSentence?: (sentenceIndex: number) => void
  /** 双击某句：从该句开始连续朗读 */
  onPlayFromSentence?: (sentenceIndex: number) => void
  /** 朗读伴读：本次会话已读到的原文句（分析后锚定） */
  highlightedReadIndexes?: Set<number>
  /** 朗读伴读：当前选中的转写段对应原句 */
  activeReadSentenceIndex?: number | null
}

/** 标题层级 → 字号（阅读器比例：h1 ≈ 1.6×正文，h3 起接近正文） */
const headingSizes: Record<number, string> = {
  1: 'text-[1.6em] leading-tight',
  2: 'text-[1.3em] leading-snug',
  3: 'text-[1.12em] leading-snug',
  4: 'text-[1em]',
  5: 'text-[0.95em]',
  6: 'text-[0.9em]'
}

interface TableRenderCell {
  col: number
  text: string
  colSpan?: number
  rowSpan?: number
}

/** 一行里真正要输出的格：跳过被合并覆盖的位置，锚点带 colspan/rowspan */
function tableRowCells(table: TableData, rowIndex: number): TableRenderCell[] {
  const row = table.rows[rowIndex] || []
  const merges = table.merges || []
  const covered = new Set<string>()
  for (const merge of merges) {
    for (let dr = 0; dr < merge.rowSpan; dr += 1) {
      for (let dc = 0; dc < merge.colSpan; dc += 1) {
        if (dr > 0 || dc > 0) covered.add(`${merge.row + dr}:${merge.col + dc}`)
      }
    }
  }
  const cells: TableRenderCell[] = []
  for (let col = 0; col < row.length; col += 1) {
    if (covered.has(`${rowIndex}:${col}`)) continue
    const merge = merges.find((item) => item.row === rowIndex && item.col === col)
    cells.push({
      col,
      text: row[col],
      ...(merge && merge.colSpan > 1 ? { colSpan: merge.colSpan } : {}),
      ...(merge && merge.rowSpan > 1 ? { rowSpan: merge.rowSpan } : {})
    })
  }
  return cells
}

function ContentCard({
  block,
  sentences,
  currentSentenceIndex,
  onSpeakRaw,
  onStopRaw,
  onSeekToSentence,
  onPlayFromSentence,
  highlightedReadIndexes,
  activeReadSentenceIndex
}: ContentCardProps) {
  const isNote = block.type === 'footnote' || block.type === 'endnote'
  const isPlainReadingBlock = block.type === 'paragraph' || block.type === 'list'
  const [collapsed, setCollapsed] = useState(isNote)
  const [isRawSpeaking, setIsRawSpeaking] = useState(false)
  const [rawSentenceIndex, setRawSentenceIndex] = useState(-1)
  const [start, end] = block.sentenceRange
  const isActive = currentSentenceIndex >= start && currentSentenceIndex < end
  const blockSentences = sentences.slice(start, end)
  // 与「朗读本段」一致：ttsSkip 块不参与朗读，双击不挂播放
  const canPlayFromSentence = Boolean(onPlayFromSentence) && !block.ttsSkip
  // 表格块：meta.table 是渲染数据；损坏/缺失时回退 block.text 预格式文本（不吞内容）
  const tableData = block.type === 'table' ? readTableBlock(block) : null
  // 原文换行：块内哪些句子之后要断行（诗句/列表/OCR 断行），不参与句子索引
  const lineBreaks = readLineBreaks(block)
  // 列表符号（-/*/数字）由解析层记进 meta，正文按列表缩进显示
  const listMarker = block.meta?.marker || '•'

  const toggleRawSpeech = () => {
    if (!onSpeakRaw) return
    if (isRawSpeaking) {
      onStopRaw?.()
      setIsRawSpeaking(false)
      setRawSentenceIndex(-1)
      return
    }
    setIsRawSpeaking(true)
    void onSpeakRaw(block.text, (sentenceIndex) => {
      setRawSentenceIndex(sentenceIndex)
    }).finally(() => {
      setIsRawSpeaking(false)
      setRawSentenceIndex(-1)
    })
  }

  const sentenceContent =
    blockSentences.length > 0 ? (
      blockSentences.map((sentence, offset) => {
        const sentenceIndex = start + offset
        const isCurrent =
          sentenceIndex === currentSentenceIndex ||
          (isRawSpeaking && offset === rawSentenceIndex)
        // 已读：播放位置之前的句子（与听书列表一致的淡化灰）
        const isRead = !isCurrent && sentenceIndex < currentSentenceIndex
        const isTranscriptRead = highlightedReadIndexes?.has(sentenceIndex) ?? false
        const isTranscriptActive = activeReadSentenceIndex === sentenceIndex
        return (
          <span
            key={sentenceIndex}
            data-sentence-index={sentenceIndex}
            role={onSeekToSentence ? 'button' : undefined}
            tabIndex={onSeekToSentence ? 0 : undefined}
            onClick={(event) => {
              if (!onSeekToSentence) return
              event.stopPropagation()
              onSeekToSentence(sentenceIndex)
            }}
            onDoubleClick={
              canPlayFromSentence
                ? (event) => {
                    event.stopPropagation()
                    onPlayFromSentence?.(sentenceIndex)
                  }
                : undefined
            }
            onKeyDown={(event) => {
              if (!onSeekToSentence) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              onSeekToSentence(sentenceIndex)
            }}
            className={cn(
              // 与听书一致的「选中框」：圆角底块 + 加粗，保留原来的被读句提示
              'rounded px-0.5 py-0.5',
              isRead && 'text-fg-subtle',
              isCurrent &&
                'bg-fg/[0.07] font-semibold text-fg',
              isTranscriptRead &&
                'underline decoration-primary/30 decoration-dotted underline-offset-4',
              isTranscriptActive && 'bg-primary/10 font-medium text-fg ring-1 ring-primary/20'
            )}
            title={
              onSeekToSentence
                ? canPlayFromSentence
                  ? '单击设定播放起点，双击从此句朗读'
                  : '点击设定播放起点'
                : undefined
            }
          >
            <MathText text={sentence} />
            {lineBreaks.has(offset) ? (
              <br />
            ) : offset < blockSentences.length - 1 ? (
              ' '
            ) : (
              ''
            )}
          </span>
        )
      })
    ) : (
      <span>{block.text}</span>
    )

  const bodyOffset = tableData?.header ? 1 : 0
  const tableContent =
    block.type === 'table' ? (
      tableData ? (
        <>
          {tableData.caption && <p className="reader-table-caption">{tableData.caption}</p>}
          <div className="-mx-1 max-w-full overflow-x-auto">
            <table className="reader-table w-full min-w-max border-collapse text-[0.85em]">
              {tableData.header && (
                <thead>
                  <tr>
                    {tableRowCells(tableData, 0).map((cell) => (
                      <th key={cell.col} colSpan={cell.colSpan} rowSpan={cell.rowSpan}>
                        {cell.text}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {tableData.rows.slice(bodyOffset).map((_, rowIndex) => (
                  <tr key={rowIndex}>
                    {tableRowCells(tableData, rowIndex + bodyOffset).map((cell) => (
                      <td key={cell.col} colSpan={cell.colSpan} rowSpan={cell.rowSpan}>
                        {cell.text}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tableData.truncated && (
            <p className="reader-table-note">
              表格过大，已截断显示（最多 {TABLE_MAX_ROWS} 行 / {TABLE_MAX_COLS} 列）
            </p>
          )}
        </>
      ) : (
        <span className="whitespace-pre-wrap break-words">{block.text}</span>
      )
    ) : null

  const rawSpeechButton =
    !block.ttsSkip && onSpeakRaw ? (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          toggleRawSpeech()
        }}
        className="icon-btn absolute right-2 top-2 h-8 w-8"
        title={isRawSpeaking ? '停止朗读本段' : '朗读本段'}
        aria-label={isRawSpeaking ? '停止朗读本段' : '朗读本段'}
      >
        {isRawSpeaking ? (
          <Square className="h-3.5 w-3.5 fill-current" />
        ) : (
          <Volume2 className="h-4 w-4" />
        )}
      </button>
    ) : null

  if (block.type === 'heading') {
    const level = Math.min(6, Math.max(1, block.level || 2))
    const HeadingTag = (`h${level}`) as unknown as ElementType
    return (
      <section
        id={`reader-block-${block.blockId}`}
        data-block-id={block.blockId}
        data-active={isActive || undefined}
        className={cn(
          'group relative scroll-mt-16 border-l-4 px-4 py-3',
          // 间距走 padding：offsetHeight 计入，虚拟列表垫片才不会算错
          isActive
            ? 'border-line-strong/70 bg-black/[0.03]'
            : 'border-transparent'
        )}
      >
        {rawSpeechButton}
        <HeadingTag
          className={cn(
            'reader-heading font-semibold text-fg',
            rawSpeechButton && 'pr-8',
            headingSizes[level]
          )}
        >
          {sentenceContent}
        </HeadingTag>
      </section>
    )
  }

  return (
    <article
      id={`reader-block-${block.blockId}`}
      data-block-id={block.blockId}
      data-active={isActive || undefined}
      data-line-breaks={
        block.type === 'paragraph' && lineBreaks.size > 0 ? 'true' : undefined
      }
      className={cn(
        'group relative scroll-mt-16 transition-colors',
        // 正文段落/列表不套卡片（书页排版），但保留左侧 active 标记条与底色
        isPlainReadingBlock ? 'border-l-2 px-2 py-1' : 'rounded-lg border px-4 py-3',
        block.type === 'paragraph' && 'reader-paragraph',
        block.type === 'list' && 'reader-list',
        isPlainReadingBlock &&
          (isActive
            ? 'border-l-line-strong/70 bg-fg/[0.03]'
            : 'border-l-transparent'),
        !isPlainReadingBlock &&
          (isActive
            ? 'border-line-strong/70 bg-black/[0.02] shadow-soft'
            : 'panel-surface border-line bg-surface/85'),
        block.type === 'quote' && 'border-l-4 border-l-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/10',
        block.type === 'code' && 'border-line-strong bg-inverse text-inverse-fg/80',
        isNote && 'bg-surface-muted text-fg-muted '
      )}
    >
      {rawSpeechButton}
      {isNote && (
        <button
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          className="flex w-full items-center gap-2 text-left text-xs font-medium text-fg-muted hover:text-primary "
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          {block.type === 'footnote' ? '脚注' : '尾注'}
        </button>
      )}

      {!collapsed && (
        <div
          className={cn(
            'text-[1em] leading-[1.9] text-fg',
            !block.ttsSkip && onSpeakRaw && 'pr-8',
            isNote && 'mt-2 text-sm leading-7 text-fg-muted',
            block.type === 'quote' && 'flex gap-3 italic text-fg',
            block.type === 'code' && 'flex gap-3 font-mono text-sm leading-6 text-fg-subtle'
          )}
        >
          {block.type === 'quote' && <Quote className="mt-1 h-4 w-4 flex-shrink-0 text-emerald-600" />}
          {block.type === 'code' && <Code2 className="mt-1 h-4 w-4 flex-shrink-0 text-cyan-400" />}
          <div className={cn('min-w-0 flex-1', block.type === 'code' && 'whitespace-pre-wrap break-words')}>
            {block.type === 'code' ? (
              block.text
            ) : block.type === 'table' ? (
              tableContent
            ) : block.type === 'list' ? (
              <>
                <span className="reader-list-marker" aria-hidden="true">
                  {listMarker}
                </span>
                {sentenceContent}
              </>
            ) : (
              sentenceContent
            )}
          </div>
        </div>
      )}
    </article>
  )
}

/** 仅当本段 active 状态/高亮句/内容变化时重渲染，避免整章每句跟着重绘 */
export default memo(ContentCard, (prev, next) => {
  if (prev.block !== next.block) return false
  if (prev.sentences !== next.sentences) return false
  if (prev.onSpeakRaw !== next.onSpeakRaw) return false
  if (prev.onStopRaw !== next.onStopRaw) return false
  if (prev.onSeekToSentence !== next.onSeekToSentence) return false
  if (prev.onPlayFromSentence !== next.onPlayFromSentence) return false
  const [start, end] = prev.block.sentenceRange
  const prevActive = prev.currentSentenceIndex >= start && prev.currentSentenceIndex < end
  const nextActive = next.currentSentenceIndex >= start && next.currentSentenceIndex < end
  if (prevActive !== nextActive) return false
  // 段内高亮句移动时需要刷新
  if (prevActive && nextActive && prev.currentSentenceIndex !== next.currentSentenceIndex) {
    return false
  }
  return true
})
