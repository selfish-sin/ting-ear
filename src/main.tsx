import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles/globals.css'
// KaTeX 样式与字体随打包产物进渲染层，离线可用
import 'katex/dist/katex.min.css'

// App 与辅助窗口（悬浮球/截图/字幕）全部懒加载：主窗口与辅助窗口各拉各的 chunk，
// 互不背着对方；毫秒级本地加载，空白帧可忽略
const App = lazy(() => import('./App'))
const FloatingBallWindow = lazy(() =>
  import('./components/FloatingBall').then((m) => ({ default: m.FloatingBallWindow }))
)
const ScreenshotOverlay = lazy(() => import('./components/ScreenshotOverlay'))
const SubtitleWindow = lazy(() =>
  import('./components/SubtitleWindow').then((m) => ({ default: m.SubtitleWindow }))
)

// 辅助窗口提前分流：避免挂载完整 App 树（hooks/store/IPC 全部跳过）
const hash = window.location.hash
let Root = App
if (hash === '#/floating') Root = FloatingBallWindow
else if (hash === '#/screenshot') Root = ScreenshotOverlay
else if (hash === '#/subtitle') Root = SubtitleWindow

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        <Root />
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>
)
