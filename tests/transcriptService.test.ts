/**
 * 转写会话持久化测试：原子写/.bak/音频/崩溃修复/删除。
 * Run: npx tsx tests/transcriptService.test.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TranscriptService } from '../electron/services/transcript-service'
import { EDITED_TEXT_MAX } from '../src/utils/transcriptText'
import type { TranscriptSegment } from '../src/global'

let passed = 0
let failed = 0

async function check(label: string, fn: () => boolean | Promise<boolean>): Promise<void> {
  try {
    if (await fn()) {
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

const dataDir = mkdtempSync(join(tmpdir(), 'tingear-transcript-'))
const service = new TranscriptService(() => dataDir)

function segment(id: string, text: string): TranscriptSegment {
  return {
    id,
    timeRange: [0, 1000],
    rawText: text,
    status: 'transcribed'
  }
}

async function main(): Promise<void> {
  console.log('\nTranscript service')

  const session = service.createSession('book-1', '0:0:10', 'siliconflow', {
    chapterIndex: 0,
    chapterTitle: '第一章',
    startIndex: 0,
    startTime: 1_700_000_000_000
  })

  await check('createSession writes json and initial nav log', () => {
    const file = join(dataDir, 'transcripts', 'book-1', `${session.id}.json`)
    return existsSync(file) && session.revision === 1 && session.navLog.length === 1
  })

  await check('appendSegment persists and bumps revision', async () => {
    const first = await service.appendSegment('book-1', session.id, segment('seg-1', 'hello'))
    const second = await service.appendSegment('book-1', session.id, segment('seg-2', 'world'))
    return first.revision === 2 && second.revision === 3 && second.segments.length === 2
  })

  await check('second write creates .bak', () => {
    const file = join(dataDir, 'transcripts', 'book-1', `${session.id}.json`)
    return existsSync(`${file}.bak`)
  })

  await check('updateSegment 只写 rawText/status/error，拒绝人工稿与分析字段', async () => {
    const updated = await service.updateSegment('book-1', session.id, 'seg-1', {
      rawText: 'Hello',
      status: 'transcribed',
      editedText: '偷写人工稿',
      correctedText: '偷写清洗稿'
    })
    const target = updated.segments.find((item) => item.id === 'seg-1')
    return (
      target?.rawText === 'Hello' &&
      target?.status === 'transcribed' &&
      target?.editedText === undefined &&
      target?.correctedText === undefined &&
      updated.revision === 4
    )
  })

  await check('updateSegmentText 写人工稿但不动识别稿', async () => {
    const updated = await service.updateSegmentText('book-1', session.id, 'seg-1', '人工改稿内容')
    const target = updated.segments.find((item) => item.id === 'seg-1')
    return (
      target?.editedText === '人工改稿内容' &&
      typeof target?.editedAt === 'number' &&
      target?.rawText === 'Hello' &&
      updated.revision === 5
    )
  })

  await check('updateSegmentText 空白/null 清除人工稿', async () => {
    const blank = await service.updateSegmentText('book-1', session.id, 'seg-1', '   ')
    const cleared = blank.segments.find((item) => item.id === 'seg-1')
    const refilled = await service.updateSegmentText('book-1', session.id, 'seg-1', '再改一次')
    const again = await service.updateSegmentText('book-1', session.id, 'seg-1', null)
    return (
      cleared?.editedText === undefined &&
      cleared?.editedAt === undefined &&
      refilled.segments.find((item) => item.id === 'seg-1')?.editedText === '再改一次' &&
      again.segments.find((item) => item.id === 'seg-1')?.editedText === undefined
    )
  })

  await check('updateSegmentText 超过上限直接拒绝', async () => {
    try {
      await service.updateSegmentText('book-1', session.id, 'seg-1', 'x'.repeat(EDITED_TEXT_MAX + 1))
      return false
    } catch {
      return true
    }
  })

  await check('applyAnalysis 回填分析字段但不覆盖人工稿', async () => {
    const before = await service.updateSegmentText('book-1', session.id, 'seg-1', '我的改稿')
    await service.applyAnalysis(
      'book-1',
      session.id,
      { summary: 's', findings: [], status: 'done' },
      [
        {
          id: 'seg-1',
          patch: {
            correctedText: '模型清洗稿',
            intent: 'comment',
            editedText: '模型想覆盖'
          } as Partial<TranscriptSegment>
        }
      ]
    )
    const after = before.segments.find((item) => item.id === 'seg-1')
    const saved = service.getSession('book-1', session.id)?.segments.find((item) => item.id === 'seg-1')
    return (
      after?.editedText === '我的改稿' &&
      saved?.editedText === '我的改稿' &&
      saved?.correctedText === '模型清洗稿' &&
      saved?.intent === 'comment'
    )
  })

  await check('unknown segment update throws', async () => {
    try {
      await service.updateSegment('book-1', session.id, 'missing', { rawText: 'x' })
      return false
    } catch {
      return true
    }
  })

  await check('duplicate segment append throws', async () => {
    try {
      await service.appendSegment('book-1', session.id, segment('seg-2', 'dup'))
      return false
    } catch {
      return true
    }
  })

  await check('audio save/get roundtrip', () => {
    const payload = Buffer.from([1, 2, 3, 4, 5])
    const saved = service.saveAudio('book-1', session.id, 'seg-1', payload, 'webm')
    const loaded = service.getAudio('book-1', session.id, 'seg-1')
    return saved.audioRef === 'audio/seg-1.webm' && loaded?.equals(payload) === true
  })

  await check('deleteSession removes json, bak and audio directory', () => {
    service.deleteSession('book-1', session.id)
    const base = join(dataDir, 'transcripts', 'book-1')
    return (
      !existsSync(join(base, `${session.id}.json`)) &&
      !existsSync(join(base, `${session.id}.json.bak`)) &&
      !existsSync(join(base, session.id))
    )
  })

  await check('crash recovery repairs running analysis and transcribing segments', () => {
    const broken = service.createSession('book-2', '0:0:5', 'siliconflow')
    broken.analysis = { summary: '', findings: [], status: 'running' }
    broken.segments.push({
      id: 'seg-x',
      timeRange: [0, 500],
      rawText: '',
      status: 'transcribing',
      anchor: 'pending'
    })
    const file = join(dataDir, 'transcripts', 'book-2', `${broken.id}.json`)
    writeFileSync(file, JSON.stringify(broken), 'utf-8')
    utimesSync(file, new Date(0), new Date(0))
    const repaired = service.getSession('book-2', broken.id)
    const persisted = JSON.parse(readFileSync(file, 'utf-8'))
    return (
      repaired?.analysis?.status === 'pending' &&
      repaired?.segments[0].status === 'failed' &&
      persisted.analysis.status === 'pending' &&
      repaired?.revision === 2
    )
  })

  await check('path traversal session id is rejected', () => {
    try {
      service.getSession('book-2', '../evil')
      return false
    } catch {
      return true
    }
  })

  await check('listSessions returns summaries sorted by start time', () => {
    const older = service.createSession('book-3', '0:0:5', 'siliconflow', { startTime: 1000 })
    const newer = service.createSession('book-3', '0:0:5', 'siliconflow', { startTime: 2000 })
    const list = service.listSessions('book-3')
    return list.length === 2 && list[0].id === newer.id && list[1].id === older.id
  })

  await check('finding 删除写墓碑并立即过滤，重复删除幂等', async () => {
    const target = service.createSession('book-6', '0:0:5', 'siliconflow')
    await service.applyAnalysis(
      'book-6',
      target.id,
      {
        summary: '小结',
        status: 'done',
        generatedAt: '2026-11-20T00:00:00.000Z',
        findings: [
          { id: 'f-a', text: 'A', kind: 'insight' },
          { id: 'f-b', text: 'B', kind: 'confusion' }
        ]
      },
      []
    )
    const once = await service.deleteFinding('book-6', target.id, 'f-a')
    const twice = await service.deleteFinding('book-6', target.id, 'f-a')
    return (
      once.analysis?.findings.length === 1 &&
      once.analysis?.findings[0].id === 'f-b' &&
      once.analysis?.removedFindingIds?.includes('f-a') === true &&
      twice.analysis?.removedFindingIds?.length === 1
    )
  })

  await check('关闭结果区落盘，重新打开清除标记', async () => {
    const target = service.createSession('book-7', '0:0:5', 'siliconflow')
    await service.applyAnalysis(
      'book-7',
      target.id,
      { summary: '小结', status: 'done', findings: [{ id: 'f-1', text: 'X', kind: 'insight' }] },
      []
    )
    const closed = await service.setAnalysisDismissed('book-7', target.id, true)
    const reopened = await service.setAnalysisDismissed('book-7', target.id, false)
    return (
      typeof closed.analysis?.dismissedAt === 'string' &&
      reopened.analysis?.dismissedAt === undefined &&
      reopened.analysis?.summary === '小结'
    )
  })

  await check('清空结果保留墓碑与生成时间，listSessions 标记已清空', async () => {
    const target = service.createSession('book-8', '0:0:5', 'siliconflow', { startTime: 9000 })
    await service.applyAnalysis(
      'book-8',
      target.id,
      {
        summary: '小结',
        status: 'done',
        generatedAt: '2026-11-20T00:00:00.000Z',
        findings: [{ id: 'f-1', text: 'X', kind: 'insight' }],
        removedFindingIds: ['f-gone']
      },
      []
    )
    const cleared = await service.clearAnalysis('book-8', target.id)
    const summary = service.listSessions('book-8')[0]
    return (
      cleared.analysis?.summary === '' &&
      cleared.analysis?.findings.length === 0 &&
      cleared.analysis?.removedFindingIds?.[0] === 'f-gone' &&
      cleared.analysis?.generatedAt === '2026-11-20T00:00:00.000Z' &&
      typeof cleared.analysis?.clearedAt === 'string' &&
      summary.clearedAt !== undefined &&
      summary.hasAnalysis === true &&
      summary.findingCount === 0
    )
  })

  await check('markFindingPushed 落 bookmarkId，重复调用不再写盘', async () => {
    const target = service.createSession('book-9', '0:0:5', 'siliconflow')
    await service.applyAnalysis(
      'book-9',
      target.id,
      { summary: '小结', status: 'done', findings: [{ id: 'f-1', text: 'X', kind: 'insight' }] },
      []
    )
    const pushed = await service.markFindingPushed('book-9', target.id, 'f-1', 'finding-f-1')
    const again = await service.markFindingPushed('book-9', target.id, 'f-1', 'finding-f-1')
    return (
      pushed.analysis?.findings[0].bookmarkId === 'finding-f-1' &&
      pushed.analysis?.findings[0].pushedToNote === true &&
      again.revision === pushed.revision
    )
  })

  await check('恢复被删条目清墓碑但不凭空生成', async () => {
    const target = service.createSession('book-10', '0:0:5', 'siliconflow')
    await service.applyAnalysis(
      'book-10',
      target.id,
      { summary: '小结', status: 'done', findings: [{ id: 'f-1', text: 'X', kind: 'insight' }] },
      []
    )
    await service.deleteFinding('book-10', target.id, 'f-1')
    const restored = await service.restoreRemovedFindings('book-10', target.id)
    return (
      restored.analysis?.removedFindingIds === undefined &&
      restored.analysis?.findings.length === 0
    )
  })

  await check('诊断计数只做增量累加，不覆盖历史', async () => {
    const target = service.createSession('book-11', '0:0:5', 'siliconflow')
    await service.updateDiagnostics('book-11', target.id, {
      detectedSpeechStarts: 3,
      keptSegments: 2
    })
    const second = await service.updateDiagnostics('book-11', target.id, {
      keptSegments: 1,
      uploadFailures: 1,
      voicedMsTotal: 5000
    })
    const stats = second.diagnostics
    return (
      stats?.detectedSpeechStarts === 3 &&
      stats?.keptSegments === 3 &&
      stats?.uploadFailures === 1 &&
      stats?.voicedMsTotal === 5000 &&
      Boolean(stats?.updatedAt)
    )
  })

  await check('audio retention keeps only newest N sessions and preserves text', () => {
    const older = service.createSession('book-4', '0:0:5', 'siliconflow', { startTime: 2_000_000_001_000 })
    const newer = service.createSession('book-4', '0:0:5', 'siliconflow', { startTime: 2_000_000_002_000 })
    service.saveAudio('book-4', older.id, 'seg-a', Buffer.from([1]), 'webm')
    service.saveAudio('book-4', newer.id, 'seg-b', Buffer.from([2]), 'webm')
    service.applyAudioRetention({ audioRetention: 'recent', recentSessions: 1 })
    return (
      service.getAudio('book-4', older.id, 'seg-a') === null &&
      service.getAudio('book-4', newer.id, 'seg-b') !== null &&
      service.getSession('book-4', older.id) !== null
    )
  })

  await check('audio retention none removes all audio but keeps sessions', () => {
    const session = service.createSession('book-5', '0:0:5', 'siliconflow')
    service.saveAudio('book-5', session.id, 'seg-c', Buffer.from([3]), 'webm')
    service.applyAudioRetention({ audioRetention: 'none', recentSessions: 10 })
    return service.getAudio('book-5', session.id, 'seg-c') === null && service.getSession('book-5', session.id) !== null
  })

  rmSync(dataDir, { recursive: true, force: true })

  console.log(`\nTranscript service: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exit(1)
}

void main()
