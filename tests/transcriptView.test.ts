import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BookData, TranscriptSession } from '../src/global'
import TranscriptPanel from '../src/components/reader/TranscriptPanel'
import { useTranscriptStore } from '../src/stores/transcriptStore'
import { resolveTranscriptChapter } from '../src/utils/transcriptEvidence'
import { chapterKey } from '../src/utils/bookData'

const book = {
  id: 'book-source',
  sentences: ['同一句书文', '过渡内容', '同一句书文', '末尾内容'],
  chapters: [
    { title: '重复章名', startIndex: 0, sentenceCount: 2 },
    { title: '重复章名', startIndex: 2, sentenceCount: 2 }
  ]
} as BookData

assert.equal(resolveTranscriptChapter(book, {
  bookId: book.id,
  chapterKey: chapterKey(book.chapters[1], 1)
}), 1, 'source chapter wins even with identical sentences and chapter titles')
assert.equal(resolveTranscriptChapter(book, {
  bookId: 'another-book',
  chapterKey: chapterKey(book.chapters[1], 1)
}), -1, 'never resolve a foreign source against the current book')
assert.equal(resolveTranscriptChapter(book, {
  bookId: book.id,
  chapterTitle: '重复章名'
}), -1, 'duplicate titles cannot prove a chapter location')
assert.equal(resolveTranscriptChapter({
  ...book, chapters: [{ ...book.chapters[0], customTitle: '已改名' }]
}, { bookId: book.id, chapterTitle: '已改名' }), 0)

const live = { id: 'session-live', bookId: 'book-live', segments: [] } as unknown as TranscriptSession
const historical = {
  id: 'session-old',
  bookId: book.id,
  startTime: 1,
  segments: [{
    id: 'segment-old',
    audioRef: 'audio/segment-old.webm',
    rawText: '历史口述',
    timeRange: [0, 2000],
    status: 'transcribed'
  }]
} as unknown as TranscriptSession
const state = useTranscriptStore.getState()
try {
  state.setSession(live)
  state.openViewSession(historical)
  assert.equal(useTranscriptStore.getState().getDisplayedSession()?.id, historical.id)
  assert.equal(useTranscriptStore.getState().session?.id, live.id)
  state.requestPendingEvidence({
    bookId: book.id, sessionId: historical.id, segmentId: 'segment-old'
  })
  state.setSession(null)
  assert.equal(useTranscriptStore.getState().pendingEvidence?.bookId, book.id)
  state.requestEvidenceFocus(historical.id, 'segment-old')
  const first = useTranscriptStore.getState().evidenceFocus?.requestId
  state.requestEvidenceFocus(historical.id, 'segment-old')
  assert.notEqual(useTranscriptStore.getState().evidenceFocus?.requestId, first)
  state.clearPendingEvidence()
  assert.equal(useTranscriptStore.getState().pendingEvidence, null)

  const markup = renderToStaticMarkup(React.createElement(TranscriptPanel, {
    session: historical,
    isRecording: false, isStarting: false, level: 0, elapsedMs: 0,
    deviceLabel: '', recordingError: null, onToggle: () => undefined,
    onPlaySegment: () => undefined,
    viewingHistory: true
  }))
  assert.match(markup, /回听本段/, 'saved audio must have a playback entry')
  console.log('Transcript view and evidence checks passed')
} finally {
  state.reset()
}
