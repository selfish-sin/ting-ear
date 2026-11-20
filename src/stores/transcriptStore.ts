import { create } from 'zustand'
import type {
  TranscriptSegment,
  TranscriptSession,
  TranscriptSessionSummary
} from '../global'

interface TranscriptState {
  /** 当前活动会话：录音/实时写入的唯一目标 */
  session: TranscriptSession | null
  /** 本书录音历史摘要（回听入口） */
  sessions: TranscriptSessionSummary[]
  /** 正在回听的历史会话（只读视图，不影响 session） */
  viewSessionId: string | null
  viewSession: TranscriptSession | null
  /** 全局快捷键 toggle 请求计数（App 统一收键，阅读页消费） */
  toggleRequestId: number
  /** 麦克风是否正在采集（标题栏显示常驻「录音中」，不依赖面板是否展开） */
  recording: boolean
  setRecording: (recording: boolean) => void
  /** 记忆证据要求一次性聚焦的段（打开历史会话后滚动到该段） */
  evidenceFocus: { sessionId: string; segmentId: string; requestId: number } | null
  pendingEvidence: { bookId: string; sessionId: string; segmentId: string } | null
  requestPendingEvidence: (evidence: { bookId: string; sessionId: string; segmentId: string }) => void
  clearPendingEvidence: () => void
  getDisplayedSession: () => TranscriptSession | null
  setSession: (session: TranscriptSession | null) => void
  setAnalysis: (session: TranscriptSession) => void
  setSessions: (sessions: TranscriptSessionSummary[]) => void
  openViewSession: (session: TranscriptSession) => void
  closeViewSession: () => void
  upsertSegment: (segment: TranscriptSegment) => void
  patchSegment: (segmentId: string, patch: Partial<TranscriptSegment>) => void
  requestToggle: () => void
  requestEvidenceFocus: (sessionId: string, segmentId: string) => void
  clearEvidenceFocus: () => void
  reset: () => void
}

let evidenceRequestId = 0

export const useTranscriptStore = create<TranscriptState>((set, get) => ({
  session: null,
  sessions: [],
  viewSessionId: null,
  viewSession: null,
  toggleRequestId: 0,
  recording: false,
  setRecording: (recording) => set({ recording }),
  evidenceFocus: null,
  pendingEvidence: null,
  requestPendingEvidence: (pendingEvidence) => set({ pendingEvidence }),
  clearPendingEvidence: () => set({ pendingEvidence: null }),
  getDisplayedSession: () => get().viewSession ?? get().session,
  setSession: (session) =>
    set((state) => ({
      session,
      // 换会话时关闭回听，避免显示已不属于当前书的历史
      viewSessionId: session ? state.viewSessionId : null,
      viewSession: session ? state.viewSession : null
    })),
  setAnalysis: (session) => set({ session }),
  setSessions: (sessions) => set({ sessions }),
  openViewSession: (session) => set({ viewSessionId: session.id, viewSession: session }),
  closeViewSession: () => set({ viewSessionId: null, viewSession: null }),
  upsertSegment: (segment) =>
    set((state) => {
      if (!state.session) return state
      const segments = state.session.segments.some((item) => item.id === segment.id)
        ? state.session.segments.map((item) => (item.id === segment.id ? segment : item))
        : [...state.session.segments, segment]
      return { session: { ...state.session, segments } }
    }),
  patchSegment: (segmentId, patch) =>
    set((state) => {
      if (!state.session) return state
      return {
        session: {
          ...state.session,
          segments: state.session.segments.map((item) =>
            item.id === segmentId ? { ...item, ...patch, id: segmentId } : item
          )
        }
      }
    }),
  requestToggle: () => set((state) => ({ toggleRequestId: state.toggleRequestId + 1 })),
  requestEvidenceFocus: (sessionId, segmentId) =>
    set({ evidenceFocus: { sessionId, segmentId, requestId: ++evidenceRequestId } }),
  clearEvidenceFocus: () => set({ evidenceFocus: null }),
  reset: () =>
    set({
      session: null,
      sessions: [],
      viewSessionId: null,
      viewSession: null,
      recording: false,
      evidenceFocus: null,
      pendingEvidence: null
    })
}))
