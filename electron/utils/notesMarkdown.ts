import type { Bookmark } from '../../src/global'

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 引用块：非空行加 `> `，空行保留 `>`，避免多段文本被拆成散段 */
function blockquote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

/**
 * 全库笔记 → Markdown（按书分组、书内按句序）。
 * 纯函数，不碰磁盘；调用方负责读写与保存对话框。
 */
export function buildNotesMarkdown(entries: readonly Bookmark[], now: Date = new Date()): string {
  const grouped = new Map<string, { title: string; items: Bookmark[] }>()
  for (const entry of entries) {
    const group = grouped.get(entry.bookId) ?? {
      title: entry.bookTitle?.trim() || '未知书籍',
      items: []
    }
    group.items.push(entry)
    grouped.set(entry.bookId, group)
  }

  const noteCount = entries.filter((entry) => (entry.kind ?? 'bookmark') === 'note').length
  const bookmarkCount = entries.length - noteCount
  const lines: string[] = [
    '# 听伴读书笔记',
    '',
    `> 导出时间：${formatDateTime(now)}｜共 ${entries.length} 条（笔记 ${noteCount} / 书签 ${bookmarkCount}）｜涉及 ${grouped.size} 本书`,
    ''
  ]

  if (entries.length === 0) {
    lines.push('（没有可导出的记录）', '')
    return lines.join('\n')
  }

  for (const group of grouped.values()) {
    lines.push('---', '', `## 《${group.title}》`, '')
    const items = [...group.items].sort((a, b) => a.sentenceIndex - b.sentenceIndex)
    items.forEach((item, index) => {
      const chapter = item.chapterIndex >= 0 ? `第 ${item.chapterIndex + 1} 章` : '章未定'
      const kindLabel = (item.kind ?? 'bookmark') === 'note' ? '笔记' : '书签'
      lines.push(`### ${index + 1}. ${chapter} · 第 ${item.sentenceIndex + 1} 句 · ${kindLabel}`, '')
      lines.push(blockquote(item.quote?.trim() || item.content), '')
      const note = item.note?.trim()
      if (note) {
        lines.push(`**我的批注**：${note}`, '')
      }
      if (item.createdAt) {
        lines.push(`<sub>${item.createdAt}</sub>`, '')
      }
    })
  }

  lines.push('')
  return lines.join('\n')
}
