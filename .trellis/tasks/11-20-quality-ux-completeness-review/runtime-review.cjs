// Isolated review evidence. Never reads or writes either real edition's profile.
const { app, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const workspace = path.resolve(__dirname, '../../..')
const evidence = __dirname
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tingear-quality-review-'))
const profile = path.join(root, 'profile')
const data = path.join(profile, 'dev', '听伴')
fs.mkdirSync(data, { recursive: true })
app.setPath('userData', profile)
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({
  floatingBallEnabled: false, floatingBall: { enabled: false }, autoResume: false,
  ai: { nmem: { enabled: false }, webSearch: { enabled: false }, academic: { enabled: false } }
}))
fs.writeFileSync(path.join(data, 'history.json'), '[{"id":"source-fixture"}]')
const source = path.join(root, '评审样书.txt')
fs.writeFileSync(source, '第一章 初见\n' + '这是一段用于只读质量评审的临时文本。阅读和听书应共享同一份正文。\n'.repeat(45) + '\n第二章 重逢\n' + '这是第二章，包含一段用于搜索和定位的文字。\n'.repeat(45))
const result = { root, actualData: null, checks: [], errors: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))
let started = false
let finished = false
function finish(code) {
  if (finished) return
  finished = true
  fs.writeFileSync(path.join(evidence, 'runtime-results.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  app.exit(code)
}
setTimeout(() => { result.errors.push('Runtime review timeout'); finish(1) }, 90000)
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }))
})
app.on('browser-window-created', (_, win) => {
  win.setOpacity(0)
  win.setFocusable(false)
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (_, level, message) => { if (level >= 2) result.errors.push(message.slice(0, 350)) })
  win.webContents.on('did-finish-load', async () => {
    if (started || !win.webContents.getURL().includes('renderer/index.html')) return
    started = true
    const js = code => win.webContents.executeJavaScript(code, true)
    const screenshot = async name => fs.writeFileSync(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG())
    try {
      await sleep(1000)
      for (let i = 0; i < 24; i += 1) {
        if (!await js(`document.body.innerText.includes('正在打开听伴')`)) break
        await sleep(250)
      }
      result.actualData = await js('window.api.dataDirGet()')
      if (path.resolve(result.actualData) !== path.resolve(data)) throw new Error('Unexpected profile; stopping review')
      await js(`window.__click = text => { const b=[...document.querySelectorAll('button')].find(b => b.getClientRects().length && (b.textContent.trim()===text || b.title===text || b.getAttribute('aria-label')===text)); if(!b)throw new Error('No button '+text);b.click() };
        window.__props = key => {const r=document.getElementById('root');const c=r[Object.keys(r).find(k=>k.startsWith('__reactContainer'))];const q=[c.stateNode?.current||c];while(q.length){const f=q.shift();if(f?.memoizedProps&&typeof f.memoizedProps[key]==='function')return f.memoizedProps;if(f?.child)q.push(f.child);if(f?.sibling)q.push(f.sibling)}throw new Error('No props '+key)};void 0`)
      await screenshot('shelf-empty')
      await js(`window.__click('对话')`)
      await sleep(300)
      await screenshot('global-chat')
      win.setSize(800, 600)
      await sleep(200)
      await screenshot('global-chat-800')
      win.setSize(1200, 800)
      await js(`window.__click('设置')`)
      await sleep(300)
      await js(`window.__click('清洗')`)
      await sleep(100)
      const rulesBefore = await js(`window.api.loadSettings().then(s=>s.cleanRules)`)
      const ruleBefore = await js(`document.querySelector('[role="dialog"] button[role="switch"]').getAttribute('aria-checked')`)
      await js(`(()=>{const b=document.querySelector('[role="dialog"] button[role="switch"]');if(!b)throw new Error('No rule switch'); b.click()})()`)
      await sleep(80)
      result.checks.push({cleanRuleBefore: ruleBefore, cleanRuleEdited: await js(`document.querySelector('[role="dialog"] button[role="switch"]').getAttribute('aria-checked')`)})
      await js(`window.__click('外观')`)
      await sleep(80)
      result.checks.push({cleanNavigationConfirmation: await js(`document.body.innerText.includes('放弃未保存的规则？')`)})
      await js(`window.__click('清洗')`)
      await sleep(80)
      result.checks.push({cleanRuleAfterReturn: await js(`document.querySelector('[role="dialog"] button[role="switch"]').getAttribute('aria-checked')`), persistedRulesUnchanged: JSON.stringify(rulesBefore) === JSON.stringify(await js(`window.api.loadSettings().then(s=>s.cleanRules)`))})
      await screenshot('settings-clean')
      win.setSize(800, 600)
      await sleep(150)
      await screenshot('settings-clean-800')
      win.setSize(1200, 800)
      await js(`window.__click('关闭设置');window.__click('书架')`)
      const imported = await js(`window.__props('onImportFile').onImportFile(${JSON.stringify(source)})`)
      await sleep(500)
      const shelf = await js('window.api.loadShelf()')
      result.checks.push({imported: !!imported, shelfCount: shelf.length})
      if (!shelf[0]) throw new Error('Import failed')
      await screenshot('shelf-imported')
      await js(`window.__props('onOpenBook').onOpenBook({...${JSON.stringify(shelf[0])},sentences:[],chapters:[]})`)
      await sleep(200)
      let range = await js(`document.body.innerText.includes('开始阅读')`)
      if (!range) { try { await js(`window.__click('下一页')`) } catch {} await sleep(100) }
      await js(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('全选'));if(b)b.click()})()`)
      await js(`window.__click('开始阅读')`)
      await sleep(700)
      result.checks.push({readerMounted: await js(`!!document.querySelector('[data-content-cards]')`)})
      await screenshot('reader')
      await js(`window.__click('AI 对话')`)
      await sleep(200)
      await screenshot('reader-with-chat')
      win.setSize(800, 600)
      await sleep(150)
      await screenshot('reader-with-chat-800')
      win.setSize(1200, 800)
      await js(`window.__click('听书')`)
      await sleep(300)
      result.checks.push({listeningMounted: await js(`!!document.querySelector('[data-sentence-list]')`)})
      await screenshot('listening')
      // Force a real bookmark write error, confined to this temporary profile.
      fs.mkdirSync(path.join(data, 'bookmarks.json'))
      const bookmarkReturn = await js(`window.api.saveBookmarks([{id:'review-note',bookId:${JSON.stringify(shelf[0].id)},content:'review',quote:'review',sentenceIndex:0,chapterIndex:0,createdAt:new Date().toISOString()}]).then(v=>({resolved:true,value:v??null}),e=>({resolved:false,error:String(e)}))`)
      result.checks.push({bookmarkWriteFailure: bookmarkReturn, targetIsDirectory: fs.statSync(path.join(data, 'bookmarks.json')).isDirectory()})
      // Demonstrate migration clobber using two synthetic history files only.
      fs.rmdirSync(path.join(data, 'bookmarks.json'))
      const destination = path.join(root, 'migration-target')
      fs.mkdirSync(destination)
      fs.writeFileSync(path.join(destination, 'history.json'), '[{"id":"target-existing-fixture"}]')
      const migration = await js(`window.api.dataDirMigrate(${JSON.stringify(destination)})`)
      result.checks.push({migration, targetHistoryAfter: fs.readFileSync(path.join(destination, 'history.json'), 'utf8')})
      const retained = ['transcripts/probe/session.json', 'memory/global.json', 'vectors/probe.json', 'atlas/probe.json']
      for (const relative of retained) {
        const file = path.join(data, relative)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, '{"reviewFixture":true}')
      }
      const cleared = await js(`window.api.clearCache('all')`)
      result.checks.push({clearAll:cleared, retainedAfterClearAll:retained.filter(relative => fs.existsSync(path.join(data, relative)))})
      finish(0)
    } catch (error) {
      result.errors.push(error.stack || String(error))
      await screenshot('runtime-error').catch(() => {})
      finish(1)
    }
  })
})
require(path.join(workspace, 'out/main/index.js'))
