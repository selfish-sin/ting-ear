import type { TranscriptSession } from '../../src/global'
import { resolveSegmentText } from '../../src/utils/transcriptText'

const INTENT_LABEL: Record<string, string> = {
  reading: '朗读',
  comment: '评论',
  question: '提问',
  unknown: '未定'
}

const KIND_LABEL: Record<string, string> = {
  confusion: '困惑',
  insight: '洞见',
  question: '问题'
}

/** 转写台 → Markdown（纯函数，便于单测） */
export function buildTranscriptMarkdown(
  session: TranscriptSession,
  bookTitle: string,
  exportedAt: Date = new Date()
): string {
  const durationMs = Math.max(0, (session.endTime || Date.now()) - session.startTime)
  const minutes = Math.floor(durationMs / 60_000)
  const seconds = Math.floor((durationMs % 60_000) / 1000)
  const lines: string[] = [
    '# 朗读伴读记录',
    '',
    `- 书籍：${bookTitle || session.bookId}`,
    `- 时间：${formatDate(new Date(session.startTime))}`,
    `- 时长：${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`,
    `- 段数：${session.segments.length}`,
    `- 导出：${formatDate(exportedAt)}`,
    ''
  ]

  if (session.analysis?.summary) {
    lines.push('## 本次小结', '', session.analysis.summary, '')
  }

  if (session.analysis?.findings?.length) {
    lines.push('## 发现', '')
    for (const finding of session.analysis.findings) {
      const kind = KIND_LABEL[finding.kind] || finding.kind
      const quote = finding.anchor?.quote ? `（原文：「${finding.anchor.quote}」）` : ''
      lines.push(`- **${kind}** ${finding.text}${quote}`)
      if (finding.oralSource) {
        lines.push(
          `  - 口述出处：录音 ${formatClock(finding.oralSource.timeRange[0])}，段 ${finding.oralSource.segmentIds.join('、')}`
        )
      }
      const textSource = finding.textSource
      if (textSource?.sentenceIndex !== undefined) {
        lines.push(
          `  - 书文出处：${textSource.chapterTitle || textSource.chapterKey || '本书'} · 第 ${textSource.sentenceIndex + 1} 句`
        )
      } else if (textSource) {
        lines.push(
          `  - 书文出处：${textSource.chapterTitle || textSource.chapterKey || '本书'}（未定位到具体句）`
        )
      }
    }
    lines.push('')
  }

  lines.push('## 转写', '')
  let lastChapter = ''
  for (const segment of session.segments) {
    const chapter = segment.chapterTitle || '未分章'
    if (chapter !== lastChapter) {
      lines.push(`### ${chapter}`, '')
      lastChapter = chapter
    }
    const text = resolveSegmentText(segment).trim() || '（无文本）'
    const intent = INTENT_LABEL[segment.intent || 'unknown'] || ''
    const stamp = formatOffset(segment.timeRange[0])
    lines.push(`- \`${stamp}\`${intent ? `［${intent}］` : ''} ${text}`)
    if (segment.error) lines.push(`  - 转写失败：${segment.error}`)
  }
  lines.push('')

  return lines.join('\n')
}

function formatOffset(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function formatDate(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 会话内录音时钟（毫秒）→ mm:ss */
function formatClock(value: number): string {
  const total = Math.max(0, Math.floor(value / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}
