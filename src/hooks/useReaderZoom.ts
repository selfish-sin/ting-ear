import { useCallback, useEffect, useRef, useState } from 'react'
import {
  READER_ZOOM_DEFAULT,
  READER_ZOOM_STEP,
  READER_ZOOM_WHEEL_STEP,
  clampReaderZoom,
  readReaderZoom,
  writeReaderZoom
} from '../utils/readerZoom'

export interface ReaderZoomApi {
  zoom: number
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  setZoom: (value: number) => void
}

/** 可编辑元素里不抢 Ctrl+- / Ctrl+=，避免打断用户输入 */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * AI 阅读页自由缩放：状态 + 持久化 + 输入接线。
 *
 * scopeRef = 正文舞台（.reader-stage）：
 * - wheel 只挂舞台，Ctrl/⌘ + 滚轮才缩放，preventDefault 挡掉浏览器默认缩放；
 * - keydown 挂 window，但用 getClientRects() 判断舞台是否真的可见：
 *   App.tsx 在听书模式 / 非 player 视图下用 hidden 包裹 AiReaderView，DOM 仍挂载，
 *   不能用全局快捷键在别的页面误触发。
 */
export function useReaderZoom(scopeRef: {
  readonly current: HTMLElement | null
}): ReaderZoomApi {
  const [zoom, setZoomState] = useState<number>(() => readReaderZoom())
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  const commit = useCallback((value: number) => {
    const next = clampReaderZoom(value)
    if (next === zoomRef.current) return
    zoomRef.current = next
    setZoomState(next)
    writeReaderZoom(next)
  }, [])

  const setZoom = useCallback((value: number) => commit(value), [commit])
  const zoomIn = useCallback(() => commit(zoomRef.current + READER_ZOOM_STEP), [commit])
  const zoomOut = useCallback(() => commit(zoomRef.current - READER_ZOOM_STEP), [commit])
  const resetZoom = useCallback(() => commit(READER_ZOOM_DEFAULT), [commit])

  const scopeVisible = useCallback(() => {
    const el = scopeRef.current
    return Boolean(el && el.getClientRects().length > 0)
  }, [scopeRef])

  useEffect(() => {
    const el = scopeRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (!scopeVisible()) return
      event.preventDefault()
      commit(
        zoomRef.current + (event.deltaY < 0 ? READER_ZOOM_WHEEL_STEP : -READER_ZOOM_WHEEL_STEP)
      )
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scopeRef, scopeVisible, commit])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.altKey || event.shiftKey) return
      if (isEditable(event.target)) return
      if (!scopeVisible()) return
      const key = event.key
      if (key === '=' || key === '+' || key === 'Add') {
        event.preventDefault()
        zoomIn()
      } else if (key === '-' || key === '_' || key === 'Subtract') {
        event.preventDefault()
        zoomOut()
      } else if (key === '0') {
        event.preventDefault()
        resetZoom()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [scopeVisible, zoomIn, zoomOut, resetZoom])

  return { zoom, zoomIn, zoomOut, resetZoom, setZoom }
}
