import type { AiToolTrace, AiTurnStep } from '../../../src/global'

export function newTurnStepId(prefix = 'step'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 按发生顺序攒思考 / 工具 / 正文，供流式 UI 当时间线用 */
export class TurnTimeline {
  readonly steps: AiTurnStep[] = []

  pushReasoning(delta: string): AiTurnStep {
    const last = this.steps[this.steps.length - 1]
    if (last?.type === 'reasoning') {
      last.text += delta
      return last
    }
    const step: AiTurnStep = { id: newTurnStepId('rsn'), type: 'reasoning', text: delta }
    this.steps.push(step)
    return step
  }

  pushText(delta: string): AiTurnStep {
    const last = this.steps[this.steps.length - 1]
    if (last?.type === 'text') {
      last.text += delta
      return last
    }
    const step: AiTurnStep = { id: newTurnStepId('txt'), type: 'text', text: delta }
    this.steps.push(step)
    return step
  }

  startTool(trace: AiToolTrace): AiTurnStep {
    const id = trace.id || newTurnStepId('tool')
    const step: AiTurnStep = {
      id,
      type: 'tool',
      trace: { ...trace, id, phase: trace.phase || 'running' }
    }
    this.steps.push(step)
    return step
  }

  finishTool(id: string, trace: AiToolTrace): AiTurnStep | undefined {
    const index = this.steps.findIndex(
      (step) => step.type === 'tool' && (step.trace.id === id || step.id === id)
    )
    if (index < 0) {
      return this.startTool({ ...trace, id, phase: 'done' })
    }
    const current = this.steps[index]
    if (current.type !== 'tool') return undefined
    const next: AiTurnStep = {
      id: current.id,
      type: 'tool',
      trace: { ...trace, id: current.trace.id || id, phase: 'done' }
    }
    this.steps[index] = next
    return next
  }

  textContent(): string {
    return this.steps
      .filter((step): step is Extract<AiTurnStep, { type: 'text' }> => step.type === 'text')
      .map((step) => step.text)
      .join('')
  }

  reasoningContent(): string {
    return this.steps
      .filter((step): step is Extract<AiTurnStep, { type: 'reasoning' }> => step.type === 'reasoning')
      .map((step) => step.text)
      .join('')
  }

  snapshot(): AiTurnStep[] {
    return this.steps.map((step) =>
      step.type === 'tool' ? { ...step, trace: { ...step.trace } } : { ...step }
    )
  }
}
