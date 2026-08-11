import { LocateFixed } from 'lucide-react'
import type { AiSourceRef } from '../../global'
import SourcePopover from './SourcePopover'

interface CitationPopoverProps {
  source: AiSourceRef
  onNavigate: (source: AiSourceRef) => void
}

export default function CitationPopover({ source, onNavigate }: CitationPopoverProps) {
  return (
    <SourcePopover
      triggerTitle="查看书内来源"
      popoverClassName="w-64"
      triggerClassName="mx-0.5 inline-flex cursor-pointer items-center rounded-full bg-emerald-100 px-1.5 py-0.5 align-baseline text-[11px] font-semibold leading-4 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300"
      triggerContent={<span>[{source.index}]</span>}
    >
      <div className="mb-1 font-semibold text-gray-800 dark:text-gray-100">
        {source.chapterTitle}
      </div>
      <p className="max-h-32 overflow-y-auto">{source.content}</p>
      <button
        type="button"
        onClick={() => onNavigate(source)}
        className="mt-2 inline-flex items-center gap-1 font-medium text-primary hover:opacity-80"
      >
        <LocateFixed className="h-3.5 w-3.5" />
        定位原文
      </button>
    </SourcePopover>
  )
}
