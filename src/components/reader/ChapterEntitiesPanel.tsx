import { memo } from 'react'
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Users } from 'lucide-react'
import type { AtlasEntity, AtlasProgress } from '../../global'
import { atlasKindLabel, chaptersOfEntity } from '../../utils/atlasView'
import { cn } from '../../utils/cn'

export interface ChapterEntitiesPanelProps {
  entities: AtlasEntity[]
  /** 全书已抽到的实体数（用于区分「没建过」和「本章没有实体」） */
  totalEntities: number
  stale: boolean
  loading: boolean
  generating: boolean
  progress: AtlasProgress | null
  error: string | null
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onGenerate: (force?: boolean) => void
  onBrowse: () => void
  onCancel: () => void
  onNavigateChapter: (chapterIndex: number) => void
}

/** 本章「人物与概念」：只读索引视图，数据来自 atlas/<bookId>.json */
function ChapterEntitiesPanel({
  entities,
  totalEntities,
  stale,
  loading,
  generating,
  progress,
  error,
  collapsed,
  onCollapsedChange,
  onGenerate,
  onBrowse,
  onCancel,
  onNavigateChapter
}: ChapterEntitiesPanelProps) {
  const count = entities.length

  return (
    <div className="mb-3 max-h-64 overflow-y-auto rounded-xl border border-line/60 bg-surface/40">
      <button
        type="button"
        onClick={() => onCollapsedChange(!collapsed)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-fg-muted hover:text-fg"
        title={collapsed ? '展开人物与概念' : '收起人物与概念'}
      >
        {collapsed ? (
          <ChevronRight className="h-3.5 w-3.5" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" />
        )}
        <Users className="h-3.5 w-3.5" />
        <span className="font-medium">人物与概念</span>
        {count > 0 && (
          <span className="rounded bg-fg/5 px-1.5 py-0.5 text-[10px] tabular-nums text-fg-subtle">
            {count}
          </span>
        )}
        {stale && (
          <span className="rounded bg-fg/5 px-1.5 py-0.5 text-[10px] text-fg-subtle">正文已变</span>
        )}
        {generating && <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin" />}
      </button>

      {!collapsed && (
        <div className="border-t border-line/50 px-3 py-2">
          {loading ? (
            <div className="flex items-center gap-2 py-1 text-xs text-fg-subtle">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 读取索引…
            </div>
          ) : count === 0 ? (
            <div className="flex flex-col gap-2 py-1">
              <p className="text-xs text-fg-subtle">
                {totalEntities > 0
                  ? '本章还没有索引。'
                  : '为本章建立索引后，可以在这里看到人物、概念与它们出现的章。'}
              </p>
              <button
                type="button"
                onClick={() => onGenerate(false)}
                disabled={generating}
                className="btn-secondary self-start px-2.5 py-1 text-xs disabled:opacity-40"
              >
                {generating ? '生成中…' : '建立本章索引'}
              </button>
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {entities.map((entity) => {
                const chapters = chaptersOfEntity(entity)
                const visible = chapters.slice(0, 6)
                return (
                  <li key={entity.id} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium text-fg">{entity.name}</span>
                      <span className="rounded bg-fg/5 px-1 py-0.5 text-[10px] text-fg-subtle">
                        {atlasKindLabel(entity.kind)}
                      </span>
                      {entity.aliases.length > 0 && (
                        <span className="text-[10px] text-fg-subtle">
                          {entity.aliases.slice(0, 3).join(' / ')}
                        </span>
                      )}
                    </div>
                    {entity.definition && (
                      <p className="text-[11px] leading-relaxed text-fg-muted">
                        {entity.definition}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-1">
                      {visible.map((chapterIndex) => (
                        <button
                          key={chapterIndex}
                          type="button"
                          onClick={() => onNavigateChapter(chapterIndex)}
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[10px] tabular-nums',
                            'bg-fg/5 text-fg-subtle hover:bg-fg/10 hover:text-fg'
                          )}
                          title={`跳到第 ${chapterIndex + 1} 章`}
                        >
                          {chapterIndex + 1}
                        </button>
                      ))}
                      {chapters.length > visible.length && (
                        <span className="text-[10px] text-fg-subtle">
                          +{chapters.length - visible.length}
                        </span>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

          {progress && (
            <p className="mt-2 text-[10px] text-fg-subtle">
              全书索引 {progress.chapterIndex + 1}/{progress.chapterTotal} · 成功 {progress.done}
              {progress.failed > 0 ? ` · 失败 ${progress.failed}` : ''}
            </p>
          )}
          {error && <p className="mt-2 text-[10px] text-red-500">{error}</p>}

          <div className="mt-2 flex items-center gap-2 border-t border-line/40 pt-2">
            <button
              type="button"
              onClick={() => onGenerate(true)}
              disabled={generating}
              className="flex items-center gap-1 text-[11px] text-fg-subtle hover:text-fg disabled:opacity-40"
            >
              <RefreshCw className="h-3 w-3" /> 重建本章
            </button>
            <button
              type="button"
              onClick={generating ? onCancel : onBrowse}
              className="ml-auto text-[11px] text-fg-subtle hover:text-fg"
            >
              {generating ? '取消全书索引' : '全书索引'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default memo(ChapterEntitiesPanel)
