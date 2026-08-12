import type { AiChatMessage, AiHistoryMessage, AiToolTrace, AiTurnStep } from '../global'

function newLegacyId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

/** 旧消息没有 steps 时，用思考 + 工具 + 正文拼一条假时间线 */
export function hydrateTurnSteps(message: {
  steps?: AiTurnStep[]
  reasoning?: string
  toolTraces?: AiToolTrace[]
  content?: string
  parts?: Array<{ text: string }>
}): AiTurnStep[] {
  if (message.steps && message.steps.length > 0) {
    return message.steps.map((step) =>
      step.type === 'tool' ? { ...step, trace: { ...step.trace } } : { ...step }
    )
  }
  const steps: AiTurnStep[] = []
  if (message.reasoning?.trim()) {
    steps.push({ id: newLegacyId('legacy-rsn'), type: 'reasoning', text: message.reasoning })
  }
  for (const [index, trace] of (message.toolTraces || []).entries()) {
    steps.push({
      id: trace.id || newLegacyId(`legacy-tool-${index}`),
      type: 'tool',
      trace
    })
  }
  const text =
    message.content ??
    message.parts?.map((part) => part.text).join('') ??
    ''
  if (text) {
    steps.push({ id: newLegacyId('legacy-txt'), type: 'text', text })
  }
  return steps
}

export function textFromSteps(steps: AiTurnStep[] | undefined): string {
  if (!steps?.length) return ''
  return steps
    .filter((step): step is Extract<AiTurnStep, { type: 'text' }> => step.type === 'text')
    .map((step) => step.text)
    .join('')
}

export function applyChunkToSteps(
  steps: AiTurnStep[],
  part: { text?: string; reasoning?: string }
): AiTurnStep[] {
  const next = steps.map((step) =>
    step.type === 'tool' ? { ...step, trace: { ...step.trace } } : { ...step }
  )
  if (part.reasoning) {
    const last = next[next.length - 1]
    if (last?.type === 'reasoning') {
      next[next.length - 1] = { ...last, text: `${last.text}${part.reasoning}` }
    } else {
      next.push({ id: newLegacyId('rsn'), type: 'reasoning', text: part.reasoning })
    }
  }
  if (part.text) {
    const last = next[next.length - 1]
    if (last?.type === 'text') {
      next[next.length - 1] = { ...last, text: `${last.text}${part.text}` }
    } else {
      next.push({ id: newLegacyId('txt'), type: 'text', text: part.text })
    }
  }
  return next
}

export function applyToolTracesToSteps(
  steps: AiTurnStep[],
  traces: AiToolTrace[]
): AiTurnStep[] {
  if (!traces.length) return steps
  const next = steps.map((step) =>
    step.type === 'tool' ? { ...step, trace: { ...step.trace } } : { ...step }
  )
  for (const trace of traces) {
    const byId = trace.id
      ? next.findIndex((step) => step.type === 'tool' && (step.trace.id === trace.id || step.id === trace.id))
      : -1
    const byRunning =
      byId >= 0
        ? byId
        : next.findIndex(
            (step) =>
              step.type === 'tool' &&
              step.trace.name === trace.name &&
              step.trace.phase === 'running'
          )
    if (byRunning >= 0 && next[byRunning].type === 'tool') {
      const current = next[byRunning]
      next[byRunning] = {
        id: current.id,
        type: 'tool',
        trace: { ...trace, id: trace.id || current.trace.id || current.id }
      }
    } else {
      next.push({
        id: trace.id || newLegacyId('tool'),
        type: 'tool',
        trace
      })
    }
  }
  return next
}

export function stepsFromHistoryMessage(message: AiHistoryMessage): AiTurnStep[] {
  return hydrateTurnSteps(message)
}

export function stepsFromChatMessage(message: AiChatMessage): AiTurnStep[] {
  return hydrateTurnSteps(message)
}
