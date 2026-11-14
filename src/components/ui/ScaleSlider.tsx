import type { ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'

interface ScaleSliderProps {
  value: number
  min: number
  max: number
  /** 滑条拖动精度 */
  step: number
  /** −/+ 按钮步进；不传则与 step 一致 */
  buttonStep?: number
  onChange: (value: number) => void
  /** 无障碍与 tooltip 文案前缀，如「书架缩放」「阅读正文缩放」 */
  label: string
  /** tooltip 里展示的值，默认 String(value) */
  valueLabel?: string
  /** 右侧附加内容（AI 阅读页用来放「点击恢复 100%」的百分比按钮） */
  trailing?: ReactNode
}

/**
 * 缩放滑条共享零件：书架网格密度与 AI 阅读正文缩放共用同一套「− / 滑条 / +」素材。
 * 视觉沿用书架工具栏原实现：icon-btn-sm + w-20 h-1 accent-primary + rounded-xl 胶囊底。
 */
export function ScaleSlider({
  value,
  min,
  max,
  step,
  buttonStep,
  onChange,
  label,
  valueLabel,
  trailing
}: ScaleSliderProps): JSX.Element {
  const btnStep = buttonStep ?? step
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  const shown = valueLabel ?? String(value)

  return (
    <div
      data-scale-slider="true"
      className="flex flex-shrink-0 items-center gap-1 rounded-xl bg-surface-muted/5 px-1.5 py-1"
    >
      <button
        type="button"
        data-scale-decrease="true"
        onClick={() => onChange(clamp(value - btnStep))}
        disabled={value <= min}
        className="icon-btn-sm disabled:pointer-events-none disabled:opacity-30"
        title={`缩小（${label}）`}
        aria-label={`缩小${label}`}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(clamp(Number(event.target.value)))}
        className="h-1 w-16 cursor-pointer accent-primary sm:w-20"
        title={`${label}：${shown}`}
        aria-label={label}
      />
      <button
        type="button"
        data-scale-increase="true"
        onClick={() => onChange(clamp(value + btnStep))}
        disabled={value >= max}
        className="icon-btn-sm disabled:pointer-events-none disabled:opacity-30"
        title={`放大（${label}）`}
        aria-label={`放大${label}`}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      {trailing}
    </div>
  )
}
