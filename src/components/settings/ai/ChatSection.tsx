import { X } from 'lucide-react'
import type { AiSettings } from '../../../global'
import { SettingsSwitch, settingsBtnClass } from '../primitives'
import { cardClass } from './shared'

interface Props {
  value: AiSettings
  onChange: (value: AiSettings) => void
}

export default function ChatSection({ value, onChange }: Props) {
  const updateChat = (partial: Partial<AiSettings['chat']>) => {
    onChange({ ...value, chat: { ...value.chat, ...partial } })
  }

  const updateRetrieval = (partial: Partial<AiSettings['retrieval']>) => {
    onChange({ ...value, retrieval: { ...value.retrieval, ...partial } })
  }

  const updateAgent = (partial: Partial<AiSettings['agent']>) => {
    onChange({
      ...value,
      agent: {
        mode: value.agent?.mode || 'auto',
        maxToolRounds: value.agent?.maxToolRounds ?? 4,
        ...partial
      }
    })
  }

  const agentCard = (
    <div className={`${cardClass} space-y-2`} data-settings-anchor="agent">
      <div className="text-xs font-medium text-gray-800 dark:text-gray-100">工具调用模式</div>
      <p className="text-[10px] text-gray-400">
        auto：有可用工具时让模型自己选工具；tools：强制 agent；prefetch：旧行为（宿主先查再答）。
      </p>
      <div className="flex flex-wrap gap-2">
        {([
          ['auto', '自动 (推荐)'],
          ['tools', '强制工具'],
          ['prefetch', '预检索']
        ] as const).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => updateAgent({ mode })}
            className={`${settingsBtnClass} border ${
              (value.agent?.mode || 'auto') === mode
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-gray-200 bg-white text-gray-600 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
        最大工具轮数
        <input
          type="number"
          min={1}
          max={8}
          value={value.agent?.maxToolRounds ?? 4}
          onChange={(e) =>
            updateAgent({ maxToolRounds: Math.min(8, Math.max(1, Number(e.target.value) || 4)) })
          }
          className="w-16 rounded border border-gray-200 px-2 py-1 dark:border-gray-600 dark:bg-gray-700"
        />
      </label>
    </div>
  )

  return (
    <section className="space-y-3">
      {agentCard}

      <div className={`${cardClass} space-y-2.5`} data-settings-anchor="retrieval-params">
        <span className="text-xs font-medium text-gray-700 dark:text-gray-200">检索与引用参数</span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <label className="block">
            <span className="mb-1 block text-[11px] text-gray-500">本轮引用条数 topK</span>
            <input
              type="number"
              min={1}
              max={20}
              value={value.retrieval.topK}
              onChange={(e) =>
                updateRetrieval({
                  topK: Math.min(20, Math.max(1, Number(e.target.value) || 1))
                })
              }
              className="field-input"
            />
            <span className="mt-0.5 block text-[10px] text-gray-400">默认 6</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-gray-500">证据字符上限</span>
            <input
              type="number"
              min={1000}
              max={50000}
              step={1000}
              value={value.retrieval.maxContextChars}
              onChange={(e) =>
                updateRetrieval({
                  maxContextChars: Math.min(
                    50000,
                    Math.max(1000, Number(e.target.value) || 1000)
                  )
                })
              }
              className="field-input"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-gray-500">本章注入上限</span>
            <input
              type="number"
              min={1000}
              max={200000}
              step={1000}
              value={value.chat.fullTextMaxChars ?? 15000}
              onChange={(e) =>
                updateChat({
                  fullTextMaxChars: Math.max(
                    1000,
                    Math.min(200000, Number(e.target.value) || 15000)
                  )
                })
              }
              className="field-input"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-gray-500">保留历史条数</span>
            <input
              type="number"
              min={2}
              max={100}
              step={2}
              value={value.chat.maxHistoryMessages}
              onChange={(e) =>
                updateChat({ maxHistoryMessages: Math.max(2, Number(e.target.value) || 2) })
              }
              className="field-input"
            />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-gray-700 dark:text-gray-200">
              对话标题自动精修
            </span>
            <p className="text-[10px] text-gray-400">
              新对话时用「辅助任务」引擎把首问加工成更凝练的标题（规则标题即时兜底，精修失败不影响）。
            </p>
          </div>
          <SettingsSwitch
            on={value.chat.titlePolish ?? false}
            onChange={(v) => updateChat({ titlePolish: v })}
            label="标题精修"
          />
        </div>
      </div>

      <div className={`${cardClass} space-y-3`} data-settings-anchor="prompts">
        <span className="text-xs font-medium text-gray-700 dark:text-gray-200">提示词</span>
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-gray-500">系统提示词</span>
          <textarea
            rows={3}
            value={value.chat.systemPrompt}
            onChange={(e) => updateChat({ systemPrompt: e.target.value })}
            className="field-input resize-y leading-6"
          />
        </label>
        {(
          [
            ['evidencePrompt', '书内证据提示词'],
            ['readerContextPrompt', '阅读上下文提示词'],
            ['selectionPrompt', '选区引用提示词'],
            ['fullTextInjectPrompt', '本章注入提示词']
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="block">
            <span className="mb-1 block text-[11px] font-medium text-gray-500">{label}</span>
            <textarea
              rows={2}
              value={value.chat[key]}
              onChange={(e) => updateChat({ [key]: e.target.value })}
              className="field-input resize-y leading-6"
            />
          </label>
        ))}
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-gray-500">大纲生成提示词（{`{N}`} = 目标字数，运行时自动替换）</span>
          <textarea
            rows={5}
            value={value.chat.outlineSystemPrompt}
            onChange={(e) => updateChat({ outlineSystemPrompt: e.target.value })}
            className="field-input resize-y font-mono text-[11px] leading-5"
          />
        </label>
        {/* 字数路由表：按章节字符数分档决定目标字数 */}
        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-gray-500">
            简述字数路由（章字符数 ≤ 阈值 → 目标字数；0 = 不生成）
          </span>
          <div className="space-y-1">
            {value.chat.outlineLengthTiers.map((tier, idx) => {
              const isLast = idx === value.chat.outlineLengthTiers.length - 1
              return (
                <div key={idx} className="flex items-center gap-1.5">
                  <span className="shrink-0 text-[10px] text-gray-400">≤</span>
                  <input
                    type="text"
                    value={isLast ? '∞' : String(tier.maxChars)}
                    disabled={isLast}
                    onChange={(e) => {
                      const n = Number(e.target.value)
                      if (!Number.isFinite(n) || n <= 0) return
                      const tiers = value.chat.outlineLengthTiers.map((t, i) =>
                        i === idx ? { ...t, maxChars: n } : t
                      )
                      updateChat({ outlineLengthTiers: tiers })
                    }}
                    className={`field-input w-20 px-1.5 py-0.5 text-[11px] ${isLast ? 'opacity-50' : ''}`}
                  />
                  <span className="shrink-0 text-[10px] text-gray-400">字 →</span>
                  <input
                    type="number"
                    min={0}
                    value={tier.targetWords}
                    onChange={(e) => {
                      const n = Math.max(0, Math.floor(Number(e.target.value) || 0))
                      const tiers = value.chat.outlineLengthTiers.map((t, i) =>
                        i === idx ? { ...t, targetWords: n } : t
                      )
                      updateChat({ outlineLengthTiers: tiers })
                    }}
                    className="field-input w-20 px-1.5 py-0.5 text-[11px]"
                  />
                  <span className="shrink-0 text-[10px] text-gray-400">字简述</span>
                  {!isLast && (
                    <button
                      type="button"
                      className="icon-btn h-5 w-5 shrink-0 text-gray-400 hover:text-red-500"
                      title="删除此档"
                      onClick={() => {
                        const tiers = value.chat.outlineLengthTiers.filter((_, i) => i !== idx)
                        updateChat({ outlineLengthTiers: tiers })
                      }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <button
            type="button"
            className="text-[10px] text-primary hover:underline"
            onClick={() => {
              const tiers = [...value.chat.outlineLengthTiers]
              const last = tiers.pop()!
              tiers.push({ maxChars: Math.floor(last.maxChars / 2) || 10000, targetWords: 300 })
              tiers.push(last)
              updateChat({ outlineLengthTiers: tiers })
            }}
          >
            + 添加档位
          </button>
        </div>
      </div>

      <details className={`${cardClass}`} data-settings-anchor="routing">
        <summary className="cursor-pointer select-none text-xs font-medium text-gray-700 dark:text-gray-200">
          问题分类正则（一般不用改）
        </summary>
        <div className="mt-3 space-y-3">
          {(
            [
              ['greetingPatterns', '问候语路由正则'],
              ['chapterPatterns', '当前章路由正则'],
              ['bookWidePatterns', '全书路由正则']
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="block">
              <span className="mb-1 block text-[11px] font-medium text-gray-500">{label}</span>
              <textarea
                rows={2}
                value={value.chat[key].join('\n')}
                onChange={(e) =>
                  updateChat({
                    [key]: e.target.value
                      .split(/\r?\n/)
                      .map((p) => p.trim())
                      .filter(Boolean)
                  })
                }
                className="field-input resize-y font-mono leading-6"
              />
            </label>
          ))}
        </div>
      </details>
    </section>
  )
}
