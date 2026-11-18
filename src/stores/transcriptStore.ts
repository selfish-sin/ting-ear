import { create } from 'zustand'
import type { TranscriptSegment, TranscriptSession } from '../global'

interface TranscriptState {
  session: TranscriptSession | null
  /** 全局快捷键 toggle 请求计数（App 统一收键，阅读页消费） */
  toggleRequestId: number
  setSession: (session: TranscriptSession | null) => void
  setAnalysis: (session: TranscriptSession) => void
  upsertSegment: (segment: TranscriptSegment) => void
  patchSegment: (segmentId: string, patch: Partial<TranscriptSegment>) => void
  requestToggle: () => void
  reset: () => void
}

export const useTranscriptStore = create<TranscriptState>((set) => ({
  session: null,
  toggleRequestId: 0,
  setSession: (session) => set({ session }),
  setAnalysis: (session) => set({ session }),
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
  reset: () => set({ session: null })
}))
