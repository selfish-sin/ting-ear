import type { AiChatMessage, AiHistoryMessage } from '../global'
import {
  applyChunkToSteps,
  hydrateTurnSteps,
  textFromSteps
} from '../utils/aiTurnSteps'

export function newId(prefix: string): string {
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${id}`
}

export function textOf(message: AiChatMessage): string {
  return textFromSteps(message.steps) || message.parts.map((part) => part.text).join('')
}

export function toHistoryMessages(messages: AiChatMessage[]): AiHistoryMessage[] {
  return messages
    .filter((message) => message.status !== 'error' && textOf(message))
    .map((message) => ({
      id: message.id,
      role: message.role,
      content: textOf(message),
      requestId: message.requestId,
      sources: message.sources,
      webSources: message.webSources,
      webSearchUsed: message.webSearchUsed,
      toolTraces: message.toolTraces,
      steps: message.steps,
      reasoning: message.reasoning,
      retrievalStatus:
        message.retrievalStatus === 'searching' ? 'skipped' : message.retrievalStatus,
      retrievalError: message.retrievalError,
      suggestions: message.suggestions,
      versions: message.versions,
      cancelled: message.cancelled,
      askContext: message.askContext
    }))
}

export function toChatMessage(message: AiHistoryMessage): AiChatMessage | null {
  if (message.role === 'system') return null
  return {
    id: message.id || newId(message.role),
    role: message.role,
    parts: [{ type: 'text', text: message.content }],
    createdAt: new Date().toISOString(),
    status: 'complete',
    requestId: message.requestId,
    sources: message.sources,
    webSources: message.webSources,
    webSearchUsed: message.webSearchUsed,
    toolTraces: message.toolTraces,
    steps: hydrateTurnSteps(message),
    reasoning: message.reasoning,
    retrievalStatus: message.retrievalStatus,
    retrievalError: message.retrievalError,
    suggestions: message.suggestions,
    versions: message.versions,
    cancelled: message.cancelled,
    askContext: message.askContext
  }
}

export function historyLoadFailure(error: unknown): AiChatMessage {
  const detail = error instanceof Error ? error.message : String(error)
  return {
    id: newId('assistant'),
    role: 'assistant',
    parts: [{ type: 'text', text: '' }],
    createdAt: new Date().toISOString(),
    status: 'error',
    error: `对话历史加载失败，请重新打开本书重试：${detail}`
  }
}

export function updateAssistant(
  messages: AiChatMessage[],
  requestId: string,
  update: (message: AiChatMessage) => AiChatMessage
): AiChatMessage[] {
  return messages.map((message) =>
    message.role === 'assistant' && message.requestId === requestId ? update(message) : message
  )
}

export function appendChunkPart(
  messages: AiChatMessage[],
  requestId: string,
  part: { text?: string; reasoning?: string }
): AiChatMessage[] {
  const msgs = messages
  const last = msgs[msgs.length - 1]
  const apply = (m: AiChatMessage): AiChatMessage => ({
    ...m,
    parts: part.text
      ? [{ type: 'text', text: `${textOf(m)}${part.text}` }]
      : m.parts,
    reasoning: part.reasoning ? `${m.reasoning || ''}${part.reasoning}` : m.reasoning,
    steps: applyChunkToSteps(m.steps || [], part)
  })
  if (!last || last.requestId !== requestId) {
    return updateAssistant(msgs, requestId, apply)
  }
  const updated = [...msgs]
  updated[msgs.length - 1] = apply(last)
  return updated
}
