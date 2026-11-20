import { useCallback, useEffect, useMemo, useState } from 'react'
import { FolderOpen, Loader2, RefreshCw, RotateCcw, Search } from 'lucide-react'
import type { WikiOpError, WikiProjectOption, WikiSyncSnapshot, WikiTestResult, WikiSettings } from '../../global'
import { useBookStore } from '../../stores/bookStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { normalizeWikiSettings, validateWikiApiBase } from '../../wikiSettings'
import WikiExportDialog from '../bookshelf/WikiExportDialog'
import {
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  settingsBtnClass,
  settingsFieldBtnClass,
  settingsInputClass
} from './primitives'
import type { SettingsToast } from './types'

interface Props {
  showToast: SettingsToast
}

function isOpError<T>(value: T | WikiOpError): value is WikiOpError {
  return (value as { ok?: boolean }).ok === false
}

type BookExportStatus = 'notExported' | 'exported' | 'failed' | 'switched' | 'stale'

const STATUS_TEXT: Record<BookExportStatus, string> = {
  notExported: '待导出',
  exported: '已导出',
  failed: '失败',
  switched: '项目已切换',
  stale: '有变化'
}

const STATUS_CLASS: Record<BookExportStatus, string> = {
  notExported: 'text-fg-subtle',
  exported: 'text-primary',
  failed: 'text-red-500',
  switched: 'text-amber-500',
  stale: 'text-amber-500'
}

function normalizeRoot(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export default function WikiSettingsPage({ showToast }: Props) {
  const settings = useSettingsStore((s) => s.settings)
  const setSettings = useSettingsStore((s) => s.setSettings)
  const books = useBookStore((s) => s.books)
  const saved = useMemo(() => normalizeWikiSettings(settings.wiki), [settings.wiki])
  const [draft, setDraft] = useState<WikiSettings>(saved)
  const [dirty, setDirty] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<WikiTestResult | null>(null)
  const [sync, setSync] = useState<WikiSyncSnapshot | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [exportBook, setExportBook] = useState<{ id: string; title: string } | null>(null)
  const [projects, setProjects] = useState<WikiProjectOption[] | null>(null)
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [projectsHint, setProjectsHint] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'pending' | 'exported' | 'failed' | 'stale'>('all')
  const [staleBooks, setStaleBooks] = useState<Set<string>>(new Set())
  const [checkingStale, setCheckingStale] = useState(false)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    if (dirty) return
    setDraft(saved)
  }, [saved, dirty])

  const update = useCallback((patch: Partial<WikiSettings>) => {
    setDirty(true)
    setDraft((prev) => ({ ...prev, ...patch }))
  }, [])

  const loadSync = useCallback(async () => {
    try {
      const result = await window.api.wikiGetSync()
      if (isOpError(result)) {
        setSyncError(result.error)
        setSync(null)
        return
      }
      setSync(result)
      setSyncError(null)
      setStaleBooks(new Set())
    } catch (error) {
      setSyncError(String(error))
    }
  }, [])

  useEffect(() => {
    void loadSync()
  }, [loadSync, saved.projectRoot])

  const handleSave = useCallback(() => {
    const normalized = normalizeWikiSettings(draft)
    // 与请求前校验同一份逻辑：非 loopback 地址不允许落盘
    const apiCheck = validateWikiApiBase(normalized.apiBase)
    if (!apiCheck.ok) {
      showToast('error', apiCheck.error)
      return
    }
    setSettings({ wiki: normalized })
    setDraft(normalized)
    setDirty(false)
    showToast('success', 'Wiki 设置已保存')
  }, [draft, setSettings, showToast])

  const handleTest = useCallback(async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const result = await window.api.wikiTest({
        projectRoot: draft.projectRoot,
        apiBase: draft.apiBase,
        apiToken: draft.apiToken
      })
      setTestResult(result)
      if (result.ok) {
        showToast('success', '连接成功')
      } else {
        showToast('warning', result.error)
      }
    } catch (error) {
      showToast('error', `连接测试失败：${String(error)}`)
    } finally {
      setTesting(false)
    }
  }, [draft, showToast])

  const handleSelectRoot = useCallback(async () => {
    try {
      const result = await window.api.wikiSelectProjectRoot(draft.projectRoot || undefined)
      if (!result || typeof result.success !== 'boolean') {
        showToast('error', '目录选择器不可用，请重启听伴，或直接粘贴/用「从 Wiki 读取」填入路径')
        return
      }
      if (!result.success) {
        if (result.error !== '取消选择') showToast('error', result.error || '选择目录失败')
        return
      }
      if (result.path) update({ projectRoot: result.path })
    } catch (error) {
      showToast('error', `打开目录选择器失败：${String(error)}`)
    }
  }, [draft.projectRoot, showToast, update])

  const handleLoadProjects = useCallback(async () => {
    setLoadingProjects(true)
    try {
      const result = await window.api.wikiListProjects({
        projectRoot: draft.projectRoot,
        apiBase: draft.apiBase,
        apiToken: draft.apiToken
      })
      if (result.ok === false) {
        showToast('warning', result.error)
        return
      }
      setProjects(result.projects)
      const fromLocal = result.source === 'local'
      setProjectsHint(
        fromLocal
          ? `列表来自本机 Wiki 配置${result.warning ? `（API 读取失败：${result.warning}）` : ''}；填入目录后即可导出，测试连接仍需有效 Token。`
          : null
      )
      if (result.projects.length === 0) {
        showToast('info', 'Wiki 里还没有项目，先在 LLM Wiki 新建一个')
      } else if (result.projects.length === 1 && result.projects[0].path) {
        update({ projectRoot: result.projects[0].path })
        showToast(
          'success',
          fromLocal
            ? `已从本机 Wiki 配置填入：${result.projects[0].name}（测试连接仍需有效 Token）`
            : `已填入项目：${result.projects[0].name}`
        )
      } else {
        showToast('info', fromLocal ? '已从本机 Wiki 配置读取项目，请在下拉框中选择' : '已读取项目列表，请在下拉框中选择')
      }
    } catch (error) {
      showToast('error', `读取项目失败：${String(error)}`)
    } finally {
      setLoadingProjects(false)
    }
  }, [draft, showToast, update])

  const handleOpenRoot = useCallback(async () => {
    if (!saved.projectRoot) {
      showToast('info', '尚未配置项目目录')
      return
    }
    const result = await window.api.dataDirOpen(saved.projectRoot)
    if (result && !result.success) showToast('error', result.error || '无法打开目录')
  }, [saved.projectRoot, showToast])

  const syncBooks = useMemo(() => sync?.books ?? [], [sync])

  const statusOf = useCallback(
    (bookId: string): BookExportStatus => {
      const record = syncBooks.find((item) => item.bookId === bookId)
      if (!record) return 'notExported'
      if (
        record.projectRoot &&
        saved.projectRoot &&
        normalizeRoot(record.projectRoot) !== normalizeRoot(saved.projectRoot)
      ) {
        return 'switched'
      }
      const chapters = Object.values(record.chapters)
      if (chapters.some((chapter) => chapter.status === 'error')) return 'failed'
      if (chapters.length === 0) return 'notExported'
      return staleBooks.has(bookId) ? 'stale' : 'exported'
    },
    [syncBooks, saved.projectRoot, staleBooks]
  )

  const checkStale = useCallback(async () => {
    if (checkingStale) return
    setCheckingStale(true)
    const next = new Set<string>()
    try {
      for (const book of books) {
        if (!syncBooks.some((record) => record.bookId === book.id)) continue
        const result = await window.api.wikiPreviewExport(book.id)
        if (!isOpError(result) && result.stale > 0) next.add(book.id)
      }
      setStaleBooks(next)
      showToast('info', next.size > 0 ? `${next.size} 本书有变化` : '没有检测到内容变化')
    } catch (error) {
      showToast('error', `检查变化失败：${String(error)}`)
    } finally {
      setCheckingStale(false)
    }
  }, [books, syncBooks, checkingStale, showToast])

  const failedBooks = useMemo(() => books.filter((book) => statusOf(book.id) === 'failed'), [books, statusOf])

  const retryFailed = useCallback(async () => {
    if (failedBooks.length === 0) {
      showToast('info', '没有失败的书')
      return
    }
    setRetrying(true)
    let ok = 0
    let failed = 0
    for (const book of failedBooks) {
      try {
        const result = await window.api.wikiExportBook({ bookId: book.id, force: true })
        if (isOpError(result) || result.status !== 'done') failed += 1
        else ok += 1
      } catch {
        failed += 1
      }
    }
    setRetrying(false)
    await loadSync()
    showToast(failed > 0 ? 'warning' : 'success', `重试完成：成功 ${ok} 本，失败 ${failed} 本`)
  }, [failedBooks, loadSync, showToast])

  const retryBook = useCallback(
    async (book: { id: string; title: string }) => {
      setRetrying(true)
      try {
        const result = await window.api.wikiExportBook({ bookId: book.id, force: true })
        if (isOpError(result) || result.status !== 'done') {
          showToast('warning', `《${book.title}》重试未完成`)
        } else {
          showToast('success', `《${book.title}》已重新导出`)
        }
        await loadSync()
      } catch (error) {
        showToast('error', `重试失败：${String(error)}`)
      } finally {
        setRetrying(false)
      }
    },
    [loadSync, showToast]
  )

  const filteredBooks = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return books.filter((book) => {
      if (keyword && !book.title.toLowerCase().includes(keyword)) return false
      const status = statusOf(book.id)
      if (filter === 'all') return true
      if (filter === 'pending') return status === 'notExported' || status === 'switched'
      if (filter === 'exported') return status === 'exported'
      if (filter === 'failed') return status === 'failed'
      return status === 'stale'
    })
  }, [books, search, filter, statusOf])

  return (
    <div>
      <SettingsPageHeader
        title="Wiki"
        description="把整本书导出为 Markdown，交给 LLM Wiki 整理成知识页。听伴只负责写出文件，页面生成进度以 Wiki 的「活动」为准。"
      />

      <SettingsSection id="wiki-connection" title="连接" description="只允许本机地址；Token 仅保存在本机设置中。">
        <SettingsRow label="启用 Wiki 联动" description="关闭后书架入口隐藏，不产生任何 Wiki 调用。">
          <SettingsSwitch on={draft.enabled} onChange={(value) => update({ enabled: value })} label="启用 Wiki 联动" />
        </SettingsRow>
        <SettingsRow label="项目根目录" description="选择 LLM Wiki 项目文件夹（其下应有 raw/）。">
          <div className="flex w-[360px] max-w-full items-center gap-2">
            <input
              value={draft.projectRoot}
              onChange={(e) => update({ projectRoot: e.target.value })}
              placeholder="D:\\LLM-Wiki\\我的阅读"
              className={settingsInputClass}
            />
            <button type="button" onClick={() => void handleSelectRoot()} className={settingsFieldBtnClass}>
              <FolderOpen className="h-4 w-4" /> 选择
            </button>
            <button
              type="button"
              onClick={() => void handleLoadProjects()}
              disabled={loadingProjects}
              className={`${settingsFieldBtnClass} disabled:opacity-50`}
            >
              {loadingProjects ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              从 Wiki 读取
            </button>
          </div>
          {projects && projects.length > 0 ? (
            <select
              value={draft.projectRoot}
              onChange={(e) => update({ projectRoot: e.target.value })}
              className={`${settingsInputClass} mt-2 w-[730px] max-w-full`}
            >
              <option value="">选择 Wiki 项目…</option>
              {projects.map((project) => (
                <option key={project.id} value={project.path}>
                  {project.name} — {project.path}
                </option>
              ))}
            </select>
          ) : null}
          {projectsHint ? <div className="mt-1 w-[730px] max-w-full text-[11px] text-amber-500">{projectsHint}</div> : null}
        </SettingsRow>
        <SettingsRow label="进阶设置" description="首次使用只需选项目、保存并测试连接；API、Token 和分包上限通常不用改。">
          <button
            type="button"
            onClick={() => setAdvancedOpen((value) => !value)}
            className={`${settingsBtnClass} border border-line text-fg hover:bg-surface-muted`}
          >
            {advancedOpen ? '收起' : '展开'}
          </button>
        </SettingsRow>
        {advancedOpen ? (
          <>
            <SettingsRow label="API 地址" description="默认 http://127.0.0.1:19828，仅支持 loopback。">
              <input
                value={draft.apiBase}
                onChange={(e) => update({ apiBase: e.target.value })}
                placeholder="http://127.0.0.1:19828"
                className={`${settingsInputClass} w-[360px]`}
              />
            </SettingsRow>
            <SettingsRow label="API Token" description="在 LLM Wiki「设置 → API Server」生成；不会写入日志或导出文件。">
              <div className="flex w-[360px] max-w-full items-center gap-2">
                <input
                  value={draft.apiToken}
                  type={showToken ? 'text' : 'password'}
                  onChange={(e) => update({ apiToken: e.target.value })}
                  placeholder="粘贴 Wiki API Token"
                  className={settingsInputClass}
                />
                <button type="button" onClick={() => setShowToken((v) => !v)} className={settingsFieldBtnClass}>
                  {showToken ? '隐藏' : '显示'}
                </button>
              </div>
            </SettingsRow>
            <SettingsRow label="单个书源文件上限" description="整本一个文件；超过则按章边界平均切成多个文件（-p1/-p2）。0 表示永不拆分。">
              <input
                type="number"
                min={0}
                step={10000}
                value={draft.bookFileMaxChars ?? ''}
                onChange={(e) =>
                  update({ bookFileMaxChars: e.target.value === '' ? undefined : Number(e.target.value) })
                }
                className={`${settingsInputClass} w-32`}
              />
            </SettingsRow>
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
          <button
            type="button"
            onClick={handleSave}
            disabled={!dirty}
            className={`${settingsBtnClass} bg-primary text-white disabled:pointer-events-none disabled:opacity-50`}
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing}
            className={`${settingsBtnClass} border border-line text-fg hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-50`}
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            测试连接
          </button>
          <span className="text-[11px] text-fg-subtle">{dirty ? '有未保存的修改，测试使用当前草稿值' : '测试使用当前已保存设置'}</span>
        </div>
        {testResult && (
          <div className="border-t border-line/80 px-3.5 py-3 text-[12px]">
            {testResult.ok ? (
              <div className="space-y-1">
                <div className="text-fg">
                  连接成功{testResult.version ? ` · Wiki ${testResult.version}` : ''}
                </div>
                <div className="text-fg-subtle">
                  鉴权：{testResult.authConfigured ? '已配置 Token' : '未配置 Token'}
                  {testResult.allowUnauthenticated ? '（允许未鉴权）' : ''} · 项目：
                  {testResult.projectMatch === 'matched'
                    ? '已在 Wiki 项目列表中匹配'
                    : testResult.projectMatch === 'pathNotRegistered'
                      ? '未在项目列表中找到该路径'
                      : 'Wiki 暂无项目'}
                </div>
                {testResult.warnings.map((warning) => (
                  <div key={warning} className="text-amber-500">
                    {warning}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-red-500">{testResult.error}</div>
                {testResult.hint ? <div className="text-fg-subtle">{testResult.hint}</div> : null}
              </div>
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="wiki-export"
        title="导出管理"
        description="只管理听伴写出的 raw/sources/ting-ear/ 文件；知识页的生成与删除在 LLM Wiki 内完成。"
        bare
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-fg-subtle">
            {saved.projectRoot ? `项目：${saved.projectRoot}` : '尚未配置项目目录'}
            {sync?.warning ? ` · ${sync.warning}` : ''}
            {syncError ? ` · ${syncError}` : ''}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadSync()}
              className={`${settingsBtnClass} border border-line text-fg-muted hover:bg-surface-muted`}
            >
              <RefreshCw className="h-3.5 w-3.5" /> 刷新
            </button>
            <button
              type="button"
              onClick={() => void handleOpenRoot()}
              className={`${settingsBtnClass} border border-line text-fg-muted hover:bg-surface-muted`}
            >
              <FolderOpen className="h-3.5 w-3.5" /> 打开项目目录
            </button>
          </div>
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <div className="relative w-[190px]">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索书名"
              className={`${settingsInputClass} pl-7`}
            />
          </div>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as typeof filter)}
            className={`${settingsInputClass} w-[120px]`}
          >
            <option value="all">全部</option>
            <option value="pending">待导出</option>
            <option value="exported">已导出</option>
            <option value="failed">失败</option>
            <option value="stale">有变化</option>
          </select>
          <button
            type="button"
            onClick={() => void checkStale()}
            disabled={checkingStale || !syncBooks.length}
            className={`${settingsBtnClass} border border-line text-fg-muted hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-50`}
          >
            {checkingStale ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            检查变化
          </button>
          <button
            type="button"
            onClick={() => void retryFailed()}
            disabled={retrying || failedBooks.length === 0}
            className={`${settingsBtnClass} border border-line text-fg-muted hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-50`}
          >
            {retrying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            重试失败（{failedBooks.length}）
          </button>
        </div>
        {filter === 'stale' && !checkingStale && staleBooks.size === 0 ? (
          <div className="mb-2 text-[11px] text-fg-subtle">点「检查变化」按当前正文比对已导出的书。</div>
        ) : null}
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line/80 bg-surface/40">
          {books.length === 0 ? (
            <div className="px-3.5 py-6 text-center text-[12px] text-fg-subtle">书架暂无书籍</div>
          ) : filteredBooks.length === 0 ? (
            <div className="px-3.5 py-6 text-center text-[12px] text-fg-subtle">没有符合条件的书</div>
          ) : (
            filteredBooks.map((book) => {
              const record = syncBooks.find((item) => item.bookId === book.id)
              const status = statusOf(book.id)
              const chapterCount = record
                ? Object.values(record.chapters).filter((chapter) => chapter.status === 'exported').length
                : 0
              return (
                <div key={book.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm text-fg">{book.title}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-fg-subtle">
                      <span className={STATUS_CLASS[status]}>{STATUS_TEXT[status]}</span>
                      <span>
                        {record
                          ? `已导出 ${chapterCount} 章 · ${new Date(record.exportedAt).toLocaleString()}`
                          : '尚未导出'}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {status === 'failed' ? (
                      <button
                        type="button"
                        disabled={retrying || !saved.enabled || !saved.projectRoot}
                        onClick={() => void retryBook(book)}
                        className={`${settingsBtnClass} border border-line text-fg-muted hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-40`}
                      >
                        重试
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={!saved.enabled || !saved.projectRoot}
                      onClick={() => setExportBook({ id: book.id, title: book.title })}
                      className={`${settingsBtnClass} border border-line text-fg hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-40`}
                    >
                      导出整本…
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
        {!saved.enabled ? (
          <p className="mt-2 text-[11px] text-fg-subtle">先保存并启用 Wiki 联动，导出按钮才可用。</p>
        ) : null}
      </SettingsSection>

      <WikiExportDialog
        book={exportBook}
        onClose={() => setExportBook(null)}
        onExported={() => void loadSync()}
        showToast={showToast}
      />
    </div>
  )
}
