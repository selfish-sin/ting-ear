/**
 * Real Electron/React lifecycle checks with isolated data and a simulated microphone.
 * Covers delayed recorder final events and memory-panel request/write races.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const testDir = mkdtempSync(join(tmpdir(), 'ting-ear-transcript-ui-'))
try {
  buildSync({
    entryPoints: [join(process.cwd(), 'tests/fixtures/transcriptUi.tsx')],
    outfile: join(testDir, 'bundle.js'),
    bundle: true,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }
  })
  writeFileSync(join(testDir, 'index.html'),
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="./bundle.js"></script>')
  writeFileSync(join(testDir, 'runner.cjs'), `
    const { app, BrowserWindow } = require('electron')
    const { writeFileSync } = require('node:fs')
    const { join } = require('node:path')
    app.setPath('userData', join(__dirname, 'user-data'))
    app.disableHardwareAcceleration()
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
      try {
        await win.loadFile(join(__dirname, 'index.html'))
        const results = await win.webContents.executeJavaScript('window.reviewDone')
        writeFileSync(join(__dirname, 'results.json'), JSON.stringify(results))
        app.exit(results.some((item) => !item.passed) ? 1 : 0)
      } catch (error) {
        console.error(error)
        app.exit(1)
      }
    })
    setTimeout(() => app.exit(2), 15000)
  `)
  const testEnv = { ...process.env }
  delete testEnv.ELECTRON_RUN_AS_NODE
  const result = spawnSync(require('electron') as string, [join(testDir, 'runner.cjs')], {
    cwd: testDir,
    env: testEnv,
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true
  })
  const checks = JSON.parse(readFileSync(join(testDir, 'results.json'), 'utf8')) as Array<{
    name: string; passed: boolean; detail?: string
  }>
  for (const check of checks) {
    console.log(`  ${check.passed ? 'ok' : 'FAIL'} ${check.name}${check.detail ? ' ' + check.detail : ''}`)
  }
  assert.equal(result.status, 0, result.error?.message || result.stderr)
  assert.equal(checks.length, 7)
  assert.ok(checks.every((check) => check.passed))
} finally {
  rmSync(testDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
}
