import { ExternalLink } from 'lucide-react'
import type { AiWebSourceRef } from '../../global'
import SourcePopover from './SourcePopover'
import { openExternalUrl } from '../../utils/openExternalUrl'

interface WebCitationPopoverProps {
  source: AiWebSourceRef
}

function hostLabel(url: string, title: string): string {
  if (!url) return title || '未知来源'
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return title || url
  }
}

export default function WebCitationPopover({ source }: WebCitationPopoverProps) {
  const key = source.citeKey || `W${source.index}`
  const academic = source.kind === 'academic'
  return (
    <SourcePopover
      triggerTitle={academic ? '查看论文来源' : '查看网页来源'}
      popoverClassName="w-72"
      triggerClassName={
        academic
          ? 'mx-0.5 inline-flex cursor-pointer items-center rounded-full bg-amber-100 px-1.5 py-0.5 align-baseline text-[11px] font-semibold leading-4 text-amber-900 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300'
          : 'mx-0.5 inline-flex cursor-pointer items-center rounded-full bg-sky-100 px-1.5 py-0.5 align-baseline text-[11px] font-semibold leading-4 text-sky-800 hover:bg-sky-200 dark:bg-sky-950/60 dark:text-sky-300'
      }
      triggerContent={<span>[{key}]</span>}
    >
      <div className="mb-1 font-semibold text-gray-800 dark:text-gray-100">{source.title}</div>
      <div className="mb-1 text-[10px] text-gray-400">
        {hostLabel(source.url, source.title)}
        {source.sourceType ? ` · ${source.sourceType}` : ''}
      </div>
      {source.snippet ? <p className="max-h-32 overflow-y-auto">{source.snippet}</p> : null}
      {source.url ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 font-medium text-primary hover:opacity-80"
          onClick={(event) => {
            event.preventDefault()
            openExternalUrl(source.url)
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          打开原始链接
        </a>
      ) : null}
    </SourcePopover>
  )
}
