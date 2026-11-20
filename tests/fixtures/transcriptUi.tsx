import React from 'react'
import { createRoot } from 'react-dom/client'
import { TranscriptMemoryPanel } from '../../src/components/reader/TranscriptMemoryPanel'
import { useRecorder } from '../../src/hooks/useRecorder'
import TranscriptPanel from '../../src/components/reader/TranscriptPanel'
import AsrSettingsPanel from '../../src/components/settings/AsrSettingsPanel'
import { defaultSettings, useSettingsStore } from '../../src/stores/settingsStore'

const delay = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))
const results: { name: string; passed: boolean; detail?: string }[] = []
function check(name: string, condition: unknown) { results.push({ name, passed: !!condition }) }
async function until(test: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (test()) return
    await delay()
  }
  throw new Error('UI wait timed out')
}
const container = document.getElementById('root')!
const root = createRoot(container)
let resolveOld: (value: unknown) => void
let resolveMutation: (value: unknown) => void
let updates = 0
const file = (bookId: string | null) => ({
  schemaVersion: 1, revision: 1, scope: bookId ? 'book' : 'global', bookId,
  claims: bookId ? [{
    id: 'claim-' + bookId, bookId, kind: 'stance', status: 'active', origin: 'model_inferred',
    confidence: .4, text: '当前认知-' + bookId, userEdited: false, updatedAt: '2026-11-20',
    createdAt: '2026-11-20', evidence: [], premises: []
  }] : []
})
;(window as any).api = {
  transcriptMemoryGet: async (bookId: string | null) =>
    bookId === 'A' ? new Promise((resolve) => { resolveOld = resolve }) : { success: true, file: file(bookId) },
  transcriptMemoryUpdate: async () => {
    updates++
    return new Promise((resolve) => { resolveMutation = resolve })
  }
}

const click = (label: string) => {
  const button = Array.from(container.querySelectorAll('button')).find((node) => node.textContent?.trim() === label)
  if (!button) throw new Error('Button missing ' + label)
  button.click()
  return button
}

async function run() {
  try {
    root.render(<TranscriptMemoryPanel bookId="A" />)
    await until(() => !!resolveOld)
    root.render(<TranscriptMemoryPanel bookId="B" />)
    await until(() => container.textContent?.includes('当前认知-B') === true)
    resolveOld!({ success: true, file: file('A') })
    await delay(60)
    check('late book A response cannot replace book B', container.textContent?.includes('当前认知-B') && !container.textContent?.includes('当前认知-A'))
    click('编辑')
    await delay()
    const save = click('保存')
    save.click()
    await delay()
    check('memory write cannot submit twice', updates === 1 && save.matches(':disabled'))
    resolveMutation!({ success: true, file: file('B') })
    await until(() => !container.querySelector('textarea'))
    click('删除')
    await delay()
    check('physical deletion presents the shared confirmation dialog', container.querySelector('[role="dialog"]')?.textContent?.includes('永久删除'))
    click('取消')
    await delay()
    root.render(<TranscriptPanel session={{
      id: 'old', bookId: 'B', startTime: 1, segments: [
        { id: 'one', status: 'transcribed', timeRange: [0, 1000], rawText: '旧会话录音' }
      ]
    } as any} isRecording={false} isStarting={false} level={0} elapsedMs={0} deviceLabel=""
      recordingError={null} onToggle={() => undefined} onPlaySegment={() => check('history playback button invokes its handler', true)} viewingHistory />)
    await delay()
    click('回听本段')

    let savedSettings = {
      ...defaultSettings,
      transcript: { audioRetention: 'keep', recentSessions: 10, memoryEnabled: false }
    }
    ;(window as any).api = {
      asrGetEngines: async () => [],
      asrGetActiveEngine: async () => '',
      loadSettings: async () => savedSettings,
      saveSettings: async (next: any) => {
        savedSettings = next
        return { success: true }
      }
    }
    root.render(<AsrSettingsPanel showToast={() => undefined} />)
    await until(() => !!container.querySelector('[role="switch"]'))
    ;(container.querySelector('[role="switch"]') as HTMLButtonElement).click()
    await until(() => savedSettings.transcript.memoryEnabled)
    check('enabling memory immediately updates the reader’s settings state',
      useSettingsStore.getState().settings.transcript?.memoryEnabled === true)
    const retention = container.querySelector('select')!
    retention.value = 'none'
    retention.dispatchEvent(new Event('change', { bubbles: true }))
    await until(() => savedSettings.transcript.audioRetention === 'none')
    check('changing audio retention preserves the enabled memory setting', savedSettings.transcript.memoryEnabled)

    let current: ReturnType<typeof useRecorder>
    const segments: any[] = []
    const tracks = [{ stop: () => undefined, label: 'Test' }]
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => ({ getTracks: () => tracks, getAudioTracks: () => tracks })
    } })
    class FakeContext {
      state = 'running'
      createMediaStreamSource() { return { connect: () => undefined } }
      createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(.2) } }
      async close() {}
    }
    let recorder: FakeRecorder
    let stopCallback: () => void
    class FakeRecorder {
      static isTypeSupported() { return true }
      state = 'inactive'
      mimeType = 'audio/webm'
      onstop?: () => void
      ondataavailable?: (event: { data: Blob }) => void
      constructor() { recorder = this }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        stopCallback = () => {
          this.ondataavailable?.({ data: new Blob(['audio bytes']) })
          this.onstop?.()
        }
      }
    }
    ;(window as any).AudioContext = FakeContext
    ;(window as any).MediaRecorder = FakeRecorder
    function RecordingTest() {
      current = useRecorder({ minSpeechMs: 100, onSegment: (segment) => segments.push(segment) })
      return <div>Recorder</div>
    }
    root.render(<RecordingTest />)
    await delay()
    await current!.start()
    await delay(350)
    recorder!.stop()
    let stopSettled = false
    const stopped = current!.stop().then(() => { stopSettled = true })
    await delay(50)
    check('stop waits for an inactive recorder’s pending final event', !stopSettled)
    stopCallback!()
    await stopped
    check('the pending final segment is preserved', segments.length === 1)
    await delay()
    await current!.start()
    await delay(350)
    root.unmount()
    stopCallback!()
    check('unmount retains a voiced tail before releasing the microphone', segments.length === 2)
  } catch (error) {
    results.push({ name: 'UI harness error', passed: false, detail: String(error) })
  }
  return results
}
;(window as any).reviewDone = run()

