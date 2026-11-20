/**
 * 朗读记录 Markdown 导出测试。
 * Run: npx tsx tests/transcriptMarkdown.test.ts
 */
import { buildTranscriptMarkdown } from '../electron/utils/transcriptMarkdown'
import type { TranscriptSession } from '../src/global'

let passed = 0
let failed = 0

function assert(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

const session = {
  id: 's-1',
  bookId: 'b1',
  startTime: new Date('2026-11-18T10:00:00+08:00').getTime(),
  endTime: new Date('2026-11-18T10:05:30+08:00').getTime(),
  startChapterKey: '0:0:4',
  navLog: [{ chapterKey: '0:0:4', chapterIndex: 0, title: '上古天真论', startIndex: 0, ts: 0 }],
  segments: [
    {
      id: 'seg-1',
      timeRange: [0, 8000],
      chapterIndex: 0,
      chapterTitle: '上古天真论',
      rawText: '昔在黄帝生而神灵',
      correctedText: '昔在黄帝，生而神灵。',
      status: 'final',
      intent: 'reading',
      anchor: {
        sentenceIndex: 1,
        chapterIndex: 0,
        chapterKey: '0:0:4',
        quote: '昔在黄帝，生而神灵',
        content: '昔在黄帝，生而神灵。'
      }
    },
    {
      id: 'seg-2',
      timeRange: [9000, 15000],
      chapterIndex: 0,
      chapterTitle: '上古天真论',
      rawText: '这里我觉得是在讲天赋',
      status: 'corrected',
      intent: 'comment'
    }
  ],
  analysis: {
    summary: '本次关注黄帝的天赋描述。',
    findings: [
      {
        id: 'f-1',
        text: '把「生而神灵」理解为天赋',
        kind: 'insight',
        anchor: {
          sentenceIndex: 1,
          chapterIndex: 0,
          chapterKey: '0:0:4',
          quote: '昔在黄帝，生而神灵',
          content: '昔在黄帝，生而神灵。'
        },
        oralSource: {
          sessionId: 's-1',
          segmentIds: ['seg-2'],
          timeRange: [9000, 15000]
        },
        textSource: {
          bookId: 'b1',
          bookContentHash: 'hash-1',
          chapterKey: '0:0:4',
          chapterTitle: '上古天真论',
          sentenceIndex: 1,
          quote: '昔在黄帝，生而神灵'
        }
      },
      {
        id: 'f-2',
        text: '这一章的问题意识是什么',
        kind: 'question',
        oralSource: {
          sessionId: 's-1',
          segmentIds: ['seg-2'],
          timeRange: [9000, 15000]
        },
        textSource: {
          bookId: 'b1',
          bookContentHash: 'hash-1',
          chapterKey: '0:0:4',
          chapterTitle: '上古天真论'
        }
      }
    ],
    status: 'done'
  },
  engineId: 'siliconflow',
  revision: 4,
  schema: 1
} as unknown as TranscriptSession

console.log('\nTranscript markdown')

const markdown = buildTranscriptMarkdown(session, '黄帝内经', new Date('2026-11-18T12:00:00+08:00'))

assert('includes header, book, duration and segment count', () => {
  return (
    markdown.includes('# 朗读伴读记录') &&
    markdown.includes('书籍：黄帝内经') &&
    markdown.includes('时长：5 分 30 秒') &&
    markdown.includes('段数：2')
  )
})

assert('includes summary, findings and intent labels', () => {
  return (
    markdown.includes('## 本次小结') &&
    markdown.includes('本次关注黄帝的天赋描述。') &&
    markdown.includes('**洞见**') &&
    markdown.includes('［朗读］') &&
    markdown.includes('［评论］')
  )
})

assert('exports oral and text sources separately', () => {
  return (
    markdown.includes('口述出处：录音 00:09，段 seg-2') &&
    markdown.includes('书文出处：上古天真论 · 第 2 句')
  )
})

assert('degrades to chapter when sentence index is missing', () => {
  return markdown.includes('书文出处：上古天真论（未定位到具体句）')
})

assert('groups segments by chapter and uses corrected text', () => {
  return (
    markdown.includes('### 上古天真论') &&
    markdown.includes('昔在黄帝，生而神灵。') &&
    markdown.includes('`00:09`［评论］')
  )
})

assert('exports human-edited text instead of corrected/raw', () => {
  const edited = {
    ...session,
    segments: [
      {
        id: 'seg-9',
        timeRange: [0, 1000],
        rawText: '这里我觉得是在讲天赋',
        correctedText: '这里是清洗后的评论',
        editedText: '我认为这里讲的是天赋',
        status: 'corrected',
        intent: 'comment'
      }
    ]
  } as unknown as TranscriptSession
  const output = buildTranscriptMarkdown(edited, '黄帝内经')
  return output.includes('我认为这里讲的是天赋') && !output.includes('这里是清洗后的评论')
})

console.log(`\nTranscript markdown: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
