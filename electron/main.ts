import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, globalShortcut, protocol, net, powerMonitor, powerSaveBlocker } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { pathToFileURL } from 'url'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'

// 开发模式下开启远程调试，便于性能排查（生产环境无 effect）
if (is.dev) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// 开发版数据隔离：dev 模式 userData 指到独立子目录——settings.json、书库/进度、
// 日志与单实例锁全部随之分离，可与日常安装版同时双开（锁基于 userData 派生）。
// 数据桥接：npm run sync:dev-data 把日常版数据单向快照进 dev 目录。
// 注意：必须在 requestSingleInstanceLock 之前执行（锁也要用新目录派生）
if (is.dev) {
  app.setPath('userData', join(app.getPath('userData'), 'dev'))
}

// 封面自定义协议：渲染层用 ting-cover://x/{bookId} 直接读盘，避免启动时把 PNG 全转 base64 过 IPC
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ting-cover',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true
    }
  }
])

// Custom flag on the app instance to track quit intent
interface AppWithQuitFlag {
  isQuitting?: boolean
}
import { registerFileHandlers, setCustomDataDir, flushLibraryProgressOnQuit, drainBookTasksOnQuit, getDataDir, getBookTaskService, getLibraryStorage } from './ipc/fileHandlers'
import { registerTtsHandlers } from './ipc/ttsHandlers'
import { registerAsrHandlers } from './ipc/asrHandlers'
import { registerTranscriptHandlers } from './ipc/transcriptHandlers'
import { registerTranscriptMemoryHandlers } from './ipc/transcriptMemoryHandlers'
import { registerMemoryDreamHandlers } from './ipc/memoryDreamHandlers'
import type { MemoryDreamController } from './ipc/memoryDreamHandlers'
import { buildDreamQueueInput, MemoryDreamQueue } from './services/ai/memory-dream-queue'
import { MemoryDreamStore } from './services/ai/memory-dream-store'
import { MemoryDreamRunner } from './services/ai/memory-dream-runner'
import { MemoryDreamScheduler } from './services/ai/memory-dream-scheduler'
import { runDreamMaintenance } from './services/ai/memory-dream-maintenance'
import {
  MEMORY_DREAM_CHANNELS,
  normalizeDreamSettings
} from './services/ai/memory-dream-contract'
import { AsrEngineManager } from './services/asr-engines/asr-engine-manager'
import { TranscriptService } from './services/transcript-service'
import { TranscriptAnalysisService } from './services/transcript-analysis'
import { MemoryStore } from './services/ai/memory-store'
import { mergeAiSettings, resolveEngine } from './services/ai/ai-config'
import { collectStreamText } from './services/ai/llm-caller'
import { registerWindowHandlers } from './ipc/windowHandlers'
import { registerBookmarkHandlers } from './ipc/bookmarkHandlers'
import { registerLogHandlers } from './ipc/logHandlers'
import { registerHistoryHandlers } from './ipc/historyHandlers'
import { registerAiHandlers } from './ipc/aiHandlers'
import { registerAtlasHandlers } from './ipc/atlasHandlers'
import { registerKbHandlers } from './ipc/kbHandlers'
import { registerWikiHandlers } from './ipc/wikiHandlers'
import { registerFloatingBallHandlers, sendToMainWindow, showFloatingBallWindow, showMainWindow } from './ipc/floatingBallHandlers'
import { LogService } from './services/log-service'
import { SettingsService } from './services/settings-service'
import { EngineManager } from './services/tts-engines/engine-manager'
import { EdgeAdapter } from './services/tts-engines/edge-adapter'
import { registerOcrHandlers, preheatOcr } from './ipc/ocrHandlers'
import { registerCoverAiHandlers } from './ipc/coverAiHandlers'
import { registerTextCleanHandlers } from './ipc/textCleanHandlers'
import { registerSubtitleHandlers } from './ipc/subtitleHandlers'
import { SHORTCUT_ACTION_LIST, normalizeShortcuts } from '../src/shortcuts'
import { safeOpenExternal } from './utils/safeOpenExternal'
import { isBookId } from './utils/ipcValidate'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let logService: LogService | null = null
let settingsService: SettingsService | null = null
let engineManager: EngineManager | null = null
let asrEngineManager: AsrEngineManager | null = null

function createWindow(): BrowserWindow {
  const iconPath = is.dev
    ? join(__dirname, '../../icon.ico')
    : join(process.resourcesPath, 'icon.ico')

  const preferAlwaysOnTop = settingsService?.get().windowAlwaysOnTop ?? false

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    icon: iconPath,
    frame: false,
    titleBarStyle: 'hidden',
    transparent: false,
    title: is.dev ? '听伴 [DEV]' : '听伴',
    alwaysOnTop: preferAlwaysOnTop,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    logService?.info('System', '应用窗口已显示')
  })

  // Close window -> minimize to tray
  mainWindow.on('close', (event) => {
    if (mainWindow && !(app as AppWithQuitFlag).isQuitting) {
      event.preventDefault()
      // 通知渲染层先收尾录音并释放麦克风（隐藏窗口不销毁渲染进程）
      mainWindow.webContents.send('window:will-hide')
      mainWindow.hide()
      if (settingsService?.get().floatingBallEnabled && logService) {
        showFloatingBallWindow(logService)
      }
      logService?.info('UI', '窗口最小化到托盘')
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    void safeOpenExternal(details.url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL()
    if (currentUrl && url !== currentUrl) event.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

function createTray(): Tray {
  // 使用项目根目录的 icon.ico
  const iconPath = is.dev
    ? join(__dirname, '../../icon.ico')
    : join(process.resourcesPath, 'icon.ico')

  const icon = nativeImage.createFromPath(iconPath)
  if (icon.isEmpty()) {
    logService?.warn('UI', `Tray 图标加载失败（文件缺失或格式无效）：${iconPath}；托盘将使用空图标`)
  }

  tray = new Tray(icon)
  tray.setToolTip('听伴 - 智能有声读物助手')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '📖 显示主窗口',
      click: () => {
        mainWindow?.show()
        mainWindow?.focus()
      }
    },
    { type: 'separator' },
    { label: '⏯️  暂停/播放', click: () => sendToMainWindow('tray:toggle-play') },
    { label: '⏮️  上一句', click: () => sendToMainWindow('tray:prev-sentence') },
    { label: '⏭️  下一句', click: () => sendToMainWindow('tray:next-sentence') },
    { type: 'separator' },
    {
      label: '⚙️  设置',
      click: () => {
        mainWindow?.show()
        mainWindow?.webContents.send('tray:open-settings')
      }
    },
    { type: 'separator' },
    {
      label: '❌ 退出听伴',
      click: () => {
        logService?.info('System', '应用退出')
        ;(app as AppWithQuitFlag).isQuitting = true
        mainWindow?.destroy()
        app.quit()
      }
    }
  ])

  tray.setContextMenu(contextMenu)
  tray.on('double-click', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })
  tray.on('click', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  return tray
}

// 自定义全局快捷键（播放器控制），可运行时更新
const registeredShortcuts: string[] = []

function clearCustomShortcuts(): void {
  for (const acc of registeredShortcuts) {
    globalShortcut.unregister(acc)
  }
  registeredShortcuts.length = 0
}

function registerCustomShortcuts(shortcuts?: Record<string, string>): void {
  clearCustomShortcuts()
  if (!shortcuts) return
  for (const item of SHORTCUT_ACTION_LIST) {
    const accelerator = shortcuts[item.key]
    if (!accelerator) continue // 空串 = 禁用该动作
    try {
      const ok = globalShortcut.register(accelerator, () => {
        logService?.debug('Hotkey', `自定义全局快捷键触发：${item.key}`)
        sendToMainWindow('shortcut:action', item.key)
      })
      if (ok) {
        registeredShortcuts.push(accelerator)
      } else {
        logService?.warn(
          'Hotkey',
          `快捷键注册失败（已被其它程序占用）：${item.key} -> ${accelerator}；请在「设置 → 系统 → 快捷键」改成其它组合，或留空禁用`
        )
      }
    } catch {
      logService?.warn('Hotkey', `快捷键格式无效：${item.key} -> ${accelerator}`)
    }
  }
}

// 系统媒体键：复用托盘播放通道，渲染层已订阅，无需新增 IPC 契约
const registeredMediaKeys: string[] = []
function registerMediaKeys(): void {
  const bindings: Array<[string, string]> = [
    ['MediaPlayPause', 'tray:toggle-play'],
    ['MediaPreviousTrack', 'tray:prev-sentence'],
    ['MediaNextTrack', 'tray:next-sentence']
  ]
  for (const [accelerator, channel] of bindings) {
    try {
      if (globalShortcut.isRegistered(accelerator)) {
        logService?.warn('Hotkey', `媒体键已被其它模块占用：${accelerator}；跳过注册`)
        continue
      }
      const ok = globalShortcut.register(accelerator, () => {
        logService?.debug('Hotkey', `媒体键触发：${accelerator}`)
        sendToMainWindow(channel)
      })
      if (ok) {
        registeredMediaKeys.push(accelerator)
      } else {
        logService?.warn('Hotkey', `媒体键注册失败（被系统或其它程序占用）：${accelerator}`)
      }
    } catch {
      logService?.warn('Hotkey', `媒体键注册失败：${accelerator}`)
    }
  }
  logService?.info('Hotkey', `系统媒体键注册完成：${registeredMediaKeys.length}/3（播放/上一段/下一段）`)
}

// 播放期间阻止系统挂起应用（允许关屏）；重复调用幂等，所有停止路径都会释放
let playbackBlockerId: number | null = null
function setPlaybackActive(active: boolean): void {
  if (active) {
    if (playbackBlockerId === null || !powerSaveBlocker.isStarted(playbackBlockerId)) {
      playbackBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      logService?.debug('System', '播放防挂起已启动')
    }
  } else if (playbackBlockerId !== null) {
    if (powerSaveBlocker.isStarted(playbackBlockerId)) {
      powerSaveBlocker.stop(playbackBlockerId)
      logService?.debug('System', '播放防挂起已释放')
    }
    playbackBlockerId = null
  }
}

// 注册自定义播放控制全局快捷键（读取已持久化的设置）
function registerGlobalHotkeys(): void {
  registerCustomShortcuts(normalizeShortcuts(settingsService?.get().shortcuts))
  registerMediaKeys()
}

// 单实例锁：再次启动时不新开进程，而是聚焦已有窗口
const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })
}

app.whenReady().then(async () => {
  if (!gotTheLock) return
  electronApp.setAppUserModelId('com.tingear.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Initialize services（先加载 settings，再 createWindow，以便 alwaysOnTop 默认值生效）
  logService = new LogService()
  settingsService = new SettingsService()
  await settingsService.load()

  // 应用自定义数据目录（settings.json 始终在默认位置）
  const customDir = (settingsService.get() as { dataDir?: string }).dataDir
  if (customDir) {
    setCustomDataDir(customDir)
    // 日志目录随 dataDir 切换，重新加载目标目录中的日志
    logService.reloadFromDisk()
    logService.info('System', `使用自定义数据目录: ${customDir}`)
  }

  // 封面协议：ting-cover://x/{bookId} → covers/{bookId}.png（零 base64、零 IPC）
  protocol.handle('ting-cover', (request) => {
    try {
      const u = new URL(request.url)
      // pathname 形如 /{bookId} 或 /{bookId}.png
      const raw = decodeURIComponent(u.pathname.replace(/^\//, '')).replace(/\.png$/i, '')
      const bookId = raw || u.hostname
      // 防路径穿越：bookId 只允许普通字符（uuid/历史 id），不允许路径分隔符
      if (!isBookId(bookId) || bookId === 'x') {
        return new Response('missing id', { status: 400 })
      }
      const coverPath = join(getDataDir(), 'covers', `${bookId}.png`)
      if (!existsSync(coverPath)) {
        return new Response('not found', { status: 404 })
      }
      return net.fetch(pathToFileURL(coverPath).href)
    } catch {
      return new Response('error', { status: 500 })
    }
  })

  logService.info('System', `听伴 v1.0 启动 | Electron ${process.versions.electron} | Node ${process.versions.node}`)

  createWindow()
  LogService.setMainWindow(mainWindow)  // 实时推送日志到渲染进程
  createTray()

  // 退出前强制刷日志，避免批量缓冲丢失
  app.on('before-quit', () => {
    logService?.flushSync()
  })

  // Create EngineManager synchronously first so all IPC handlers can reference it,
  // then register ALL handlers before the async init — this ensures window controls
  // and other handlers are available immediately when the renderer loads.
  engineManager = new EngineManager()
  asrEngineManager = new AsrEngineManager()
  const transcriptService = new TranscriptService(getDataDir)
  const activeSettings = settingsService
  const activeLog = logService
  if (!activeSettings || !activeLog) throw new Error('设置/日志服务未初始化')
  const memoryStore = new MemoryStore(getDataDir, (level, message, context) => {
    const detail = context ? JSON.stringify(context) : undefined
    if (level === 'error') activeLog.error('Memory', message, detail)
    else if (level === 'warn') activeLog.warn('Memory', message, detail)
    else activeLog.info('Memory', message)
  })
  const dreamQueue = new MemoryDreamQueue(getDataDir, (level, message, detail) => {
    if (level === 'error') activeLog.error('MemoryDream', message, detail)
    else if (level === 'warn') activeLog.warn('MemoryDream', message, detail)
    else activeLog.info('MemoryDream', message)
  })
  registerFileHandlers(logService, settingsService, engineManager, memoryStore, dreamQueue)
  const bookTasks = getBookTaskService()
  // 转写分析与记忆整理都是长输出、可等待的任务 → 深度任务档（默认跟随小任务，见设置 → 模型）
  const callDeepText = async (
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
    signal: AbortSignal
  ): Promise<string> => {
    const config = resolveEngine(mergeAiSettings(activeSettings.get().ai), 'deep')
    // 2400→3600：max_tokens 是上限不是计费，给思考型模型留出 reasoning 余量
    return collectStreamText(config, messages, signal, { maxTokens: 3600 })
  }
  const transcriptAnalysis = new TranscriptAnalysisService({
    transcript: transcriptService,
    memoryStore,
    callText: callDeepText,
    callConsolidationText: async (messages, signal) => {
      const config = resolveEngine(mergeAiSettings(activeSettings.get().ai), 'deep')
      return collectStreamText({ ...config, fallbackModel: '' }, messages, signal, {
        maxTokens: 3600
      })
    },
    loadBook: async (bookId) => (bookTasks ? bookTasks.load(bookId) : null),
    emit: (progress) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('transcript:analysisProgress', progress)
      }
    },
    log: (level, message, detail) => {
      if (level === 'error') activeLog.error('Transcript', message, detail)
      else if (level === 'warn') activeLog.warn('Transcript', message, detail)
      else activeLog.info('Transcript', message)
    },
    isMemoryEnabled: () => activeSettings.get().transcript?.memoryEnabled === true,
    enqueueMemory: async (bookId, session) => {
      const result = await dreamQueue.enqueue(buildDreamQueueInput(bookId, session))
      if (!result.ok) throw new Error(result.error || '待整理队列写入失败')
    },
    bookExists: (bookId) => existsSync(join(getDataDir(), 'library', 'books', `${bookId}.json`)),
    emitMemoryResult: (result) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('transcript:memoryResult', result)
      }
    }
  })
  registerTranscriptMemoryHandlers(logService, memoryStore)
  const dreamStore = new MemoryDreamStore(getDataDir, (level, message, detail) => {
    if (level === 'error') activeLog.error('MemoryDream', message, detail)
    else if (level === 'warn') activeLog.warn('MemoryDream', message, detail)
    else activeLog.info('MemoryDream', message)
  })
  const dreamRunner = new MemoryDreamRunner({
    queue: dreamQueue,
    dreamStore,
    memoryStore,
    transcript: transcriptService,
    // 跨书只读书架索引（书名/章数），不把整本正文拉进主进程
    loadBookMeta: async (bookId) => {
      const entry = getLibraryStorage()?.getBookContext(bookId).entry
      if (!entry) return null
      return { title: entry.title, chapterTitles: [], chapterCount: entry.chapterCount }
    },
    consolidateSession: (bookId, session, options) =>
      transcriptAnalysis.consolidateSession(bookId, session, options),
    callText: callDeepText,
    getLimits: () => {
      const config = normalizeDreamSettings(activeSettings.get().transcript)
      return {
        minChars: config.memoryMinChars,
        minSegments: config.memoryMinSegments,
        maxSessionsPerRun: config.dreamMaxSessionsPerRun
      }
    },
    isCrossBookEnabled: () =>
      normalizeDreamSettings(activeSettings.get().transcript).dreamCrossBookEnabled,
    log: (level, message, detail) => {
      if (level === 'error') activeLog.error('MemoryDream', message, detail)
      else if (level === 'warn') activeLog.warn('MemoryDream', message, detail)
      else activeLog.info('MemoryDream', message)
    }
  })
  let rendererMemoryBusy = false
  const dreamScheduler = new MemoryDreamScheduler({
    queue: dreamQueue,
    dreamStore,
    runner: dreamRunner,
    getSettings: () => activeSettings.get(),
    isBusy: () => rendererMemoryBusy || transcriptAnalysis.isBusy(),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    uptimeSeconds: () => process.uptime(),
    runMaintenance: () =>
      runDreamMaintenance({
        getDataDir,
        memoryStore,
        log: (level, message, detail) => {
          if (level === 'error') activeLog.error('MemoryDream', message, detail)
          else if (level === 'warn') activeLog.warn('MemoryDream', message, detail)
          else activeLog.info('MemoryDream', message)
        }
      }),
    notify: () => {
      void dreamScheduler
        .getStatus()
        .then((status) => {
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send(MEMORY_DREAM_CHANNELS.changed, status)
          }
        })
        .catch((error) => {
          activeLog.warn('MemoryDream', '推送整理状态失败', String(error))
        })
    },
    log: (level, message, detail) => {
      if (level === 'error') activeLog.error('MemoryDream', message, detail)
      else if (level === 'warn') activeLog.warn('MemoryDream', message, detail)
      else activeLog.info('MemoryDream', message)
    }
  })
  const memoryDreamController: MemoryDreamController = {
    getStatus: async () => {
      const status = await dreamScheduler.getStatus()
      const storage = getLibraryStorage()
      const titleFor = (bookId: string): string => {
        try {
          return storage?.getBookContext(bookId).entry?.title || bookId
        } catch {
          return bookId
        }
      }
      const pendingItems = status.pendingItems?.map((item) => ({
        ...item,
        bookTitle: titleFor(item.bookId)
      }))
      return {
        ...status,
        pendingItems,
        memoryStats: await memoryStore.stats()
      }
    },
    runNow: () => dreamScheduler.runNow(),
    cancel: async () => dreamScheduler.cancel(),
    removeQueueItem: (bookId, sessionId, inputFingerprint) =>
      dreamQueue.remove(bookId, sessionId, inputFingerprint),
    clearQueue: () => dreamQueue.clearPending(),
    retryFailed: () => dreamQueue.retryFailed(),
    setBusy: (busy) => {
      rendererMemoryBusy = busy
    }
  }
  registerMemoryDreamHandlers(activeLog, memoryDreamController)
  const resetRendererBusy = (): void => {
    rendererMemoryBusy = false
  }
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.on('destroyed', resetRendererBusy)
  }
  app.on('web-contents-created', (_event, contents) => {
    contents.on('destroyed', resetRendererBusy)
  })
  dreamScheduler.start()
  app.on('before-quit', () => dreamScheduler.stop())
  registerTtsHandlers(logService, engineManager)
  registerAsrHandlers(logService, asrEngineManager)
  registerTranscriptHandlers(
    logService,
    transcriptService,
    transcriptAnalysis,
    () => activeSettings.get().transcript
  )
  registerWindowHandlers(logService, mainWindow)
  registerBookmarkHandlers(logService)
  registerLogHandlers(logService)
  registerHistoryHandlers(logService)
  registerAiHandlers(settingsService, logService)
  registerAtlasHandlers({ getDataDir, settingsService, logService })
  registerKbHandlers(settingsService, logService)
  registerWikiHandlers(settingsService, logService)
  registerFloatingBallHandlers(logService)
  registerOcrHandlers(logService)
  registerCoverAiHandlers(settingsService, logService)
  registerTextCleanHandlers(settingsService, logService)
  registerSubtitleHandlers(logService)

  // NOW initialize the TTS engine — 不阻塞启动，后台并行初始化
  const settings = settingsService.get()
  void engineManager!.init()
    .then(() => {
      console.info('[Main] EngineManager initialized successfully')
      // 旧版内置千问凭据 → 迁移为普通自定义引擎（需在 setActiveEngine 前完成）
      engineManager!.migrateLegacyQwen(settingsService!.getLegacyQwen(), settings.ttsEngine)
      engineManager!.setActiveEngine(settings.ttsEngine || 'edge')
      // 缓存清理延后到空闲，避免启动时扫盘抢 I/O
      setTimeout(() => {
        try {
          EdgeAdapter.cleanupCache()
        } catch {
          /* ignore */
        }
      }, 15000)
    })
    .catch((e) => {
      console.error('[Main] EngineManager init failed:', e)
      logService!.error('System', `TTS 引擎初始化失败: ${e instanceof Error ? e.message : String(e)}`)
    })
  // 活动引擎以用户设置为准（默认 'edge' 免费可用；用户在设置里可改）
  // engineManager.setActiveEngine 已移到 init 回调中

  // OCR 预热延后：Python 冷启动很重，用户截图前再热也能接受
  setTimeout(() => {
    if (logService) preheatOcr(logService)
  }, 8000)

  // 运行时更新自定义全局快捷键（来自设置页）
  ipcMain.on('shortcuts:update', (_event, shortcuts: Record<string, string>) => {
    registerCustomShortcuts(shortcuts)
  })

  // 播放状态同步：渲染层 playState 变化时驱动防挂起
  ipcMain.on('playback:active', (_event, active: unknown) => {
    setPlaybackActive(active === true)
  })

  // Register global hotkeys
  registerGlobalHotkeys()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  // Keep running in tray; uncomment to quit:
  // if (process.platform !== 'darwin') app.quit()
})

let bookTasksDrained = false
let bookTasksDraining = false
app.on('before-quit', (event) => {
  ;(app as AppWithQuitFlag).isQuitting = true
  if (bookTasksDrained) return
  event.preventDefault()
  if (bookTasksDraining) return
  bookTasksDraining = true
  void drainBookTasksOnQuit().catch(error => {
    logService?.error('Storage', `退出前书籍任务失败：${String(error)}`)
  }).finally(() => {
    bookTasksDrained = true
    app.quit()
  })
})

app.on('will-quit', () => {
  try { flushLibraryProgressOnQuit() } catch (error) {
    logService?.error('Storage', `退出时阅读进度保存失败：${String(error)}`)
  }
  globalShortcut.unregisterAll()
  setPlaybackActive(false)
  // 兜底强退：后台服务（TTS/OCR/嵌入模型等）挂起时 app.quit() 可能永远不完成，
  // 进程不退出 → 单实例锁不释放 → 下次启动静默失败。3 秒后强制退出。
  setTimeout(() => process.exit(0), 3000)
})

process.on('uncaughtException', (error) => {
  logService?.error('System', `未捕获异常: ${error.message}`, error.stack)
})
