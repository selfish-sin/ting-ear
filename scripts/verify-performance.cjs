const { app, ipcMain } = require('electron')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { createServer } = require('node:http')
const { performance } = require('node:perf_hooks')
// npm run build first; copies only library/progress into an isolated temporary profile.
// Usage: electron scripts/verify-performance.cjs <workspace> <source-data-dir> [baseline-bundle]
const workspace = process.argv[2]
const sourceData = process.argv[3]
if (!workspace || !sourceData) throw new Error('Usage: electron scripts/verify-performance.cjs <workspace> <source-data-dir> [baseline-bundle]')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tingear-performance-electron-'))
const data = path.join(root, 'profile', '听伴')
fs.mkdirSync(data, { recursive: true })
fs.cpSync(path.join(sourceData, 'library'), path.join(data, 'library'), { recursive: true, filter: source => !source.endsWith('.bak') })
fs.copyFileSync(path.join(sourceData, 'progress.json'), path.join(data, 'progress.json'))
app.setPath('userData', path.join(root, 'profile'))
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Keep hardware acceleration consistent with the regular app.
const deadline = setTimeout(() => { console.error('verification timeout', root); app.exit(1) }, 150000)
const results = { root, electron: process.versions.electron, node: process.versions.node, errors: [], metrics: [], checks: [] }
const output = path.join(root, 'results.json')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let ttsRequests = 0, ingestRequests = 0, bookSaveCount = 0
const nativeHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => nativeHandle(channel, (...args) => { if(channel === "book:save") bookSaveCount++; return handler(...args) })
const wav = Buffer.alloc(44 + 3200)
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12)
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24)
wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(3200, 40)
const sources = []
const server = createServer((req, res) => {
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    if (req.url === '/tts') { ttsRequests++; res.setHeader('Content-Type', 'audio/wav'); return res.end(wav) }
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/health') return res.end('{}')
    if (req.url.startsWith('/sources?')) return res.end(JSON.stringify({ sources, total: sources.length }))
    if (req.url.startsWith('/sources/ingest/content')) {
      ingestRequests++
      const payload = JSON.parse(Buffer.concat(chunks).toString())
      const source = { id: 'verification-source-' + ingestRequests, name: payload.name, status: 'ready' }
      sources.push(source)
      return res.end(JSON.stringify({ source_id: source.id, is_duplicate: false }))
    }
    if (req.url.startsWith('/sources/')) return res.end(JSON.stringify(sources[0] || {}))
    if (req.url.includes('chat/completions')) {
      res.setHeader('Content-Type', 'text/event-stream')
      let seq = 0
      const timer = setInterval(() => {
        for (let i = 0; i < 5 && seq < 500; i++, seq++) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '片段' + seq + '。' }, finish_reason: null }] }) + '\n\n')
        }
        if (seq === 500) { clearInterval(timer); res.write('data: [DONE]\n\n'); res.end() }
      }, 5)
      req.on('aborted', () => clearInterval(timer))
      return
    }
    res.end(JSON.stringify({ results: [], memories: [] }))
  })
})

server.listen(0, '127.0.0.1', () => {
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({
    floatingBallEnabled: false, floatingBall: { enabled: false }, ttsEngine: 'verification', defaultVolume: 0,
    ai: { nmem: { enabled: true, baseUrl }, engines: [{ id: 'verification-chat', name: '本地测试', baseUrl: baseUrl + '/v1', model: 'fixture', apiKey: 'local-fixture', temperature: 0.3, timeoutMs: 60000, fallbackModel: '' }],
      taskAssignment: { chat: 'verification-chat', aux: 'verification-chat' },
      chat: { titlePolish: false, fullTextMaxChars: 0 }, webSearch: { enabled: false }, academic: { enabled: false } }
  }))
  fs.writeFileSync(path.join(data, 'engines.json'), JSON.stringify([{ id: 'verification', name: '本地测试音频', type: 'http', enabled: true, apiUrl: baseUrl + '/tts', voices: [{ id: 'fixture', name: '测试' }] }]))
  let started = false
  app.on('browser-window-created', (_, window) => {
    // Invisible/focusless window keeps rAF active for realistic renderer readiness.
    window.setOpacity(0)
    window.setFocusable(false)
    window.webContents.setBackgroundThrottling(false)
    window.webContents.on('console-message', (_, level, message) => { if (level >= 2) results.errors.push(message.slice(0, 500)) })
    window.webContents.on('did-finish-load', async () => {
      if (started || !window.webContents.getURL().includes('renderer/index.html')) return
      started = true
      const wc = window.webContents
      const js = code => wc.executeJavaScript(code, true)
      try {
        await sleep(1500)
        const files = fs.readdirSync(path.join(data, 'library/books')).filter(f => f.endsWith('.json')).map(file => ({ file, size: fs.statSync(path.join(data, 'library/books', file)).size })).sort((a,b) => b.size - a.size)
        const biggestId = files[0].file.replace('.json', '')
        // Optional precompiled baseline, loaded only when explicitly supplied.
        if (process.argv[4]) {
        const { LibraryStorage } = require(process.argv[4])
        const baseline = new LibraryStorage(() => data)
        let timerStart = performance.now()
        const delayed = new Promise(resolve => setTimeout(() => resolve(performance.now() - timerStart), 0))
        const start = performance.now()
        const all = baseline.loadAll()
        results.metrics.push({ label: 'baseline_loadAll', durationMs: performance.now() - start, mainTimerDelayMs: await delayed, books: all.length })
        all.length = 0
        }
        await sleep(200)
        await js(`window.__perf = {longTasks: []}; new PerformanceObserver(list => window.__perf.longTasks.push(...list.getEntries().map(e => ({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:false});
          window.__findProps = key => { const root=document.getElementById('root'); const container=root[Object.keys(root).find(k=>k.startsWith('__reactContainer'))]; const start=container.stateNode?.current||container; const queue=[start]; while(queue.length){const f=queue.shift(); if(f?.memoizedProps && typeof f.memoizedProps[key]==='function') return f.memoizedProps; if(f?.child)queue.push(f.child);if(f?.sibling)queue.push(f.sibling)} throw new Error('missing React props '+key) };
          window.__clickText = text => {const button=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&(b.textContent.trim()===text||b.title===text));if(!button)throw new Error('missing button '+text);if(button.disabled)throw new Error('disabled button '+text);button.click()}; void 0;`)
        let worstDelay = 0, previous = performance.now()
        const heartbeat = setInterval(() => { const now=performance.now(); worstDelay=Math.max(worstDelay, now-previous-10); previous=now }, 10)
        const ipcMetric = await js(`(async()=>{ const t=performance.now();const b=await window.api.loadBookData(${JSON.stringify(biggestId)}); return {durationMs:performance.now()-t,sentences:b.sentences.length,chapters:b.chapters.length} })()`)
        await sleep(100)
        clearInterval(heartbeat)
        results.metrics.push({ label: 'worker_actual_IPC_largest', ...ipcMetric, mainHeartbeatMaxDelayMs: worstDelay })
        // Real App entry and RangeSelector confirmation.
        const open = await js(`(async()=>{const shelf=await window.api.loadShelf();const b=shelf.find(b=>b.id===${JSON.stringify(biggestId)});const t=performance.now();await window.__findProps('onOpenBook').onOpenBook({...b,sentences:[],chapters:[]});return performance.now()-t})()`)
        await sleep(100)
        await js(`window.__clickText('下一页')`)
        await sleep(100)
        await js(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('全选'));if(b)b.click();else [...document.querySelectorAll('input[type=checkbox]')].filter(b=>!b.checked).forEach(b=>b.click())})()`); await sleep(100)
        const activationStart = performance.now()
        await js(`window.__clickText('开始阅读')`)
        await sleep(1000)
        results.metrics.push({ label: 'actual_App_open_largest', loaderMs: open, activationObservationMs: performance.now()-activationStart,
          rendererLongTasks: await js(`window.__perf.longTasks`) })
        results.checks.push(await js(`({readerMounted:!!document.querySelector('[data-content-cards], [data-reader-ready], [data-sentence-list]'),modeButtons:[...document.querySelectorAll('[aria-label="阅读模式"] button')].map(b=>b.textContent.trim())})`))
        if (!results.checks.at(-1).readerMounted) throw new Error('reader did not mount')
        await js(`window.__clickText('书架')`); await sleep(150)
        const beforeReopen = bookSaveCount
        const reopenMetric = await js(`(async()=>{window.__perf.longTasks=[];const shelf=await window.api.loadShelf();const b=shelf.find(b=>b.id===${JSON.stringify(biggestId)});const t=performance.now();await window.__findProps('onOpenBook').onOpenBook({...b,sentences:[],chapters:[]});return {durationMs:performance.now()-t,longTasks:window.__perf.longTasks}})()`)
        await sleep(200)
        results.metrics.push({label:'actual_App_cached_reopen_largest',...reopenMetric,fullBookSaves:bookSaveCount-beforeReopen})
        // Single-book real patch/reload without serializing any body in the request.
        const editing = await js(`(async()=>{const id=${JSON.stringify(biggestId)};const r=await window.api.bookPatch(id,{kind:'chapter-titles',titles:[{index:0,title:'验证章节名'}]});const b=await window.api.loadBookData(id);return {success:r.success,chapterSaved:b.chapters[0].title==='验证章节名'}})()`)
        results.checks.push({ metadataRoundtrip: editing })
        if (!editing.success || !editing.chapterSaved) throw new Error('metadata persistence failed')
        const small = files[files.length - 1].file.replace('.json','')
        const syncing = await js(`window.api.kbSyncBooks({bookIds:[${JSON.stringify(small)}],force:true})`)
        results.checks.push({ manualSyncSuccess: syncing, ingestRequests })
        if (syncing.synced !== 1 || syncing.failed !== 0 || ingestRequests !== 1) throw new Error('single book sync failed')
        // Listening mode and actual generated WAV playback through the normal hook.
        await js(`window.__clickText('听书')`)
        await sleep(200)
        await js(`(()=>{const b=document.querySelector('button[aria-label="播放"]')||[...document.querySelectorAll('button')].find(b=>b.title?.startsWith('播放'));if(!b)throw new Error('play button absent');b.click()})()`)
        await sleep(450)
        await js(`(()=>{const b=document.querySelector('button[aria-label="暂停"]')||[...document.querySelectorAll('button')].find(b=>b.title?.startsWith('暂停'));b?.click()})()`)
        results.checks.push({ ttsRequests })
        if (!ttsRequests) throw new Error('listening did not request audio')
        // Proofread processing stays in the worker and returns a lightweight preview.
        let proofreadDelay = 0, proofreadPrevious = performance.now()
        const proofreadHeartbeat = setInterval(() => { const now=performance.now();proofreadDelay=Math.max(proofreadDelay,now-proofreadPrevious-10);proofreadPrevious=now },10)
        const proofreadMetric = await js(`(async()=>{const t=performance.now();const r=await window.api.exportProofreadPreview(${JSON.stringify(biggestId)});if(!r.success)throw new Error(r.error);return {durationMs:performance.now()-t,sentenceCount:r.sentenceCount,previewCount:r.preview.length}})()`)
        clearInterval(proofreadHeartbeat)
        results.metrics.push({label:'proofread_export_preview_largest',...proofreadMetric,mainHeartbeatMaxDelayMs:proofreadDelay})
        // Same-count proofreading fixture, saved only into this temporary library.
        const fixturePath=path.join(root,'proofread-fixture.txt')
        const originalText=Array.from({length:1000},(_,i)=>`最初原文标记第${i+1}句，包含足够多的正文内容用于验证原文回看和全局句索引。`)
        const correctedText=Array.from({length:4},(_,i)=>`校对新正文标记第${i+1}句，包含足够多的正文内容用于验证当前版本选择和阅读显示。`)
        fs.writeFileSync(fixturePath,correctedText.join('\n'))
        await js(`(async()=>{const b=await window.api.loadBookData(${JSON.stringify(small)});const r=await window.api.bookSave({...b,sentences:${JSON.stringify(originalText)},originalSentences:${JSON.stringify(originalText)},editHistory:[],chapters:[{title:'校对测试章',startIndex:0,sentenceCount:4}],sourceBoundaries:undefined,chapterMode:'original',structure:undefined,structureMeta:undefined,timeMap:undefined,currentSentenceIndex:0,currentChapterIndex:0});if(!r.success)throw new Error(r.error);const imported=await window.api.importProofread(b.id,${JSON.stringify(fixturePath)});if(!imported.success)throw new Error(imported.error);return {oldCount:imported.stats.oldCount,newCount:imported.stats.newCount}})()`)
        await js(`window.__clickText('书架')`); await sleep(150)
        await js(`(async()=>{const shelf=await window.api.loadShelf();const b=shelf.find(b=>b.id===${JSON.stringify(small)});await window.__findProps('onOpenBook').onOpenBook({...b,sentences:[],chapters:[]},{forceSelector:true})})()`)
        const selectedCurrent=await js(`!![...document.querySelectorAll('input[type=radio]')].find(input=>input.checked&&input.closest('label').textContent.includes('当前正文'))`)
        if(!selectedCurrent)throw new Error('proofread selector did not default to current text')
        await js(`window.__clickText('下一页')`);await sleep(120)
        await js(`window.__clickText('全选')`);await sleep(80)
        await js(`window.__clickText('开始阅读')`);await sleep(350)
        if(!await js(`document.body.textContent.includes('校对新正文标记')`))throw new Error('reader did not show corrected text')
        await js(`window.__findProps('onSelectVersion').onSelectVersion('__original__')`);await sleep(350)
        if(!await js(`document.body.textContent.includes('最初原文标记')`))throw new Error('original version missing')
        if((await js(`window.api.loadBookData(${JSON.stringify(small)})`)).sentences.length!==4)throw new Error('viewing original version overwrote persisted corrected text')
        await js(`window.__findProps('onReselectRange').onReselectRange()`);await sleep(160)
        await js(`window.__clickText('合并')`);await sleep(120)
        await js(`window.__clickText('全选')`);await sleep(80)
        await js(`window.__clickText('开始阅读')`);await sleep(500)
        if(!await js(`document.body.textContent.includes('最初原文标记')`))throw new Error('range reselect lost the original version')
        if((await js(`window.api.loadBookData(${JSON.stringify(small)})`)).sentences.length!==4)throw new Error('range reselect overwrote persisted corrected text')
        await js(`window.__clickText('切换版本')`);await sleep(100)
        const currentButton=await js(`!![...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith('当前正文'))`)
        if(!currentButton)throw new Error('version menu has no route back to current text')
        await js(`(()=>{[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith('当前正文')).click()})()`);await sleep(350)
        if(!await js(`document.body.textContent.includes('校对新正文标记')`))throw new Error('current version did not restore corrected text')
        // Changing chapter mode must still be a base session and retain its selected global range.
        await js(`window.__findProps('onReselectRange').onReselectRange()`);await sleep(150)
        await js(`window.__clickText('合并')`);await sleep(150)
        await js(`window.__clickText('全选')`);await sleep(80)
        await js(`window.__clickText('开始阅读')`);await sleep(450)
        await js(`window.__clickText('切换版本')`);await sleep(100)
        const baseAfterModeChange=await js(`!![...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('当前正文')&&b.getAttribute('aria-pressed')==='true')`)
        if(!baseAfterModeChange)throw new Error('chapter mode change incorrectly marks current text as a transient version')
        await js(`(()=>{[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith('当前正文')).click()})()`);await sleep(200)
        await js(`window.__clickText('听书')`);await sleep(120)
        await js(`window.__clickText('切换版本')`);await sleep(100)
        const listeningCurrentButton=await js(`!![...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith('当前正文'))`)
        if(!listeningCurrentButton)throw new Error('listening menu has no current version')
        await js(`(()=>{[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.textContent.trim().startsWith('当前正文')).click()})()`);await sleep(200)
        results.checks.push({proofreadCurrentDefault:selectedCurrent,currentReturnButton:currentButton,baseAfterModeChange,listeningCurrentButton})
        // Global chat uses actual message handlers and a local SSE provider; no paid model.
        await js(`window.__clickText('对话')`)
        await sleep(250)
        const textInput = await js(`document.querySelector('textarea')?.placeholder`)
        const chatRequest = await js(`(async()=>{const p=window.__findProps('onSend');return p.onSend('本地性能验证回答')})()`)
        for(let i=0;i<40;i++){if(await js(`document.body.textContent.includes('片段499')`))break;await sleep(250)}
        results.checks.push({ chatRequest, textInput, chatContainsLastChunk: await js(`document.body.textContent.includes('片段499')`) })
        const chatPassed = results.checks.at(-1).chatContainsLastChunk
        if(!chatPassed) results.errors.push(await js(`document.body.textContent.slice(-600)`))
        if(!chatPassed) throw new Error('local SSE answer did not reach final chunk')
        if(results.errors.length)throw new Error('renderer errors during verification: '+results.errors.join('; '))
        fs.writeFileSync(output, JSON.stringify(results, null, 2))
        console.log(JSON.stringify({ success: true, root, output, metrics: results.metrics, checks: results.checks, errors: results.errors }))
        clearTimeout(deadline)
        server.close()
        app.quit()
      } catch (error) {
        results.failure = error.stack
        fs.writeFileSync(output, JSON.stringify(results, null, 2))
        console.error(error.stack, root)
        clearTimeout(deadline); server.close(); app.exit(1)
      }
    })
  })
  require(path.join(workspace, 'out/main/index.js'))
})
