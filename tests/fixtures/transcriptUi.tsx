import React from 'react'
import { createRoot } from 'react-dom/client'
import { TranscriptMemoryPanel } from '../../src/components/reader/TranscriptMemoryPanel'
import { useRecorder } from '../../src/hooks/useRecorder'
import TranscriptPanel from '../../src/components/reader/TranscriptPanel'
import AsrSettingsPanel from '../../src/components/settings/AsrSettingsPanel'
import MemorySettingsPage from '../../src/components/settings/MemorySettingsPage'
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
      },
      memoryDreamStatus: async () => ({
        enabled: true,
        running: false,
        queueCount: 0,
        queueChars: 0,
        lastRun: null,
        nextRunAt: null,
        lastError: null
      }),
      memoryDreamRun: async () => ({ ok: true }),
      memoryDreamCancel: async () => ({ ok: true }),
      transcriptMemoryGet: async () => ({ success: true, file: file(null) }),
      onMemoryDreamChanged: () => () => undefined,
      memoryDreamSetBusy: () => undefined
    }
    root.render(<MemorySettingsPage showToast={() => undefined} />)
    await until(() => !!container.querySelector('[role="switch"]'))
    ;(container.querySelector('[role="switch"]') as HTMLButtonElement).click()
    await until(() => savedSettings.transcript.memoryEnabled)
    check('enabling memory immediately updates the reader’s settings state',
      useSettingsStore.getState().settings.transcript?.memoryEnabled === true)
    root.render(<AsrSettingsPanel showToast={() => undefined} />)
    await until(() => !!container.querySelector('select'))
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
    // PCM 采集：驱动 ScriptProcessor 的 onaudioprocess 就是"喂麦克风数据"
    let frameHandler: ((event: any) => void) | null = null
    class FakeContext {
      sampleRate = 48000
      state = 'running'
      destination = {}
      createMediaStreamSource() { return { connect: () => undefined } }
      createScriptProcessor() {
        return {
          connect: () => undefined,
          disconnect: () => undefined,
          get onaudioprocess() { return frameHandler },
          set onaudioprocess(handler: any) { frameHandler = handler }
        }
      }
      createGain() {
        return { gain: { value: 0 }, connect: () => undefined, disconnect: () => undefined }
      }
      async close() {}
    }
    ;(window as any).AudioContext = FakeContext
    const pushFrame = (level: number) => {
      const data = new Float32Array(4096).fill(level)
      frameHandler?.({ inputBuffer: { getChannelData: () => data } })
    }
    function RecordingTest() {
      current = useRecorder({ minSpeechMs: 800, onSegment: (segment) => segments.push(segment) })
      return <div>Recorder</div>
    }
    root.render(<RecordingTest />)
    await delay()
    await current!.start()
    // 一段正常语音（8 帧 ≈ 700ms）→ 静音 1.1s 收尾
    for (let index = 0; index < 8; index++) { pushFrame(0.2); await delay(90) }
    await delay(1100)
    pushFrame(0.001)
    await delay(80)
    check('PCM 采集：语音结束后输出 16k wav 段', segments.length === 1 &&
      segments[0].format === 'wav' && segments[0].blob.type === 'audio/wav' && segments[0].blob.size > 44)
    // 短语音（≈600ms，低于 800ms 但仍 ≥400ms）必须保留并标记
    for (let index = 0; index < 7; index++) { pushFrame(0.2); await delay(90) }
    await delay(1100)
    pushFrame(0.001)
    await delay(80)
    check('短语音保留并标记 shortSpeech', segments.length === 2 && segments[1].shortSpeech === true)
    // 卸载时把当前未收尾的段冲刷出来（stop 后等一帧让闭包里的 isRecording 复位）
    await current!.stop()
    await delay(60)
    await current!.start()
    for (let index = 0; index < 10; index++) { pushFrame(0.2); await delay(90) }
    root.unmount()
    await delay(100)
    check('卸载时冲刷当前段', segments.length === 3)
  } catch (error) {
    results.push({ name: 'UI harness error', passed: false, detail: String(error) })
  }
  return results
}
;(window as any).reviewDone = run()

