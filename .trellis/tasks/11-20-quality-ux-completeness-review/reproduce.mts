// Read-only review probes: synthetic data, temporary directories, no real service calls.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useBookmarkStore } from '../../../src/stores/bookmarkStore'
import { useSettingsStore, defaultSettings } from '../../../src/stores/settingsStore'
import { useBookStore } from '../../../src/stores/bookStore'
import { WikiExportService } from '../../../electron/services/wiki/wiki-export-service'
import { WikiSyncStore } from '../../../electron/services/wiki/wiki-sync-store'
import { normalizeWikiSettings } from '../../../src/wikiSettings'
import { buildPromptMessages } from '../../../electron/services/ai/chat-prompt'
import { mergeAiSettings } from '../../../src/aiSettings'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import KnowledgeBaseButton from '../../../src/components/ai/KnowledgeBaseButton'

const results: Record<string, unknown> = {}
const oldWindow = (globalThis as any).window
;(globalThis as any).window = { api: {
  saveBookmarks: async () => undefined,
  saveSettings: async () => ({ success: false, error: 'synthetic disk failure' })
} }
const note = { bookId: 'probe-book', bookTitle: '评审', sentenceIndex: 0, chapterIndex: 0, content: '原文', quote: '片段' }
useBookmarkStore.setState({ bookmarks: [] })
await useBookmarkStore.getState().addNote(note)
const toggle = await useBookmarkStore.getState().toggleBookmark({ ...note, quote: undefined })
results.noteBookmarkCollision = { toggleResult: toggle, remainingNotes: useBookmarkStore.getState().bookmarks.length }
await useSettingsStore.getState().saveSettings()
results.settingsFailedResultIgnored = true

useBookStore.setState({ currentBook: { id: 'probe-book', title: '评审', sentences: ['原文'], chapters: [] } as any })
useSettingsStore.setState({ settings: { ...defaultSettings, ai: { ...defaultSettings.ai!, embedding: { ...defaultSettings.ai!.embedding, local: true, modelPath: 'C:/synthetic/model.gguf', model: 'bge-m3', baseUrl: '' } } } })
// React server rendering reads Zustand's initial snapshot, rather than its live snapshot.
Object.assign(useBookStore.getInitialState(), useBookStore.getState())
Object.assign(useSettingsStore.getInitialState(), useSettingsStore.getState())
const ButtonComponent = (KnowledgeBaseButton as any).default ?? KnowledgeBaseButton
;(globalThis as any).React = { createElement }
results.localEmbeddingButtonDisabled = /\sdisabled=""/.test(renderToStaticMarkup(createElement(ButtonComponent)))

const ai = mergeAiSettings()
const prompt = buildPromptMessages(ai, { bookId: 'probe-book', bookTitle: '评审', messages: Array.from({length: 10}, (_,i) => ({ role: i % 2 ? 'assistant' : 'user', content: '字'.repeat(10000) })) } as any)
results.promptChars = prompt.reduce((n, m) => n + m.content.length, 0)

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tingear-review-probes-'))
const project = path.join(root, 'project')
const data = path.join(root, 'data')
fs.mkdirSync(path.join(project, 'raw'), { recursive: true })
fs.mkdirSync(data)
const book = { id:'probe-book', title:'评审样书', author:'', sentences:['评审正文。'], chapters:[{title:'第一章',startIndex:0,sentenceCount:1}] } as any
const settings = normalizeWikiSettings({ enabled:true, projectRoot:project, apiBase:'http://127.0.0.1:1' })
const store = new WikiSyncStore(() => data, () => {})
const service = new WikiExportService({ getSettings:()=>settings, loadBook:async()=>book, syncStore:store, emit:()=>{}, log:()=>{}, appVersion:'review' })
try {
  await service.exportBook({bookId:book.id})
  const preview = await service.preview(book.id)
  if (preview.ok && preview.filePaths?.[0]) {
    fs.unlinkSync(path.resolve(project, preview.filePaths[0]))
    const afterDelete = await service.preview(book.id)
    const retry = await service.exportBook({bookId:book.id})
    results.wikiMissingExport = { previewAlreadyExported:afterDelete.ok ? afterDelete.alreadyExported:null, retry, fileExists:fs.existsSync(path.resolve(project,preview.filePaths[0])) }
  }
  const original = store.update.bind(store)
  store.update = async () => { throw new Error('synthetic sync write failure') }
  let rejected = false
  try { await service.exportBook({bookId:book.id,force:true}) } catch { rejected = true }
  store.update = original
  results.wikiRetryAfterLedgerFailure = { firstRejected:rejected, second:await service.exportBook({bookId:book.id,force:true}) }
} finally {
  // Keep artifacts in the task; only remove the explicitly created temporary tree.
  if (root.startsWith(path.join(os.tmpdir(),'tingear-review-probes-'))) fs.rmSync(root,{recursive:true,force:true})
  ;(globalThis as any).window = oldWindow
}
fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'probe-results.json'), JSON.stringify(results,null,2))
console.log(JSON.stringify(results,null,2))
