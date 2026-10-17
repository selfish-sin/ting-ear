import katex from 'katex'
import { useMemo } from 'react'
import { hasMathMarkup, splitMathSegments } from '../../utils/mathSegments'

interface MathTextProps {
  text: string
}

function renderMath(value: string, display: boolean): string {
  try {
    return katex.renderToString(value, {
      displayMode: display,
      throwOnError: false,
      strict: false,
      output: 'html'
    })
  } catch {
    return ''
  }
}

/** 单个公式：渲染失败时退回源码，不吞内容 */
function MathToken({ value, display }: { value: string; display: boolean }) {
  const html = useMemo(() => renderMath(value, display), [value, display])
  if (!html) return <span className="reader-math-raw">{value}</span>
  return (
    <span
      className={display ? 'reader-math-display' : 'reader-math'}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

/**
 * 正文句子里的 LaTeX 渲染。
 * 只负责「句子内怎么显示」，句子切分/索引/朗读文本都不变（朗读仍读原文）。
 */
export function MathText({ text }: MathTextProps) {
  const segments = useMemo(() => (hasMathMarkup(text) ? splitMathSegments(text) : null), [text])

  if (!segments) return <>{text}</>
  if (segments.every((segment) => segment.type === 'text')) return <>{text}</>

  return (
    <>
      {segments.map((segment, index) =>
        segment.type === 'text' ? (
          <span key={index}>{segment.value}</span>
        ) : (
          <MathToken key={index} value={segment.value} display={segment.display} />
        )
      )}
    </>
  )
}
