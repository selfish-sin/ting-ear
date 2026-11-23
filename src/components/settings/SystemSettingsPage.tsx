import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Ban,
  Check,
  Database,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2
} from 'lucide-react'
import { useSettingsStore } from '../../stores/settingsStore'
import { useBookStore } from '../../stores/bookStore'
import { useHistoryStore } from '../../stores/historyStore'
import { useLogStore } from '../../stores/logStore'
import { useBookmarkStore } from '../../stores/bookmarkStore'
import { useOutlineBatchStore } from '../../stores/outlineBatchStore'
import { generateCoverDataUrl, computeCoverHash, setStoredCoverHash } from '../../utils/coverGenerator'
import { shouldAutoManageCover } from '../../utils/coverSource'
import { runAiCoverForBook } from '../../utils/aiCoverRun'
import { describeCoverReadiness } from '../../coverProviders'
import { resolveCoverEngine } from '../../aiSettings'
import {
  SHORTCUT_ACTION_LIST,
  keyToAccelerator,
  acceleratorToKeys,
  acceleratorPreview,
  isModifierKey,
  requiresModifier
} from '../../shortcuts'
import type { ShortcutAction } from '../../global'
import {
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  settingsBtnClass
} from './primitives'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import type { SettingsToast } from './types'

interface Props {
  showToast: SettingsToast
}

export default function SystemSettingsPage({ showToast }: Props) {
  const { settings, setShortcuts } = useSettingsStore()

  const [dataDir, setDataDir] = useState('')
  const [defaultDataDir, setDefaultDataDir] = useState('')
  const nextDataDir = settings.dataDir || defaultDataDir
  const [editingDir, setEditingDir] = useState(false)
  const [dirInput, setDirInput] = useState('')
  const [dirValid, setDirValid] = useState<null | { valid: boolean; error?: string; path?: string }>(null)
  const [dirValidating, setDirValidating] = useState(false)
  const dirValidateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dirValidateSeqRef = useRef<number>(0)
  const [migrating, setMigrating] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [dirHistory, setDirHistory] = useState<string[]>([])

  const [capturingKey, setCapturingKey] = useState<ShortcutAction | null>(null)
  const [previewAcc, setPreviewAcc] = useState('')

  const outlineBatch = useOutlineBatchStore()
  const [outlineForce, setOutlineForce] = useState(false)

  const [coverRegen, setCoverRegen] = useState<{ running: boolean; done: number; total: number }>({
    running: false,
    done: 0,
    total: 0
  })

  /** AI 封面批量：串行、逐本计数，跳过用户上传与已 AI 生成的封面 */
  const [aiCoverBatch, setAiCoverBatch] = useState<{
    running: boolean
    done: number
    total: number
    failed: number
    skipped: number
  }>({ running: false, done: 0, total: 0, failed: 0, skipped: 0 })

  /** 数据目录迁移确认：待迁移目标路径；null=未打开 */
  const [dirMigrateTarget, setDirMigrateTarget] = useState<string | null>(null)
  /** 设置导入确认 */
  const [importConfirmOpen, setImportConfirmOpen] = useState(false)
  /** 清除数据确认：books/history/audio/logs/all；null=未打开 */
  const [clearConfirmKind, setClearConfirmKind] = useState<'books' | 'history' | 'audio' | 'logs' | 'all' | null>(null)

  useEffect(() => {
    Promise.all([window.api?.dataDirGet(), window.api?.dataDirGetDefault()]).then(([current, def]) => {
      if (current) setDataDir(current)
      if (def) setDefaultDataDir(def)
    })
    setDirHistory(settings.dataDirHistory || [])
  }, [settings.dataDirHistory])

  useEffect(() => {
    if (!capturingKey) return
    window.api?.applyShortcuts({})
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setCapturingKey(null)
        setPreviewAcc('')
        return
      }
      if (isModifierKey(e.key)) {
        setPreviewAcc(acceleratorPreview(e))
        return
      }
      const acc = keyToAccelerator(e)
      if (!acc) return
      if (!requiresModifier(acc)) {
        showToast('warning', '快捷键需包含 Ctrl / Alt / Shift 等修饰键')
        return
      }
      setShortcuts({ ...(useSettingsStore.getState().settings.shortcuts || {}), [capturingKey]: acc })
      setPreviewAcc('')
      setCapturingKey(null)
      showToast('success', `已设置：${acc}`)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.api?.applyShortcuts((useSettingsStore.getState().settings.shortcuts || {}) as Record<string, string>)
    }
  }, [capturingKey, setShortcuts, showToast])

  const handleOpenDir = async (path?: string) => {
    const result = await window.api?.dataDirOpen(path)
    if (!result?.success) showToast('error', result?.error || '无法打开文件夹')
  }

  const validateDir = async (path: string) => {
    if (!path.trim()) {
      setDirValid(null)
      return
    }
    const seq = ++dirValidateSeqRef.current
    setDirValidating(true)
    try {
      const result = await window.api?.dataDirValidate(path)
      if (seq !== dirValidateSeqRef.current) return
      setDirValid(result || null)
    } catch {
      if (seq !== dirValidateSeqRef.current) return
      setDirValid({ valid: false, error: '验证失败', path })
    } finally {
      if (seq === dirValidateSeqRef.current) setDirValidating(false)
    }
  }

  const handleSelectDir = async () => {
    const result = await window.api?.dataDirSelect()
    if (result?.success && result.path) {
      setDirInput(result.path)
      validateDir(result.path)
    }
  }

  const handleDirInputChange = (value: string) => {
    setDirInput(value)
    setDirValid(null)
    if (dirValidateTimerRef.current) clearTimeout(dirValidateTimerRef.current)
    dirValidateTimerRef.current = setTimeout(() => validateDir(value), 400)
  }

  const handleSaveDir = async () => {
    if (!dirValid?.valid) {
      showToast('error', '路径无效，无法保存')
      return
    }
    const newPath = dirValid.path || dirInput
    if (newPath === nextDataDir) {
      showToast('info', '路径未变化')
      setEditingDir(false)
      return
    }
    setDirMigrateTarget(newPath)
  }

  /** 保存下次启动目标；当前实际根继续由主进程提供。 */
  const finishSaveDir = useCallback(
    async (newPath: string) => {
      const oldPath = dataDir
      const history = [...(settings.dataDirHistory || []), oldPath].filter(Boolean)
      try {
        const result = await window.api?.saveSettings({ ...useSettingsStore.getState().settings, dataDir: newPath, dataDirHistory: history })
        if (!result?.success) {
          showToast('error', result?.error || '数据目录设置保存失败')
          return
        }
      } catch (error) {
        showToast('error', `数据目录设置保存失败：${String(error)}`)
        return
      }
      useSettingsStore.setState(state => ({ settings: { ...state.settings, dataDir: newPath, dataDirHistory: history } }))
      setDirHistory(history)
      setEditingDir(false)
      setDirInput('')
      setDirValid(null)
      showToast('success', '已保存下次启动目录，当前会话仍使用原目录')
    },
    [dataDir, settings.dataDirHistory, showToast]
  )

  const handleDirMigrateConfirmed = async () => {
    if (!dirMigrateTarget) return
    const newPath = dirMigrateTarget
    setDirMigrateTarget(null)
    setMigrating(true)
    try {
      const result = await window.api?.dataDirMigrate(newPath)
      if (!result?.success) {
        const conflictHint = result?.conflicts?.length
          ? `（共 ${result.conflicts.length} 项冲突，请选择空文件夹或先手动整理目标目录）`
          : ''
        showToast('error', `${result?.error || '数据迁移失败'}${conflictHint}`)
        setMigrating(false)
        return
      }
      showToast('success', result.migrated ? '数据迁移完成' : '无需迁移')
    } catch (e) {
      showToast('error', `迁移失败: ${String(e)}`)
      setMigrating(false)
      return
    }
    setMigrating(false)
    await finishSaveDir(newPath)
  }

  const handleDirSwitchOnly = () => {
    if (!dirMigrateTarget) return
    const newPath = dirMigrateTarget
    setDirMigrateTarget(null)
    void finishSaveDir(newPath)
  }

  const dangerBtn =
    'rounded-lg border border-line px-3 py-1.5 text-xs text-fg-muted hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20'

  const handleImportConfirmed = async () => {
    setImportConfirmOpen(false)
    const result = await window.api?.importSettings()
    if (result?.success) {
      await useSettingsStore.getState().loadSettings()
      showToast('success', '设置已导入，部分项可能需重启生效')
    } else if (result?.error && result.error !== '已取消') showToast('error', result.error)
  }

  const handleClearConfirmed = async () => {
    const kind = clearConfirmKind
    setClearConfirmKind(null)
    /** 清除类操作：失败必须如实报错，不能照旧提示「已清除」 */
    const clearAndReport = async (type: string): Promise<boolean> => {
      const result = await window.api?.clearCache(type)
      if (!result?.success) {
        const failed = result?.failed?.map((f) => f.path).slice(0, 3).join('、')
        showToast('error', `清除失败：${result?.error || failed || '未知错误'}`)
        return false
      }
      return true
    }
    if (kind === 'books') {
      if (!(await clearAndReport('books'))) return
      useBookStore.getState().loadBooks()
      showToast('success', '书架数据已清除并刷新')
      return
    }
    if (kind === 'history') {
      if (!(await clearAndReport('history'))) return
      useHistoryStore.getState().loadHistory()
      showToast('success', '收听历史已清除并刷新')
      return
    }
    if (kind === 'audio') {
      if (!(await clearAndReport('audio'))) return
      showToast('success', '语音缓存已清除')
      return
    }
    if (kind === 'logs') {
      if (!(await clearAndReport('logs'))) return
      showToast('success', '日志已清除')
      return
    }
    if (kind === 'all') {
      const bookStore = useBookStore.getState()
      bookStore.setCurrentBook(null)
      bookStore.setBooks([])
      await window.api?.saveProgress([])
      const result = await window.api?.clearCache('all')
      if (!result?.success) {
        showToast('error', `部分内容未能删除：${result?.error || '未知错误'}`)
        return
      }
      useBookmarkStore.setState({ bookmarks: [] })
      useHistoryStore.getState().loadHistory()
      useLogStore.getState().loadLogs()
      const count = result.removed?.length ?? 0
      showToast(
        'success',
        `已删除 ${count} 项：书库、历史、笔记、对话、大纲、向量库、转写与记忆（设置与背景图保留）`
      )
    }
  }

  const clearConfirmMeta: Record<
    NonNullable<typeof clearConfirmKind>,
    { title: string; description: string; confirmLabel: string }
  > = {
    books: {
      title: '清除书架数据',
      description: '书架、封面、编辑记录将一并清除，此操作不可撤销。',
      confirmLabel: '清除'
    },
    history: {
      title: '清除收听历史',
      description: '收听历史将全部清除，此操作不可撤销。',
      confirmLabel: '清除'
    },
    audio: {
      title: '清除语音缓存',
      description: '各朗读引擎已合成的音频缓存将全部清除，可随时重新合成。',
      confirmLabel: '清除'
    },
    logs: {
      title: '清除日志',
      description: '日志将全部清除，此操作不可撤销。',
      confirmLabel: '清除'
    },
    all: {
      title: '删除全部书籍与数据',
      description:
        '书架、封面、阅读进度、收听历史、笔记与书签、AI 对话、大纲、向量库、知识图谱、转写录音、记忆与音频缓存都会删除，不可撤销。自定义背景图与朗读/清洗等设置保留；Wiki 项目里的外部文件不会被删除。',
      confirmLabel: '删除全部'
    }
  }

  return (
    <div>
      <SettingsPageHeader title="系统" description="快捷键、数据目录和维护任务。危险操作在最下面。" />

      <SettingsSection id="shortcuts" title="快捷键" description="单击设置 · 双击清除 · Esc 取消" bare>
        <div className="overflow-hidden rounded-xl border border-line/80">
          {SHORTCUT_ACTION_LIST.map((item) => {
            const current = settings.shortcuts?.[item.key] || ''
            const isCapturing = capturingKey === item.key
            return (
              <div
                key={item.key}
                className="flex items-center justify-between gap-4 border-b border-line px-3.5 py-2.5 last:border-b-0 "
              >
                <div className="min-w-0">
                  <div className="text-sm text-fg">{item.label}</div>
                  <div className="truncate text-[11px] text-fg-subtle">{item.description}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isCapturing) {
                        setCapturingKey(null)
                        setPreviewAcc('')
                      } else {
                        setPreviewAcc('')
                        setCapturingKey(item.key)
                      }
                    }}
                    onDoubleClick={() => {
                      if (isCapturing || !current) return
                      setShortcuts({ ...(settings.shortcuts || {}), [item.key]: '' })
                      showToast('info', `已清除「${item.label}」`)
                    }}
                    title={isCapturing ? '再次点击取消' : current ? '单击重新设置 · 双击清除' : '单击设置快捷键'}
                    className={`flex h-8 min-w-[110px] items-center justify-center gap-1 rounded-lg border px-2.5 transition-all ${
                      isCapturing
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-line hover:border-primary/40 '
                    }`}
                  >
                    {isCapturing ? (
                      previewAcc ? (
                        <span className="flex items-center gap-0.5">
                          {acceleratorToKeys(previewAcc).map((k, i) => (
                            <kbd
                              key={i}
                              className="inline-flex h-5 min-w-[20px] items-center justify-center rounded border border-primary/30 bg-primary/15 px-1 text-[11px] font-medium text-primary"
                            >
                              {k}
                            </kbd>
                          ))}
                          <span className="ml-0.5 text-[10px] text-primary/70">…</span>
                        </span>
                      ) : (
                        <span className="text-xs text-primary">按下快捷键…</span>
                      )
                    ) : current ? (
                      acceleratorToKeys(current).map((k, i) => (
                        <kbd
                          key={i}
                          className="inline-flex h-5 min-w-[20px] items-center justify-center rounded border border-line bg-surface-muted px-1 text-[11px] font-medium text-fg"
                        >
                          {k}
                        </kbd>
                      ))
                    ) : (
                      <span className="text-xs text-fg-subtle">未设置</span>
                    )}
                  </button>
                  {current && !isCapturing && (
                    <button
                      type="button"
                      onClick={() => setShortcuts({ ...(settings.shortcuts || {}), [item.key]: '' })}
                      className="rounded p-1 text-fg-subtle hover:text-red-500"
                      title="清除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            onClick={() => {
              setShortcuts({})
              showToast('success', '已恢复默认快捷键')
            }}
            className={`${settingsBtnClass} border border-line text-fg-muted `}
          >
            恢复默认
          </button>
        </div>
      </SettingsSection>

      <SettingsSection id="datadir" title="数据目录" bare>
        <div className="rounded-xl border border-line/80 bg-surface/40 p-3">
          {!editingDir ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs">
                <Database className="h-4 w-4 shrink-0 text-fg-subtle" />
                <span className="shrink-0 text-fg-subtle">当前使用</span>
                <code
                  className="flex-1 cursor-pointer truncate rounded bg-surface-muted px-2 py-1.5 text-fg-muted hover:bg-line"
                  title={dataDir || '加载中...'}
                  onClick={() => handleOpenDir(dataDir)}
                >
                  {dataDir || '%APPDATA%/听伴/'}
                </code>
                <button
                  type="button"
                  onClick={() => handleOpenDir(dataDir)}
                  className="rounded p-1.5 text-fg-subtle hover:bg-surface-muted hover:text-primary dark:hover:bg-surface-raised"
                  title="在文件管理器中打开"
                >
                  <FolderOpen className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingDir(true)
                    setDirInput(nextDataDir || dataDir)
                    setDirValid(null)
                  }}
                  className="rounded px-2 py-1 text-xs text-primary hover:bg-primary/10"
                >
                  更改
                </button>
              </div>
              {nextDataDir && dataDir && nextDataDir !== dataDir && (
                <p className="break-all text-xs text-primary">下次启动使用：{nextDataDir}</p>
              )}
              {dirHistory.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    className="text-[11px] text-fg-subtle hover:text-fg-muted dark:hover:text-fg-subtle"
                  >
                    历史路径 ({dirHistory.length})
                  </button>
                  {showHistory && (
                    <div className="mt-1 space-y-1">
                      {dirHistory.map((p, i) => (
                        <div
                          key={i}
                          className="flex items-center gap-2 rounded bg-surface-muted px-2 py-1 text-[11px]"
                        >
                          <code className="flex-1 truncate text-fg-muted">{p}</code>
                          <button
                            type="button"
                            onClick={() => {
                              setDirInput(p)
                              setEditingDir(true)
                              validateDir(p)
                            }}
                            className="shrink-0 text-primary hover:underline"
                            title="恢复到此路径"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={dirInput}
                  onChange={(e) => handleDirInputChange(e.target.value)}
                  placeholder="输入或选择文件夹路径..."
                  className="flex-1 rounded-lg border border-line bg-surface-muted px-2 py-1.5 font-mono text-xs text-fg focus:outline-none focus:ring-2 focus:ring-primary/30 "
                />
                <button
                  type="button"
                  onClick={() => void handleSelectDir()}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs text-fg-muted hover:bg-surface-muted  dark:hover:bg-surface-raised"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览
                </button>
              </div>
              {dirValidating && (
                <div className="flex items-center gap-1 text-[11px] text-fg-subtle">
                  <span className="animate-pulse">●</span> 验证中...
                </div>
              )}
              {dirValid && !dirValidating && (
                <div
                  className={`flex items-center gap-1 text-[11px] ${dirValid.valid ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`}
                >
                  {dirValid.valid ? (
                    <>
                      <Check className="h-3 w-3" /> 路径有效: {dirValid.path}
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-3 w-3" /> {dirValid.error}: {dirValid.path}
                    </>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveDir()}
                  disabled={!dirValid?.valid || migrating}
                  className="rounded-lg bg-primary px-3 py-1 text-xs text-white hover:bg-primary/90 disabled:opacity-50"
                >
                  {migrating ? '迁移中...' : '保存'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingDir(false)
                    setDirInput('')
                    setDirValid(null)
                  }}
                  className="px-3 py-1 text-xs text-fg-muted hover:underline "
                >
                  取消
                </button>
                {dataDir !== defaultDataDir && (
                  <button
                    type="button"
                    onClick={() => {
                      setDirInput(defaultDataDir)
                      validateDir(defaultDataDir)
                    }}
                    className="ml-auto flex items-center gap-1 px-2 py-1 text-[11px] text-fg-subtle hover:text-primary"
                  >
                    <RotateCcw className="h-3 w-3" /> 恢复默认
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </SettingsSection>

      <SettingsSection id="migrate" title="设置迁移" description="导出/导入含 API Key，不切换数据目录">
        <SettingsRow label="设置文件">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                const result = await window.api?.exportSettings()
                if (result?.success) showToast('success', result.filePath ? `设置已导出：${result.filePath}` : '设置已导出')
                else if (result?.error && result.error !== '已取消') showToast('error', result.error)
              }}
              className={`${settingsBtnClass} border border-line`}
            >
              导出设置
            </button>
            <button
              type="button"
              onClick={() => setImportConfirmOpen(true)}
              className={`${settingsBtnClass} border border-line`}
            >
              导入设置
            </button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection id="maintain" title="维护" description="批量任务，不是日常开关">
        <SettingsRow
          align="start"
          label="章节大纲"
          description={
            outlineBatch.running
              ? '批量生成中…'
              : outlineBatch.result
                ? `上次：成功 ${outlineBatch.result.succeeded} / 失败 ${outlineBatch.result.failed}`
                : '批量生成书架全部大纲'
          }
        >
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void outlineBatch.start(outlineForce)}
                disabled={outlineBatch.running}
                className={`${settingsBtnClass} border border-line disabled:opacity-50`}
              >
                <RefreshCw className={`h-3 w-3 ${outlineBatch.running ? 'animate-spin' : ''}`} />
                {outlineBatch.running ? '生成中…' : '开始批量生成'}
              </button>
              <button
                type="button"
                onClick={() => void outlineBatch.cancel()}
                disabled={!outlineBatch.running}
                className={`${settingsBtnClass} border border-line disabled:opacity-50`}
              >
                <Ban className="h-3 w-3" />
                停止
              </button>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-fg-muted">
              <SettingsSwitch
                on={outlineForce}
                onChange={setOutlineForce}
                label="强制重新生成"
              />
              覆盖已有缓存
            </label>
          </div>
        </SettingsRow>
        {(outlineBatch.progress || outlineBatch.result || outlineBatch.error) && (
          <div className="space-y-2 px-3.5 py-2.5 text-xs">
            {outlineBatch.progress && (
              <div>
                <div className="text-fg">
                  {outlineBatch.progress.bookTitle}
                  <span className="ml-1 text-fg-subtle">
                    （第 {outlineBatch.progress.bookIndex + 1} / {outlineBatch.progress.bookTotal} 本）
                  </span>
                </div>
                <div className="mt-1 text-fg-muted">
                  章节 {outlineBatch.progress.chapterIndex} / {outlineBatch.progress.chapterTotal}
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{
                      width: `${outlineBatch.progress.chapterTotal > 0 ? Math.round((outlineBatch.progress.chapterIndex / outlineBatch.progress.chapterTotal) * 100) : 0}%`
                    }}
                  />
                </div>
                <div className="mt-2 flex gap-3">
                  <span className="text-green-600">成功 {outlineBatch.progress.succeeded}</span>
                  <span className="text-red-500">失败 {outlineBatch.progress.failed}</span>
                  <span className="text-fg-subtle">跳过 {outlineBatch.progress.skipped}</span>
                </div>
              </div>
            )}
            {outlineBatch.result && (
              <div>
                批量任务已完成
                <div className="mt-1 flex gap-3">
                  <span className="text-green-600">成功 {outlineBatch.result.succeeded}</span>
                  <span className="text-red-500">失败 {outlineBatch.result.failed}</span>
                  <span className="text-fg-subtle">跳过 {outlineBatch.result.skipped}</span>
                </div>
              </div>
            )}
            {outlineBatch.error && <div className="text-red-500">{outlineBatch.error}</div>}
          </div>
        )}
        <SettingsRow
          label="书架封面"
          description={
            coverRegen.running
              ? `生成中 ${coverRegen.done}/${coverRegen.total}`
              : aiCoverBatch.running
                ? `AI 生成中 ${aiCoverBatch.done}/${aiCoverBatch.total}（失败 ${aiCoverBatch.failed}）`
                : coverRegen.done > 0
                  ? `上次完成 ${coverRegen.done} 本`
                  : '按最新样式重画；AI 封面与手动上传的不会被覆盖'
          }
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={coverRegen.running || aiCoverBatch.running}
              onClick={async () => {
                const books = useBookStore.getState().books
                if (books.length === 0) {
                  showToast('info', '书架为空')
                  return
                }
                // custom（用户上传）与 ai（花额度生成）不归程序化样式管理
                const targets = books.filter((book) => shouldAutoManageCover(book.coverSource))
                const skipped = books.length - targets.length
                if (targets.length === 0) {
                  showToast('info', '全部封面都是 AI 或手动上传的，已跳过')
                  return
                }
                setCoverRegen({ running: true, done: 0, total: targets.length })
                let done = 0
                for (const book of targets) {
                  try {
                    const dataUrl = generateCoverDataUrl(book.title, book.author)
                    await window.api?.saveCover(book.id, dataUrl, 'auto')
                    setStoredCoverHash(book.id, computeCoverHash(book.title, book.author))
                  } catch {
                    /* skip */
                  }
                  done++
                  setCoverRegen({ running: true, done, total: targets.length })
                  await new Promise((r) => setTimeout(r, 0))
                }
                setCoverRegen({ running: false, done, total: targets.length })
                showToast(
                  'success',
                  `已重新生成 ${done} 本书的封面${skipped > 0 ? `（跳过 ${skipped} 本 AI/自定义封面）` : ''}`
                )
              }}
              className={`${settingsBtnClass} border border-line disabled:opacity-50`}
            >
              <RefreshCw className={`h-3 w-3 ${coverRegen.running ? 'animate-spin' : ''}`} />
              {coverRegen.running ? '生成中…' : '重新生成全部封面'}
            </button>
            <button
              type="button"
              disabled={coverRegen.running || aiCoverBatch.running}
              onClick={async () => {
                const cfg = settings.ai ? resolveCoverEngine(settings.ai) : null
                if (!cfg?.enabled) {
                  showToast('info', '请先在「模型 → 封面插画」启用并填好 Key')
                  return
                }
                const readiness = describeCoverReadiness(cfg)
                if (!readiness.ready) {
                  showToast('info', readiness.reason)
                  return
                }
                const books = useBookStore.getState().books
                if (books.length === 0) {
                  showToast('info', '书架为空')
                  return
                }
                const targets = books.filter((book) => shouldAutoManageCover(book.coverSource))
                const skipped = books.length - targets.length
                if (targets.length === 0) {
                  showToast('info', '全部封面都是 AI 或手动上传的，已跳过')
                  return
                }
                setAiCoverBatch({
                  running: true,
                  done: 0,
                  total: targets.length,
                  failed: 0,
                  skipped
                })
                let done = 0
                let failed = 0
                for (const book of targets) {
                  const result = await runAiCoverForBook({
                    id: book.id,
                    title: book.title,
                    author: book.author
                  })
                  if (!result.ok) failed++
                  done++
                  setAiCoverBatch({
                    running: true,
                    done,
                    total: targets.length,
                    failed,
                    skipped
                  })
                  // 让出事件循环：进度条与取消按钮都能响应，且不占满主线程
                  await new Promise((r) => setTimeout(r, 0))
                }
                setAiCoverBatch({
                  running: false,
                  done,
                  total: targets.length,
                  failed,
                  skipped
                })
                showToast(
                  failed > 0 ? 'warning' : 'success',
                  `AI 封面：成功 ${done - failed} / 失败 ${failed}${skipped > 0 ? ` / 跳过 ${skipped}` : ''}`
                )
              }}
              className={`${settingsBtnClass} border border-line text-primary disabled:opacity-50`}
              title="每本一次生图请求，完成后请检查书名与实际封面"
            >
              <Sparkles className={`h-3 w-3 ${aiCoverBatch.running ? 'animate-pulse' : ''}`} />
              {aiCoverBatch.running ? 'AI 生成中…' : 'AI 生成全部封面'}
            </button>
          </div>
        </SettingsRow>
        {(coverRegen.running || aiCoverBatch.running) && (
          <div className="px-3.5 pb-3">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
              <div
                className="h-full bg-primary transition-all"
                style={{
                  width: `${
                    (() => {
                      const cur = coverRegen.running ? coverRegen : aiCoverBatch
                      return cur.total > 0 ? Math.round((cur.done / cur.total) * 100) : 0
                    })()
                  }%`
                }}
              />
            </div>
          </div>
        )}
      </SettingsSection>

      <SettingsSection id="danger" title="清除数据" description="不可撤销，请先确认">
        <SettingsRow label="书籍 & 封面" description="书架、封面、编辑记录">
          <button
            type="button"
            onClick={() => setClearConfirmKind('books')}
            className={dangerBtn}
          >
            清除
          </button>
        </SettingsRow>
        <SettingsRow label="收听历史">
          <button
            type="button"
            onClick={() => setClearConfirmKind('history')}
            className={dangerBtn}
          >
            清除
          </button>
        </SettingsRow>
        <SettingsRow label="语音缓存" description="各朗读引擎已合成的音频">
          <button
            type="button"
            onClick={() => setClearConfirmKind('audio')}
            className={dangerBtn}
          >
            清除
          </button>
        </SettingsRow>
        <SettingsRow label="日志">
          <button
            type="button"
            onClick={() => setClearConfirmKind('logs')}
            className={dangerBtn}
          >
            清除
          </button>
        </SettingsRow>
        <SettingsRow label="删除全部" description="书架、历史、缓存、日志、AI 对话。朗读设置与清洗规则保留">
          <button
            type="button"
            onClick={() => setClearConfirmKind('all')}
            className="rounded-lg bg-red-500 px-3 py-1.5 text-xs text-white hover:bg-red-600"
          >
            删除全部
          </button>
        </SettingsRow>
      </SettingsSection>

      <ConfirmDialog
        open={dirMigrateTarget !== null}
        title="切换数据目录"
        description={
          dirMigrateTarget
            ? `是否将现有数据迁移到新位置？\n\n旧路径：${dataDir}\n新路径：${dirMigrateTarget}\n\n「迁移并切换」会复制数据到新位置（推荐）；「仅切换」只改指向，数据需自行迁移。`
            : undefined
        }
        confirmLabel="迁移并切换"
        cancelLabel="仅切换"
        onConfirm={() => void handleDirMigrateConfirmed()}
        onCancel={handleDirSwitchOnly}
      />

      <ConfirmDialog
        open={importConfirmOpen}
        title="导入设置"
        description="导入将覆盖当前设置（数据目录保持不变）。继续？"
        confirmLabel="导入"
        danger
        onConfirm={() => void handleImportConfirmed()}
        onCancel={() => setImportConfirmOpen(false)}
      />

      <ConfirmDialog
        open={clearConfirmKind !== null}
        title={clearConfirmKind ? clearConfirmMeta[clearConfirmKind].title : ''}
        description={clearConfirmKind ? clearConfirmMeta[clearConfirmKind].description : undefined}
        confirmLabel={clearConfirmKind ? clearConfirmMeta[clearConfirmKind].confirmLabel : undefined}
        danger
        onConfirm={() => void handleClearConfirmed()}
        onCancel={() => setClearConfirmKind(null)}
      />
    </div>
  )
}
