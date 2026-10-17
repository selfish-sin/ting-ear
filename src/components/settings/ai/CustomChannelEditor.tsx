/**
 * 自定义渠道编辑器（**用户在设置页直接添加/修改搜索渠道**）。
 *
 * 这是「注册表 + 适配器」架构之外的用户侧能力：内置源要改代码发版，
 * 自定义渠道只要填一个 HTTP 请求模板 + 结果字段路径，立刻接入同一套
 * 顺序 / 健康看板 / 熔断 / 导出导入——与内置源完全同等待遇。
 *
 * 表单刻意保持最小：五个字段（名称/地址/方法/Key/字段路径）就能覆盖绝大多数
 * 返回 JSON 的搜索 API；地址与请求体都支持 `{query}`、`{maxResults}` 占位。
 */
import { useState } from 'react'
import { Plus, Trash2, Zap } from 'lucide-react'
import type { AiSettings } from '../../../global'
import { newCustomChannelId, type CustomSearchChannel, type ChannelId } from '../../../searchProviders'
import { settingsBtnClass } from '../primitives'
import type { ProviderProbeState } from './ProviderCards'

interface Props {
  value: AiSettings
  onChange: (patch: Partial<AiSettings['webSearch']>) => void
  probe: Record<string, ProviderProbeState>
  onProbe: (id: ChannelId) => void
}

/** 空白模板：用户只需填地址就能先试，其余按默认值走 */
function blankChannel(): CustomSearchChannel {
  return {
    id: newCustomChannelId(),
    label: '自定义渠道',
    method: 'POST',
    url: 'https://',
    headers: {},
    body: '{"query": "{query}", "count": {maxResults}}',
    apiKey: '',
    enabled: true,
    resultPath: 'results',
    titlePath: 'title',
    urlPath: 'url',
    snippetPath: 'content'
  }
}

export default function CustomChannelEditor({ value, onChange, probe, onProbe }: Props) {
  const channels = value.webSearch?.customChannels || []
  const [draft, setDraft] = useState<CustomSearchChannel | null>(null)

  const updateList = (next: CustomSearchChannel[]) => onChange({ customChannels: next })

  const patchDraft = (patch: Partial<CustomSearchChannel>) =>
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))

  const saveDraft = () => {
    if (!draft) return
    const url = draft.url.trim()
    if (!/^https?:\/\//i.test(url)) return
    const cleaned: CustomSearchChannel = {
      ...draft,
      label: draft.label.trim() || '自定义渠道',
      url,
      body: draft.body?.trim() ? draft.body : undefined,
      apiKey: draft.apiKey?.trim() ? draft.apiKey : undefined
    }
    const exists = channels.some((c) => c.id === cleaned.id)
    updateList(exists ? channels.map((c) => (c.id === cleaned.id ? cleaned : c)) : [...channels, cleaned])
    setDraft(null)
  }

  return (
    <div className="space-y-2">
      <p className="text-[10px] leading-5 text-gray-400">
        自定义渠道用来接注册表里没有的搜索服务（自建 SearXNG、公司检索网关等）：填地址与返回字段即可，
        与内置渠道共用同一套自动切换、健康看板与导出导入。占位符：
        <code className="mx-0.5">{'{query}'}</code>搜索词、
        <code className="mx-0.5">{'{maxResults}'}</code>条数。
      </p>

      {channels.map((c) => {
        const state = probe[c.id]
        return (
          <div key={c.id} className="space-y-1.5 rounded-lg border border-gray-100 p-2 dark:border-gray-700">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-gray-700 dark:text-gray-200">{c.label}</span>
              <span className="text-[10px] text-gray-400">
                {c.method} · {c.url}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onProbe(c.id)}
                  disabled={state?.status === 'loading'}
                  className={`${settingsBtnClass} border border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200`}
                >
                  <Zap className="h-3 w-3" />
                  测试连接
                </button>
                <button
                  type="button"
                  onClick={() => setDraft({ ...c })}
                  className="text-[10px] text-gray-500 underline underline-offset-2 hover:text-gray-700 dark:hover:text-gray-200"
                >
                  编辑
                </button>
                <button
                  type="button"
                  onClick={() => updateList(channels.filter((x) => x.id !== c.id))}
                  aria-label={`删除 ${c.label}`}
                  className="text-gray-400 hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </span>
            </div>
            {state?.message && (
              <p className="text-[10px] text-gray-500">{state.message}</p>
            )}
            {state?.hint && (
              <p className="text-[10px] text-amber-600 dark:text-amber-400">{state.hint}</p>
            )}
          </div>
        )
      })}

      {draft ? (
        <div className="space-y-2 rounded-lg border border-gray-200 p-2 dark:border-gray-600">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">名称</span>
              <input
                className="field-input"
                value={draft.label}
                onChange={(e) => patchDraft({ label: e.target.value })}
                placeholder="自建 SearXNG"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">方法</span>
              <select
                className="field-input"
                value={draft.method}
                onChange={(e) => patchDraft({ method: e.target.value === 'GET' ? 'GET' : 'POST' })}
              >
                <option value="POST">POST（JSON）</option>
                <option value="GET">GET（查询串）</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-gray-500">请求地址（可含 {'{query}'}）</span>
            <input
              className="field-input"
              spellCheck={false}
              value={draft.url}
              onChange={(e) => patchDraft({ url: e.target.value })}
              placeholder="https://searx.example.com/search"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-[10px] font-medium text-gray-500">
              API Key（可选，自动加 Authorization: Bearer）
            </span>
            <input
              className="field-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft.apiKey || ''}
              onChange={(e) => patchDraft({ apiKey: e.target.value })}
            />
          </label>

          {draft.method === 'POST' && (
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">请求体 JSON 模板</span>
              <textarea
                rows={3}
                className="field-input resize-y leading-6"
                spellCheck={false}
                value={draft.body || ''}
                onChange={(e) => patchDraft({ body: e.target.value })}
                placeholder={'{"query": "{query}", "count": {maxResults}}'}
              />
            </label>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">结果数组路径</span>
              <input
                className="field-input"
                spellCheck={false}
                value={draft.resultPath || ''}
                onChange={(e) => patchDraft({ resultPath: e.target.value })}
                placeholder="results / data / webPages.value"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">标题字段</span>
              <input
                className="field-input"
                spellCheck={false}
                value={draft.titlePath || ''}
                onChange={(e) => patchDraft({ titlePath: e.target.value })}
                placeholder="title"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">链接字段</span>
              <input
                className="field-input"
                spellCheck={false}
                value={draft.urlPath || ''}
                onChange={(e) => patchDraft({ urlPath: e.target.value })}
                placeholder="url / link"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] font-medium text-gray-500">摘要字段</span>
              <input
                className="field-input"
                spellCheck={false}
                value={draft.snippetPath || ''}
                onChange={(e) => patchDraft({ snippetPath: e.target.value })}
                placeholder="content / description"
              />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button type="button" onClick={saveDraft} className={`${settingsBtnClass} btn-primary`}>
              保存渠道
            </button>
            <button type="button" onClick={() => setDraft(null)} className={`${settingsBtnClass} border border-gray-200 text-gray-600 dark:border-gray-600 dark:text-gray-300`}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setDraft(blankChannel())}
          className={`${settingsBtnClass} border border-dashed border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300`}
        >
          <Plus className="h-3 w-3" />
          添加自定义渠道
        </button>
      )}
    </div>
  )
}
